import test from 'node:test';
import assert from 'node:assert/strict';
import {locateOnce} from '../public/position.js';
test('one-shot location returns real coordinates including zero and never starts continuous tracking',async()=>{
 let calls=0;const geo={getCurrentPosition(success,error,options){calls++;assert.equal(options.enableHighAccuracy,true);success({coords:{latitude:0,longitude:0,accuracy:8}});},watchPosition(){throw Error('must not watch');}};
 assert.deepEqual(await locateOnce({geo,secure:true}),{latitude:0,longitude:0,accuracy:8});assert.equal(calls,1);
});
test('insecure context and denied permission provide actionable errors',async()=>{
 let calls=0;const geo={getCurrentPosition(ok,no){calls++;no({code:1});}};
 await assert.rejects(locateOnce({geo,secure:false}),/HTTPS/);assert.equal(calls,0);
 await assert.rejects(locateOnce({geo,secure:true}),/位置权限/);
});
test('location watchdog settles even when browser never calls either callback',async()=>{
 await assert.rejects(locateOnce({geo:{getCurrentPosition(){}},secure:true,deadline:15}),/没有收到定位结果/);
});
test('closing the dialog cancels pending location and late results cannot revive it',async()=>{
 let success;const control=new AbortController();const result=locateOnce({geo:{getCurrentPosition(ok){success=ok;}},secure:true,signal:control.signal});const rejected=assert.rejects(result,/取消/);control.abort();success({coords:{latitude:1,longitude:1,accuracy:1}});await rejected;
});
