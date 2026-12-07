// Rollback round trip (spec 9.6 / F03) on a TEMPORARY CLONE of a snapshot:
// old code → new code writes → old code reads/writes/deletes/recovers the queue
// → new code again, each phase in its own process (= a restart). Includes fault
// injection on the result queue. Prints table names, counts and check results
// only, never row contents. Refuses the live database; the snapshot is unchanged.
// Usage: node scripts/rollback-roundtrip.mjs --db <快照> [--old 1849c86] [--new HEAD]
import {DatabaseSync,backup} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,readdirSync,realpathSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {rollbackGate,roundTripAllowance} from './rollback-gate.mjs';
const repo=fileURLToPath(new URL('../',import.meta.url)),phaseScript=fileURLToPath(new URL('./rollback-roundtrip-phase.mjs',import.meta.url));
const args={};for(let i=2;i<process.argv.length;i+=2)args[process.argv[i].replace(/^--/,'')]=process.argv[i+1];
if(!args.db)throw Error('用法：node scripts/rollback-roundtrip.mjs --db <快照> [--old 1849c86] [--new HEAD]');
const source=realpathSync(resolve(args.db));
for(const live of [join(repo,'data','roche-limit.sqlite'),resolve(repo,'../../data/roche-limit.sqlite')])
 if(existsSync(live)&&source===realpathSync(live))throw Error('拒绝直接使用正式库；请提供备份快照。');
const git=(...a)=>execFileSync('git',['-c','safe.directory=*',...a],{cwd:repo,maxBuffer:1<<28});
const revs={old:args.old||'1849c86',new:args.new||'HEAD'};
const work=mkdtempSync(join(tmpdir(),'roche-rollback-')),clone=join(work,'clone.sqlite'),stateFile=join(work,'state.json');
const h=v=>createHash('sha256').update(JSON.stringify(v,(k,x)=>typeof x==='bigint'?String(x):x)).digest('hex').slice(0,16);
try{
 const roots={};
 for(const [name,rev] of Object.entries(revs)){roots[name]=join(work,name);mkdirSync(roots[name]);
  writeFileSync(join(work,name+'.tar'),git('archive',rev,'server','public','scripts','package.json'));execFileSync('tar',['-xf',name+'.tar','-C',name],{cwd:work});}
 const fingerprint=()=>createHash('sha256').update(readFileSync(source)).digest('hex'),before=fingerprint();
 {const src=new DatabaseSync(source,{readOnly:true});try{src.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500');await backup(src,clone);}finally{src.close();}}
 const snapshot=()=>{const db=new DatabaseSync(clone,{readOnly:true}),out={};
  for(const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_search%' ORDER BY name").all()){
   const pk=db.prepare(`PRAGMA table_info("${name}")`).all().filter(c=>c.pk).sort((a,b)=>a.pk-b.pk).map(c=>c.name),map={};
   // Column-level hashes, so the gate can tell a revision counter from a text edit.
   for(const r of db.prepare(`SELECT ${pk.length?'*':'rowid AS __rowid,*'} FROM "${name}"`).all())map[JSON.stringify(pk.length?pk.map(k=>r[k]):[r.__rowid])]=Object.fromEntries(Object.entries(r).map(([k,v])=>[k,h(v)]));out[name]=map;}
  db.close();return {tables:out};};
 const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
 const diff=(a,b)=>{const d={};for(const t of new Set([...Object.keys(a),...Object.keys(b)])){const x=a[t]||{},y=b[t]||{};
  const added=Object.keys(y).filter(k=>!(k in x)).length,removed=Object.keys(x).filter(k=>!(k in y)).length,changed=Object.keys(y).filter(k=>k in x&&!same(x[k],y[k])).length;
  if(!(t in a))d[t]={created:true,added};else if(added||removed||changed)d[t]={added,removed,changed};}return d;};
 {const db=new DatabaseSync(clone,{readOnly:true});const conv=db.prepare("SELECT c.conversation id FROM story_cards c JOIN conversations v ON v.id=c.conversation WHERE v.deleted=0 GROUP BY c.conversation ORDER BY count(*) DESC LIMIT 1").get()?.id;db.close();
  if(!conv)throw Error('快照里没有可用的故事。');writeFileSync(stateFile,JSON.stringify({conv}));}
 const steps=[['old','open','old opens (live code)'],['old','open','old opens again (control)'],['new','open','new opens'],['new','new-write','new writes chats, cards, traces, queue'],
  ['old','open','old opens after new'],['old','old-readwrite','old reads, writes, deletes, queue'],['new','open','new opens after old'],['new','new-reread','new reads and writes again']];
 const snaps=[];
 for(const [root,phase,label] of steps){execFileSync(process.execPath,[phaseScript,roots[root],phase,clone,stateFile],{stdio:['ignore','inherit','inherit']});snaps.push({label,...snapshot()});}
 const report={code:{old:git('rev-parse','--short',revs.old).toString().trim(),new:git('rev-parse','--short',revs.new).toString().trim()},steps:[]};
 for(let i=1;i<snaps.length;i++)report.steps.push({step:snaps[i].label,diff:diff(snaps[i-1].tables,snaps[i].tables)});
 // Everything present before the new code first ran must survive to the end,
 // changed only in the target story's revision counter (RB-01).
 report.preExisting=rollbackGate(snaps[1].tables,snaps.at(-1).tables,roundTripAllowance(JSON.parse(readFileSync(stateFile,'utf8')).conv));
 const db=new DatabaseSync(clone,{readOnly:true});
 report.integrity=db.prepare('PRAGMA integrity_check').get().integrity_check;report.foreignKeyViolations=db.prepare('PRAGMA foreign_key_check').all().length;
 report.orphanTraces=db.prepare('SELECT count(*) n FROM memory_retrieval_traces t LEFT JOIN turns u ON u.id=t.turn_id WHERE u.id IS NULL').get().n;db.close();
 report.queueFilesLeft=readdirSync(clone+'.results').map(n=>n.split('.').pop()).reduce((m,x)=>(m[x]=(m[x]||0)+1,m),{});
 report.checks=JSON.parse(readFileSync(stateFile,'utf8')).checks||[];report.snapshotUnchanged=fingerprint()===before;
 report.passed=report.checks.length>0&&report.checks.every(c=>c.ok)&&report.preExisting.ok&&report.integrity==='ok'&&!report.foreignKeyViolations&&!report.orphanTraces&&!report.queueFilesLeft.json&&report.snapshotUnchanged;
 console.log(JSON.stringify(report,null,1));
 if(!report.passed)process.exitCode=1;
}finally{rmSync(work,{recursive:true,force:true});}
