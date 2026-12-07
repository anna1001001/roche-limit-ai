import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {guardBackgroundTask} from '../server/background-task.mjs';

async function fixture(t,path=':memory:'){
 const timers=[],errors=[],store=openStore(path);let calls=0;
 store.updatePreferences({model:'fixture',proactive:false,eveningWritingEnabled:false,spaceReviewEnabled:false});
 t.mock.method(globalThis,'setInterval',(callback,delay)=>{const timer={callback,delay,unref(){}};timers.push(timer);return timer;});
 t.mock.method(globalThis,'clearInterval',()=>{});
 t.mock.method(console,'error',message=>{if(String(message).startsWith('{'))errors.push(JSON.parse(message));}); // Node 25+ also prints its own warnings here; keep only Roche's JSON diagnostics.
 const server=createApp({store,apiKey:'fixture',provider:async()=>{calls++;throw Error('unexpected model call');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let closed=false;const close=async()=>{if(closed)return;closed=true;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close();};
 t.after(close);
 return {store,timers,errors,close,base:'http://127.0.0.1:'+server.address().port,modelCalls:()=>calls};
}

test('real SQLite write lock cannot kill memory polling or HTTP; next poll recovers without changing story',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'roche-background-lock-')),path=join(directory,'fixture.sqlite');
 const f=await fixture(t,path),writer=new DatabaseSync(path);
 try{
 const turn=f.store.begin(undefined,'合成锁冲突来源');f.store.complete(turn.id,'合成回复','fixture',null);
 f.store.memory.put('main',{kind:'event',title:'合成记忆',body:'必须保留的测试事实'});
 const before=JSON.stringify(writer.prepare('SELECT * FROM story_cards').all());
 let polls=0;const queueStatus=f.store.memory.queueStatus;
 t.mock.method(f.store.memory,'queueStatus',(...args)=>{polls++;return queueStatus(...args);});
 writer.exec('BEGIN IMMEDIATE');
 for(const timer of f.timers.filter(timer=>timer.delay===15000))await timer.callback();
 assert.ok(f.errors.some(error=>error.task==='memory_poll'&&error.sqliteCode===5));
 assert.equal((await fetch(f.base+'/api/access')).status,200);
 assert.equal(f.modelCalls(),0);
 writer.exec('ROLLBACK');
 const failedPolls=polls;
 for(const timer of f.timers.filter(timer=>timer.delay===15000))await timer.callback();
 assert.ok(polls>failedPolls);
 assert.equal(f.store.memory.queueStatus('main').pending,2);
 assert.equal(JSON.stringify(writer.prepare('SELECT * FROM story_cards').all()),before);
 assert.equal((await fetch(f.base+'/')).status,200);
 assert.equal(f.modelCalls(),0);
 assert.equal(f.errors.filter(error=>error.task==='memory_poll').length,1);
 }finally{writer.close();await f.close();rmSync(directory,{recursive:true,force:true});}
});

test('synchronous schedule and phone watchdog failures stay inside timer boundaries and diagnostics omit text',async t=>{
 const f=await fixture(t),failure=Object.assign(Error('private story and credential must not be logged'),{code:'ERR_SQLITE_ERROR',errcode:5});
 const preferences=t.mock.method(f.store,'preferences',()=>{throw failure;});
 await f.timers.find(timer=>timer.delay===60000).callback();preferences.mock.restore();
 const stale=t.mock.method(f.store.calls,'stale',()=>{throw failure;});
 await f.timers.find(timer=>timer.delay===15000).callback();stale.mock.restore();
 assert.deepEqual(f.errors.map(error=>error.task),['background_schedule','phone_watchdog']);
 assert.ok(!JSON.stringify(f.errors).includes(failure.message));
 assert.equal((await fetch(f.base+'/api/access')).status,200);
 assert.equal(f.modelCalls(),0);
});

test('async failures and broken reporting cannot reject a timer; overlapping ticks are skipped and next tick works',async()=>{
 let calls=0,release;
 const tick=guardBackgroundTask('fixture',async()=>{calls++;if(calls===1)await new Promise(resolve=>{release=resolve;});throw Error('fixture');},()=>{throw Error('reporter unavailable');});
 const first=tick();await tick();assert.equal(calls,1);release();await first;
 await tick();assert.equal(calls,2);
});
