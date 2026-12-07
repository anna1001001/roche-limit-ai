import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {mkdtempSync,rmSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {createCurator} from '../server/memory-curator.mjs';
import {configureSQLite,retrySQLite,isSQLiteBusy} from '../server/sqlite-write.mjs';
import {localEmbedder,rankFusion} from '../server/memory-shadow.mjs';
import {createApp} from '../server/app.mjs';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
const fixture=t=>{const dir=mkdtempSync(join(tmpdir(),'roche-recovery-')),path=join(dir,'test.sqlite'),store=openStore(path);t.after(()=>{try{store.close();}catch{}rmSync(dir,{recursive:true,force:true});});return {store,path,dir};};
const complete=(s,text)=>{const row=s.begin(undefined,text);s.complete(row.id,'合成回应','fixture',null);return s.get(row.id);};
async function lock(path,milliseconds){
 const worker=new Worker(`const {parentPort,workerData}=require('node:worker_threads');const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(workerData.path);db.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE');parentPort.postMessage('locked');setTimeout(()=>{db.exec('COMMIT');db.close();},workerData.milliseconds);`,{eval:true,workerData:{path,milliseconds}});
 worker.done=once(worker,'exit');await once(worker,'message');return worker;
}
test('50/200/1000ms external locks yield between retries and preserve exactly one write',async t=>{
 for(const ms of [50,200,1000]){const f=fixture(t),db=new DatabaseSync(f.path);configureSQLite(db);let timerRan=false,committed=false;
  db.exec('CREATE TABLE IF NOT EXISTS lock_test(id INTEGER PRIMARY KEY)');setTimeout(()=>timerRan=true,10);
  const worker2=await lock(f.path,ms);t.after(()=>worker2.terminate());try{await retrySQLite(()=>db.prepare('INSERT OR IGNORE INTO lock_test VALUES(1)').run());committed=true;}catch(error){assert.ok(isSQLiteBusy(error));}
  if(!committed){await worker2.done;await retrySQLite(()=>db.prepare('INSERT OR IGNORE INTO lock_test VALUES(1)').run());}
  await worker2.done;
  assert.equal(db.prepare('SELECT count(*) n FROM lock_test').get().n,1);assert.equal(timerRan,true);db.close();
 }
});
test('completed reply survives a long lock and restart, with usage charged once',async t=>{
 const {store,path}=fixture(t),turn=store.begin(undefined,'合成问题'),usage=store.startUsage('fixture','chat','main'),other=new DatabaseSync(path);
 other.exec('BEGIN IMMEDIATE');store.updateUsage(usage,'fixture',{input_tokens:100,output_tokens:42},'complete');
 await assert.rejects(store.commitReply(turn,{text:'已付费的完整结果',model:'fixture',reason:'end_turn'}),e=>e.resultPending===true);
 assert.equal(store.recoveryStatus().pending,2);other.exec('COMMIT');other.close();store.close();
 const restarted=openStore(path);assert.equal(restarted.get(turn.id).assistant_text,'已付费的完整结果');assert.equal(restarted.get(turn.id).status,'complete');assert.equal(restarted.usage().length,1);assert.equal(restarted.usage()[0].usage.output_tokens,42);assert.equal(restarted.usage()[0].status,'complete');assert.equal(restarted.recoveryStatus().pending,0);
 restarted.recoverResults();assert.equal(restarted.usage().length,1);restarted.close();
});
test('receipt closes crash-after-SQL-before-file-cleanup window and old retries cannot overwrite a new attempt',async t=>{
 const {store,path}=fixture(t),turn=store.begin(undefined,'合成问题'),other=new DatabaseSync(path);other.exec('BEGIN IMMEDIATE');
 await assert.rejects(store.commitReply(turn,{text:'旧结果',model:'fixture'}));other.exec('COMMIT');other.close();
 const file=join(path+'.results',readdirSync(path+'.results').find(n=>n.endsWith('.json'))),raw=readFileSync(file,'utf8');
 store.recoverResults();assert.equal(store.get(turn.id).assistant_text,'旧结果');writeFileSync(file,raw);store.recoverResults();assert.equal(store.get(turn.id).assistant_text,'旧结果');
 const second=store.begin(undefined,'另一个问题'),locked=new DatabaseSync(path);locked.exec('BEGIN IMMEDIATE');await assert.rejects(store.commitReply(second,{text:'不能覆盖新重试',model:'fixture'}));locked.exec('COMMIT');locked.close();
 store.fail(second.id,'fixture');store.retry(second.id);store.recoverResults();assert.equal(store.get(second.id).assistant_text,'');assert.ok(readdirSync(path+'.results').some(n=>n.endsWith('.stale')));
});
test('memory extraction under lock is recovered without repeating provider or losing source checkpoint',async t=>{
 const {store,path}=fixture(t);store.memory.reconcile('main');store.updatePreferences({model:'fixture',connection:'api'});complete(store,'合成承诺：下周讨论设计。');let calls=0,locker;
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{calls++;const input=JSON.parse(args.messages[0].content);locker=new DatabaseSync(path);locker.exec('BEGIN IMMEDIATE');return {model:'fixture',usage:{input_tokens:10,output_tokens:10},text:JSON.stringify({cards:[{kind:'detail',title:'讨论设计',body:'双方约定下周讨论设计。',key:'fixture.design',evidence:[{source:input.sources[0].id,quote:input.sources[0].text}],uncertain:false,retrospective:false}]})};}});
 const result=await curator.run('main',true);assert.equal(result.pending,true);locker.exec('COMMIT');locker.close();store.recoverResults();assert.equal(store.memory.list('main').length,1);assert.equal(store.memory.queueStatus('main').pending,0);assert.equal((await curator.run('main',true)).empty,true);assert.equal(calls,1);
});
test('stale source after paid extraction is quarantined instead of reviving invalid evidence',async t=>{
 const {store,path}=fixture(t);store.memory.reconcile('main');const turn=complete(store,'合成旧事实');const sources=store.memory.batch('main'),job=store.memory.begin('main',sources),locker=new DatabaseSync(path);locker.exec('BEGIN IMMEDIATE');
 await assert.rejects(store.commitMemory({conversation:'main',job,sources,cards:[{kind:'detail',title:'旧事实',body:'旧事实',key:'old',evidence:[{source:sources[0].id,quote:sources[0].body}]}]}));locker.exec('COMMIT');locker.close();store.changeMessage(turn.id,'user','edit','修订后的事实',turn.revision);store.recoverResults();assert.equal(store.memory.list('main').length,0);assert.equal(store.recoveryStatus().pending,0);
});
test('diagnostics contain no story text, distinguish budget from ranking, preserve disabled output',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());s.memory.reconcile('main');const secret='PRIVATE_STORY_SENTINEL';for(let i=0;i<18;i++)s.memory.put('main',{kind:'detail',key:'detail'+i,title:'共同旅行 '+i,body:secret+'共同旅行安排。'.repeat(180)});
 const turn=s.begin(undefined,'共同旅行');s.context(turn);let trace;const first=s.memory.context('main',turn.user_text,{sceneTurnId:turn.id,onTrace:x=>trace=x}),second=s.memory.context('main',turn.user_text,{sceneTurnId:turn.id,record:false});assert.deepEqual(first,second);assert.ok(trace.candidates.length>=12);assert.ok(trace.decisions.some(d=>d.reason.includes('budget')));assert.ok(JSON.stringify(first).length<=9000);assert.ok(!JSON.stringify(s.memory.diagnostics('main')).includes(secret));const other=s.newConversation('隔离');assert.equal(s.memory.diagnostics(other.id).traces.length,0);
});
test('1000-turn coverage detects unprocessed middle spans, invalidates edited sources, and respects Persona boundary',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());s.memory.reconcile('main');const turns=[];for(let i=0;i<1000;i++)turns.push(complete(s,'合成第'+i+'轮：'+('未整理的细节。'.repeat(8))));const current=s.begin(undefined,'继续');s.context(current);let trace;s.memory.context('main','继续',{sceneTurnId:current.id,onTrace:x=>trace=x});assert.ok(trace.coverage.pending>1000);assert.ok(trace.injected.includes('coverage-gap'));const fingerprint=trace.coverage.fingerprint;
 const dbSources=s.memory.batch('main');assert.ok(dbSources.length);s.memory.checkpoint('main',dbSources.map(r=>r.id));assert.notEqual(s.memory.diagnostics('main').coverage.fingerprint,fingerprint);assert.ok(s.memory.diagnostics('main').coverage.processedWithoutEvidence>0);
 s.changeMessage(turns[500].id,'user','edit','已经修订的中段',turns[500].revision);s.memory.reconcile('main');assert.notEqual(s.memory.diagnostics('main').coverage.fingerprint,fingerprint);
});
test('shadow embeddings never change live context; stale/cross-story vectors rejected and no implicit outbound provider',async t=>{
 let count=0;const embedding={model:'synthetic-semantic',embed:async text=>{count++;return /伞|下雨|淋湿/.test(text)?[1,0]:[0,1];}},s=openStore(':memory:',{embedding});t.after(()=>s.close());
 const card=s.memory.put('main',{kind:'detail',key:'umbrella',title:'借伞',body:'人物甲把雨伞借给人物乙。'}),other=s.newConversation('其他故事');s.memory.put(other.id,{kind:'detail',key:'other',title:'下雨',body:'另一条故事不能读到。'});
 const before=s.memory.context('main','避免淋湿');const result=await s.memoryShadow.run('main','避免淋湿');assert.ok(result.semantic.some(r=>r.id===card.id));assert.deepEqual(s.memory.context('main','避免淋湿'),before);assert.ok(result.hybrid.includes(card.id));
 s.memory.edit('main',{id:card.id,revision:card.revision,action:'archive'});const again=await s.memoryShadow.run('main','避免淋湿');assert.ok(!again.semantic.some(r=>r.id===card.id));assert.ok(count>0);assert.equal(localEmbedder(),null);assert.throws(()=>localEmbedder({url:'https://example.com/v1/embeddings',model:'x'}));assert.deepEqual(rankFusion(['a','b'],['b','c']),['b','a','c']);
});
test('HTTP generation survives locked delta checkpoints, exposes pending save, blocks rebilling, then recovers',async t=>{
 const {store,path}=fixture(t);let calls=0,locker;const server=createApp({store,apiKey:'fixture',model:'fixture',provider:async args=>{
  calls++;locker=new DatabaseSync(path);locker.exec('BEGIN IMMEDIATE');args.onDelta('完整的模拟回复');args.onUsage({input_tokens:12,output_tokens:8},'fixture');return {text:'完整的模拟回复',model:'fixture',usage:{input_tokens:12,output_tokens:8},reason:'end_turn'};
 }});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port,status=await fetch(base+'/api/status').then(r=>r.json()),id=randomUUID();
 const send=input=>fetch(base+'/api/chat',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':status.csrfToken},body:JSON.stringify(input)});
 try{const response=await send({id,text:'模拟问题'}),events=(await response.text()).trim().split('\n').map(JSON.parse);assert.ok(events.some(e=>e.type==='delta'));assert.match(events.at(-1).turn.error,/暂存/);assert.equal((await send({id,retry:true})).status,503);assert.equal(calls,1);
  locker.exec('COMMIT');locker.close();locker=null;store.recoverResults();assert.equal(store.get(id).status,'complete');assert.equal(store.get(id).assistant_text,'完整的模拟回复');assert.equal(store.usage()[0].status,'complete');assert.equal((await send({id,text:'模拟问题'})).status,200);assert.equal(calls,1);
 }finally{if(locker){locker.exec('ROLLBACK');locker.close();}server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('stored coverage manifest updates after Persona reset without exporting the previous story window',t=>{
 const {store,path}=fixture(t);store.updatePreferences({contextWindowApi:'legacy'});store.memory.reconcile('main');for(let i=0;i<85;i++)complete(store,'旧人格资料'+i);const current=store.begin(undefined,'继续');store.context(current);assert.ok(store.memory.diagnostics('main').coverage.pending>0);
 const db=new DatabaseSync(path);db.prepare('UPDATE conversations SET persona_json=? WHERE id=?').run(JSON.stringify({startSeq:current.seq}),'main');db.close();store.memory.reconcile('main');const next=store.begin(undefined,'新边界');store.context(next);const report=store.memory.diagnostics('main');assert.equal(report.coverage.pending,0);assert.deepEqual(report.coverage.gapIds,[]);
});
test('mid-embedding edits invalidate vectors before persistence or retrieval',async t=>{
 const {store,path}=fixture(t),card=store.memory.put('main',{kind:'plan',title:'参观计划',body:'计划参观展览',key:'visit'}),db=new DatabaseSync(path);let changed=false;
 const shadow=(await import('../server/memory-shadow.mjs')).createMemoryShadow(db,store.memory,{model:'fixture',embed:async()=>{if(!changed){changed=true;store.memory.edit('main',{id:card.id,revision:card.revision,action:'archive'});}return [1,0];}});
 try{const result=await shadow.run('main','参观');assert.equal(result.semantic.length,0);assert.equal(shadow.status('other').last,null);}finally{db.close();}
});
test('abrupt child-process exit after staging preserves generated result for restart without a model replay',async t=>{
 const {store,path}=fixture(t),turn=store.begin(undefined,'进程中断合成测试');store.close();
 const source=`import {openStore} from ${JSON.stringify(new URL('../server/store.mjs',import.meta.url).href)};
 const store=openStore(${JSON.stringify(path)});process.send('ready');process.on('message',()=>{store.commitReply(store.get(${JSON.stringify(turn.id)}),{text:'退出前已经生成的回复',model:'fixture'});process.exit(42);});`;
 const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});const exited=once(child,'exit');t.after(()=>{if(child.exitCode===null)child.kill();});
 await once(child,'message');const locker=new DatabaseSync(path);locker.exec('BEGIN IMMEDIATE');child.send('go');const [code]=await exited;assert.equal(code,42);assert.ok(readdirSync(path+'.results').some(n=>n.endsWith('.json')));locker.exec('COMMIT');locker.close();
 const restarted=openStore(path);try{assert.equal(restarted.get(turn.id).assistant_text,'退出前已经生成的回复');assert.equal(restarted.recoveryStatus().pending,0);assert.equal(restarted.usage().length,0);}finally{restarted.close();}
});
