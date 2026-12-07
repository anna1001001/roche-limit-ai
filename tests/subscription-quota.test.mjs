import test from 'node:test';
import assert from 'node:assert/strict';
import {createSubscriptionQuota,quotaWindows} from '../server/subscription-quota.mjs';
test('quota accepts only real numeric windows and valid dates, never treats missing as zero',()=>{
 assert.deepEqual(quotaWindows({five_hour:null,seven_day:{utilization:'85'}}),[]);
 const w=quotaWindows({five_hour:{utilization:0,resets_at:'bad'},seven_day:{utilization:85,resets_at:'2026-09-26T09:00:00Z'},secret:'not exposed'});
 assert.equal(w[0].used,0);assert.equal(w[0].resetsAt,null);assert.equal(w[1].used,85);assert.ok(!JSON.stringify(w).includes('secret'));
});
test('concurrent readers share request; five-minute cache limits refresh; errors preserve marked snapshot',async()=>{
 let time=1000000,calls=0,fail=false;
 const read=createSubscriptionQuota({now:()=>time,credentials:async()=>'synthetic-token',request:async(url,o)=>{calls++;assert.equal(url,'https://api.anthropic.com/api/oauth/usage');assert.equal(o.redirect,'error');assert.equal(o.headers.authorization,'Bearer synthetic-token');await Promise.resolve();return fail?new Response('secret error',{status:429}):Response.json({five_hour:{utilization:70,resets_at:null},seven_day:{utilization:85}});}});
 const results=await Promise.all([read(),read(),read()]);assert.equal(calls,1);assert.equal(results[0].windows[0].used,70);assert.ok(!JSON.stringify(results).includes('synthetic-token'));
 time+=299999;await read();assert.equal(calls,1);time+=1;fail=true;const stale=await read();assert.equal(calls,2);assert.equal(stale.stale,true);assert.equal(stale.windows[1].used,85);assert.match(stale.error,/限流/);assert.ok(!JSON.stringify(stale).includes('secret error'));await read();assert.equal(calls,2);
});
test('unavailable credentials and malformed response stay unavailable without fabricated quota',async()=>{
 const read=createSubscriptionQuota({credentials:async()=>null});const result=await read();assert.deepEqual(result.windows,[]);assert.equal(result.updatedAt,null);assert.match(result.error,/登录/);
 const malformed=await createSubscriptionQuota({credentials:async()=>'fixture',request:async()=>Response.json({unexpected:true})})();assert.deepEqual(malformed.windows,[]);assert.ok(malformed.error);
});
