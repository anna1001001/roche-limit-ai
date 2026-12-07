import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {createJournal,journalCatalog,validateJournalEntry} from '../server/journal.mjs';
import {openStore} from '../server/store.mjs';import {createApp} from '../server/app.mjs';import {systemPrompt,runtimePrompt,toolDefinitions} from '../server/space.mjs';
import {journalMarkdown} from '../public/journal.js';import {readFileSync,mkdtempSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createCurator} from '../server/memory-curator.mjs';
const entry=(id='test-entry')=>({id,date:null,kind:'decision',status:'planned',area:'测试',title:'测试决定',summary:'为什么要留记录',why:'保留依据',changes:['尚未实施'],validation:'未运行',evidence:['测试来源']});
test('journal corrections append versions, reopen is idempotent, omissions preserve history',()=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-journal-')),path=join(dir,'journal.sqlite');let db=new DatabaseSync(path);
 try{let j=createJournal(db,[entry()]);assert.equal(j.list().total,1);j.sync([entry()]);assert.equal(j.history('test-entry').length,1);j.sync([{...entry(),summary:'明确的新结论'}]);assert.equal(j.history('test-entry').length,2);assert.equal(j.history('test-entry')[1].summary,entry().summary);j.sync([]);assert.equal(j.list().total,1);db.close();db=new DatabaseSync(path);j=createJournal(db,[]);assert.equal(j.list().entries[0].revision,2);assert.equal(j.list().entries[0].date,null);assert.ok(j.list().entries[0].recordedAt);}finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
test('journal filters, chronology, pagination and exports retain evidence and revisions',()=>{
 const db=new DatabaseSync(':memory:');try{const j=createJournal(db,[entry('undated'),{...entry('older'),date:'2026-09-13'},{...entry('newer'),date:'2026-09-25',kind:'fix',status:'implemented'}]);
 const first=j.list({limit:1});assert.equal(first.entries[0].id,'newer');assert.equal(first.hasMore,true);assert.equal(j.list({before:first.entries[0].seq,limit:1}).entries[0].id,'older');assert.equal(j.list({kind:'fix'}).matched,1);assert.equal(j.list({q:'不存在'}).matched,0);
 j.sync([{...entry('undated'),summary:'修订过'}]);const exported=j.export(),md=journalMarkdown(exported);assert.match(md,/日期待考证/);assert.match(md,/测试来源/);assert.match(md,/历史修订/);assert.equal(exported.revisions.length,4);
 assert.throws(()=>j.sync([entry('duplicate'),entry('duplicate')]));assert.equal(j.list().total,3);assert.throws(()=>validateJournalEntry({...entry(),date:'2026-02-30'}));
 }finally{db.close();}
});
test('catalog is valid and current release matches package version',()=>{
 journalCatalog.forEach(validateJournalEntry);assert.equal(new Set(journalCatalog.map(e=>e.id)).size,journalCatalog.length);
 const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));assert.equal(journalCatalog.filter(e=>e.version).map(e=>e.version).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})).at(-1),pkg.version);
});
test('failed memory work leaves a diagnostic runtime event and complete export preserves both journals',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());store.memory.reconcile('main');store.updatePreferences({model:'fixture'});const turn=store.begin(undefined,'合成测试来源');store.complete(turn.id,'合成回复','fixture',null);
 const curator=createCurator({store,isChatBusy:()=>false,provider:async()=>{throw Error('测试故障：上游超时');}});await curator.run('main',true);
 const event=store.activity()[0];assert.equal(event.outcome,'failed');assert.match(event.detail,/上游超时/);assert.equal(store.memory.queueStatus('main').pending,2);
 const exported=store.exportData();assert.equal(exported.journal.entries.length,journalCatalog.length);assert.equal(exported.activity[0].detail,event.detail);
});
test('journal and runtime endpoints are read-only, expose diagnostics, and never call or enter the model',async t=>{
 const store=openStore(':memory:');let calls=0;const server=createApp({store,apiKey:'fixture',model:'fixture',provider:async()=>{calls++;throw Error('No model calls allowed');}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();store.close();});const base='http://127.0.0.1:'+server.address().port;
 store.logActivity('memory_curate','failed','测试失败原因');store.logActivity('write_note','success','测试成功');
 const page=await fetch(base+'/api/journal').then(r=>r.json());assert.equal(page.total,journalCatalog.length);
 const activity=await fetch(base+'/api/activity?outcome=failed&q='+encodeURIComponent('失败原因')).then(r=>r.json());assert.equal(activity.entries.length,1);assert.equal(activity.entries[0].detail,'测试失败原因');
 assert.equal((await fetch(base+'/api/journal?before=oops')).status,400);assert.equal((await fetch(base+'/api/journal',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
 assert.equal((await fetch(base+'/journal.js')).status,200);assert.equal((await fetch(base+'/journal.css')).status,200);
 const exported=await fetch(base+'/api/journal?export=1').then(r=>r.json());assert.equal(exported.revisions.length,journalCatalog.length);assert.equal(calls,0);
 assert.ok(!JSON.stringify(toolDefinitions()).includes('journal'));assert.ok(!systemPrompt(store,{conversation:'main'}).includes('ROCHE / CHANGE JOURNAL'));assert.ok(!runtimePrompt(store,{conversation:'main'}).includes(journalCatalog.at(-1).summary));
});
