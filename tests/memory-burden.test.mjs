import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {isoWeek,burdenKind,createMemoryBurden} from '../server/memory-burden.mjs';

// Synthetic story only. Memory stage three: what the queues ask of User each week.
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'burden-test-')),path=join(dir,'s.sqlite'),store=openStore(path),db=new DatabaseSync(path);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 return {store,db,m:store.memory};
}

test('ISO weeks in local time, including the turn of the year',()=>{
 assert.equal(isoWeek(new Date(2026,9,25)),'2026-W43','a Sunday closes its week');
 assert.equal(isoWeek(new Date(2026,9,26)),'2026-W44');
 assert.equal(isoWeek(new Date(2026,11,31)),'2026-W53');
 assert.equal(isoWeek(new Date(2027,0,4)),'2027-W01');
});

test('only decisions in a 待处理 queue count; approving or withdrawing counts only for a card waiting in 待确认',()=>{
 assert.equal(burdenKind('merge-decide'),'duplicates');assert.equal(burdenKind('merge-undo'),'duplicates');
 assert.equal(burdenKind('conflict-decide'),'conflicts');assert.equal(burdenKind('group-decide'),'groupSuggestions');assert.equal(burdenKind('feedback-update'),'forgot');
 assert.equal(burdenKind('approve',{wasReview:true}),'review');assert.equal(burdenKind('archive',{wasReview:true}),'review');
 assert.equal(burdenKind('approve'),null,'restoring a replaced card is not a queue decision');
 for(const a of ['edit','create','merge-detect','group-suggest','group-create','burden-time','lifecycle-activity'])assert.equal(burdenKind(a),null,a);
});

test('decisions and time add up per week across stories; the newest week comes first and this week is always there',t=>{
 const {db}=fixture(t);let now=new Date(2026,9,20);
 db.prepare("INSERT INTO conversations(id,title,created_at) VALUES ('other','另一个故事',?)").run(now.toISOString());
 const b=createMemoryBurden(db,{now:()=>now});
 b.decision('main','duplicates');b.decision('other','conflicts');b.time('main',{kind:'duplicates',seconds:30});b.time('other',{kind:'conflicts',seconds:45});
 now=new Date(2026,9,27);b.decision('main','review');
 const [w44,w43]=b.weeks();
 assert.deepEqual([w44.week,w44.decisions,w44.seconds],['2026-W44',1,0]);
 assert.deepEqual([w43.week,w43.decisions,w43.seconds],['2026-W43',2,75]);assert.deepEqual(w43.kinds.conflicts,{decisions:1,seconds:45});
 now=new Date(2026,10,10);assert.deepEqual(b.weeks()[0],{week:'2026-W46',decisions:0,seconds:0,kinds:{}},'an empty week still shows');
 b.decision('main','not-a-queue');assert.equal(b.weeks().find(w=>w.week==='2026-W46').decisions,0);
});

test('time pieces must be a known queue and between one second and two minutes',t=>{
 const {m}=fixture(t);
 assert.throws(()=>m.burden.time('main',{kind:'active',seconds:10}),/分类/);
 for(const s of [0,-5,121,'x',Infinity])assert.throws(()=>m.burden.time('main',{kind:'review',seconds:s}),/用时/);
 assert.deepEqual(m.burden.time('main',{kind:'review',seconds:'30'}),{recorded:30});
 assert.equal(m.status('main').burden[0].seconds,30,'the memory page gets the weeks');
 assert.equal(m.digest().burden.seconds,30,'so does the weekly digest');
});

test('the burden table goes with a purged story and is never part of what Claude reads',t=>{
 const {m,db}=fixture(t);
 db.prepare("INSERT INTO conversations(id,title,created_at) VALUES ('gone','要删的故事',?)").run(new Date().toISOString());
 m.burden.decision('gone','conflicts');db.prepare("DELETE FROM conversations WHERE id='gone'").run();
 assert.equal(db.prepare("SELECT count(*) n FROM memory_review_burden WHERE conversation='gone'").get().n,0,'rows go with the story');
 m.burden.decision('main','duplicates');
 const ctx=JSON.stringify(m.context('main','本周处理',{record:false,policy:'live'}));
 assert.ok(!/memory_review_burden|处理了/.test(ctx));
 assert.equal(db.prepare('SELECT count(*) n FROM memory_review_burden').get().n,1);
});

test('through the memory API: a 待确认 decision and a conflict decision count, a plain edit does not, time pieces are recorded without an activity entry',async t=>{
 const {store,m,db}=fixture(t);
 const {createApp}=await import('../server/app.mjs');let calls=0;
 const server=createApp({store,apiKey:'fixture',model:'fixture',provider:async()=>{calls++;throw Error('no model calls');}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>{server.closeAllConnections();server.close();});const base='http://127.0.0.1:'+server.address().port;
 const {csrfToken}=await fetch(base+'/api/status').then(r=>r.json());
 const post=body=>fetch(base+'/api/story-memory',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify({conversation:'main',...body})}).then(async r=>({status:r.status,data:await r.json()}));
 const waiting=m.put('main',{kind:'detail',key:'detail.pet',title:'宠物',body:'家里养了一只猫。',status:'review'});
 assert.equal((await post({action:'approve',id:waiting.id,revision:waiting.revision})).status,200);
 const active=m.list('main').find(c=>c.id===waiting.id);
 assert.equal((await post({action:'edit',id:active.id,revision:active.revision,title:active.title,body:'家里养了一只橘猫。'})).status,200);
 m.put('main',{kind:'detail',key:'detail.pet',title:'宠物',body:'家里养了一只狗。'});
 const [g]=m.conflicts.groups('main');
 assert.equal((await post({action:'conflict-decide',key:g.key,decision:'later',cards:g.cards.map(x=>({id:x.id,revision:x.revision}))})).status,200);
 const before=db.prepare("SELECT count(*) n FROM activity WHERE detail='burden-time'").get().n;
 assert.equal((await post({action:'burden-time',kind:'conflicts',seconds:25})).data.result.recorded,25);
 assert.equal((await post({action:'burden-time',kind:'conflicts',seconds:500})).status,400);
 const week=m.burden.weeks()[0];
 assert.deepEqual(week.kinds.review,{decisions:1,seconds:0});assert.deepEqual(week.kinds.conflicts,{decisions:1,seconds:25});assert.equal(week.decisions,2,'the edit is not a queue decision');
 assert.equal(db.prepare("SELECT count(*) n FROM activity WHERE detail='burden-time'").get().n,before,'time pieces stay out of the activity log');
 assert.equal(calls,0);
});
