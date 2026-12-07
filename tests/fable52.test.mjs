import test from 'node:test';
import assert from 'node:assert/strict';
import {models,subscriptionModelAllowed} from '../server/subscription.mjs';
import {thinkingOptions} from '../server/capabilities.mjs';
import {quotaWindows,createSubscriptionQuota} from '../server/subscription-quota.mjs';
import {subscriptionRateLimit} from '../server/subscription-meter.mjs';
import {subscriptionUsageView} from '../server/subscription-usage-view.mjs';
import {contextPolicy} from '../server/context-window.mjs';
import {memoryOutputTokens} from '../server/memory-output.mjs';

const reset='2026-11-21T09:00:00Z',at='2026-11-16T06:00:00Z';
const scoped=(percent=71,scope={model:{id:null,display_name:'Fable'},surface:null})=>({kind:'weekly_scoped',group:'weekly',percent,resets_at:reset,scope,is_active:true});
test('Fable 5.2 is selectable on subscriptions with mandatory adaptive thinking and existing effort preference',()=>{
 assert.ok(models.some(m=>m.id==='claude-fable-5-2'));
 assert.equal(subscriptionModelAllowed('claude-fable-5-2','chat'),true);
 for(const id of ['claude-fable-5-2','claude-fable-5-2-20261109','claude-max/claude-fable-5-2']){
  assert.deepEqual(thinkingOptions(id,true),{thinking:{type:'adaptive'},output_config:{effort:'medium'}});
  assert.deepEqual(thinkingOptions(id,false),{thinking:{type:'adaptive'},output_config:{effort:'low'}});
 }
 assert.equal(contextPolicy({connection:'subscription',model:'claude-fable-5-2',contextWindowSubscription:'extended'}).maximum,150000);
 assert.equal(memoryOutputTokens('claude-fable-5-2','memory:selection'),8192);
});
test('official scoped Fable percentage is its own meter, never added to the all-model week',()=>{
 const windows=quotaWindows({seven_day:{utilization:36,resets_at:reset},limits:[{kind:'weekly_all',percent:36},scoped()],weekly_scoped_shares:[{limit_index:1,used_percent_of_weekly:36,allowance_percent_of_weekly:50}],private:'DO-NOT-EXPOSE'});
 assert.deepEqual(windows.map(w=>[w.id,w.used]),[['seven_day',36],['seven_day_fable',71]]);
 assert.equal(windows[1].resetsAt,new Date(reset).toISOString());
 assert.equal(windows[1].label,'本周 · Fable');
 assert.ok(!JSON.stringify(windows).includes('DO-NOT-EXPOSE'));
});
test('Fable scope and numeric validation do not invent zero, map other surfaces, or duplicate a window',()=>{
 assert.deepEqual(quotaWindows({limits:[scoped('71'),scoped(null),scoped(NaN),scoped(8,{model:{display_name:'Opus'},surface:null}),scoped(5,{model:{display_name:'Fable'},surface:'design'})]}),[]);
 const zero=quotaWindows({limits:[scoped(0,{model:{id:'claude-fable-5-2',display_name:'localized'},surface:null}),scoped(0)]});
 assert.equal(zero.length,1);assert.equal(zero[0].used,0);
 assert.deepEqual(quotaWindows({limits:null}),[]);
 assert.deepEqual(quotaWindows({limits:{unexpected:true}}),[]);
});
test('A and B scoped Fable quotas stay independent; failed refresh preserves a marked cached value',async()=>{
 let time=Date.parse(at),fail=false;
 const reader=p=>createSubscriptionQuota({now:()=>time,credentials:async()=>p,request:async()=>fail?new Response('',{status:429}):Response.json({limits:[scoped(p==='A'?71:69)]})});
 const a=reader('A'),b=reader('B');
 assert.equal((await a()).windows[0]?.used,71);assert.equal((await b()).windows[0]?.used,69);
 time+=300001;fail=true;const stale=await a();
 assert.equal(stale.stale,true);assert.equal(stale.windows[0]?.used,71);assert.match(stale.error,/限流/);
});
test('Fable rate-limit samples and usage view retain the separate window without exposing arbitrary metadata',()=>{
 const sample=subscriptionRateLimit({type:'rate_limit_event',rate_limit_info:{rateLimitType:'seven_day_fable',utilization:.71,resetsAt:reset,status:'allowed'}},Date.parse(at));
 assert.equal(sample.windows.seven_day_fable?.usedPercent,71);
 const view=subscriptionUsageView(JSON.stringify({at,accountId:'B',requested:'claude-fable-5-2',effort:'medium',purpose:'chat',entrypoint:'roche',quota:{windows:{seven_day_fable:{usedPercent:71,resetsAt:reset,observedAt:at,secret:'DO-NOT-EXPOSE'}}}}),[],new Date(at));
 assert.equal(view.accounts[1].quotaReported,1);assert.equal(view.observation.recent[0].windows.seven_day_fable?.usedPercent,71);
 assert.ok(!JSON.stringify(view).includes('DO-NOT-EXPOSE'));
});

