import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {createLocalWorker} from '../server/local-worker.mjs';

// A fake model process: answers each line after `ms`, or never, or with garbage.
const script=`require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);
 if(m.mode==='never')return;if(m.mode==='garbage'){process.stdout.write('not json\\n');return;}
 setTimeout(()=>process.stdout.write(JSON.stringify({id:m.id,ok:true,pid:process.pid})+'\\n'),m.ms||0);});`;
function worker(t,options={}){
 const w=createLocalWorker({command:process.execPath,args:['-e',script],label:'fixture',code:'FIX',validate:d=>d.ok===true?{pid:d.pid}:undefined,cooldownMs:5000,...options});
 t.after(()=>w.close());return w;
}

test('a missed deadline abandons the request but keeps the warm process for the next turn',async t=>{
 const w=worker(t);const {pid}=await w.request({ms:0},{timeoutMs:5000});
 await assert.rejects(w.request({ms:300},{timeoutMs:30}),/^Error: LOCAL_FIX_TIMEOUT$/);
 const started=performance.now();await assert.rejects(w.request({ms:0},{timeoutMs:5000}),/LOCAL_FIX_BUSY/);
 assert.ok(performance.now()-started<100,'busy fails fast instead of waiting');
 assert.deepEqual(w.status(),{running:true,warm:true,busy:true,coolingDown:false});
 await sleep(400);
 assert.equal((await w.request({ms:0},{timeoutMs:5000})).pid,pid,'same process, no cold start');
 assert.equal(w.status().busy,false);
});

test('an aborted caller is treated the same way: no kill, no cooldown',async t=>{
 const w=worker(t);const {pid}=await w.request({ms:0},{timeoutMs:5000});
 const abort=new AbortController();const pending=w.request({ms:200},{timeoutMs:5000,signal:abort.signal});abort.abort(Error('turn cancelled'));
 await assert.rejects(pending,/turn cancelled/);await sleep(300);
 assert.equal((await w.request({ms:0},{timeoutMs:5000})).pid,pid);
});

test('a request that never answers is a hung process: it is stopped and cools down',async t=>{
 const w=worker(t,{hangMs:100});await w.request({ms:0},{timeoutMs:5000});
 await assert.rejects(w.request({mode:'never'},{timeoutMs:20}),/LOCAL_FIX_TIMEOUT/);
 await sleep(200);assert.deepEqual(w.status(),{running:false,warm:false,busy:false,coolingDown:true});
 await assert.rejects(w.request({ms:0},{timeoutMs:5000}),/cooling down/);
});

test('invalid output still stops the process and cools down',async t=>{
 const w=worker(t);
 await assert.rejects(w.request({mode:'garbage'},{timeoutMs:5000}),/^Error: LOCAL_FIX_UNAVAILABLE$/);
 assert.equal(w.status().coolingDown,true);await assert.rejects(w.request({ms:0},{timeoutMs:5000}),/cooling down/);
});

test('close stops the process and rejects later work',async t=>{
 const w=worker(t);await w.request({ms:0},{timeoutMs:5000});w.close();
 assert.equal(w.status().running,false);await assert.rejects(w.request({ms:0},{timeoutMs:5000}),/closed/);
});
