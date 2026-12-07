import test from 'node:test';
import assert from 'node:assert/strict';
// The UI module only registers a storage listener at import time.
globalThis.window={addEventListener(){}};
const {memoryReloadQueue}=await import('../public/memory-ui.js');
delete globalThis.window;
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};

test('a decision during a stale read drains a second read before resolving',async()=>{
 const gate=deferred();let server=['first','second'],shown,reads=0;
 const reload=memoryReloadQueue(async()=>{const captured=[...server];if(++reads===1)await gate.promise;shown=captured;});
 const initial=reload();await Promise.resolve();server.shift();const afterDecision=reload();gate.resolve();await afterDecision;await initial;
 assert.equal(reads,2);assert.deepEqual(shown,['second']);
});
test('a decision during the trailing read also waits for its own fresh result',async()=>{
 const gates=[deferred(),deferred()];let server=0,shown,reads=0;
 const reload=memoryReloadQueue(async()=>{const captured=server,n=reads++;if(gates[n])await gates[n].promise;shown=captured;});
 const a=reload();await Promise.resolve();server=1;reload();gates[0].resolve();await Promise.resolve();await Promise.resolve();server=2;const b=reload();gates[1].resolve();await b;await a;
 assert.equal(reads,3);assert.equal(shown,2);
});
test('failed refresh is reported and a subsequent request can recover',async()=>{
 let fail=true,shown=false;const reload=memoryReloadQueue(async()=>{if(fail)throw Error('read failed');shown=true;});
 await assert.rejects(reload(),/read failed/);fail=false;await reload();assert.equal(shown,true);
});
