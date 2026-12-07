import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {budgetReport,budgetedProvider,costBreakdown,price} from '../server/budget.mjs';
import {cacheStrategy} from '../server/cache-plan.mjs';

const model='gpt-5.6-sol',connection='openai';
const usage={input_tokens:10000,output_tokens:1000,cache_read_input_tokens:20000,
 cache_creation_input_tokens:30000,openai_total_input_tokens:60000,
 openai_cache_write_tokens_details:{ttl_30m_tokens:20000,ttl_12h_tokens:10000}};
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-10,`${actual} != ${expected}`);

test('new paid requests record their price basis before dispatch while unversioned history keeps its estimate',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 const metadata={connection,characterMonologue:true,cacheStrategy};
 const old=store.startUsage(model,'chat','main',metadata);store.updateUsage(old,model,usage,'complete');
 const before=store.usage().find(r=>r.id===old);
 near(budgetReport(store).spent,.268);
 const fresh=store.startUsage(model,'chat','main',metadata);
 const provider=budgetedProvider(store,async()=>{
  const row=store.usage().find(r=>r.id===fresh);
  assert.equal(row.metadata.pricingVersion,'2026-12-03');
  return {usage};
 });
 const result=await provider({model,connection,purpose:'chat',usageId:fresh});
 store.updateUsage(fresh,model,result.usage,'complete');
 assert.deepEqual(store.usage().find(r=>r.id===old),before,'historical rows must not be rewritten');
 const current=store.usage().find(r=>r.id===fresh),report=budgetReport(store);
 near(price(current.usage,model,connection,current.metadata.pricingVersion),.34);
 const detail=costBreakdown(current.usage,model,connection,current.metadata.pricingVersion);
 near(detail.input,.05);near(detail.output,.03);near(detail.cacheRead,.01);near(detail.cacheWrite,.25);
 near(report.spent,.608);near(report.today,.608);near(report.spending.openai.spent,.608);
 near(report.components.input,.09);near(report.components.output,.05);
 near(report.components.cacheRead,.018);near(report.components.cacheWrite,.45);
 near(report.saved,-.018);near(report.monologue.groups[0].paidCost,.608);
 near(report.cache.hitCost,.018);near(report.cache.missCost,.54);
 near(report.requests.find(r=>r.id===old).cost,.268);
 near(report.requests.find(r=>r.id===fresh).cost,.34);
});

for(const setting of ['monthlyBudget','dailyBudget','backgroundDailyBudget']){
 test(`${setting} guard uses recorded current rates without repricing legacy requests`,async t=>{
  const store=openStore(':memory:');t.after(()=>store.close());
  const old=store.startUsage(model,'memory:curation','main',{connection});
  store.updateUsage(old,model,{output_tokens:100000},'complete');
  const oldBefore=store.usage().find(r=>r.id===old);
  const fresh=store.startUsage(model,'memory:curation','main',{connection});
  await budgetedProvider(store,async()=>({}))({model,connection,purpose:'memory:curation',usageId:fresh});
  store.updateUsage(fresh,model,{output_tokens:100000},'complete');
  store.updatePreferences({enforceBudget:true,monthlyBudget:0,dailyBudget:0,backgroundDailyBudget:0,[setting]:5});
  const next=store.startUsage(model,'memory:curation','main',{connection});
  let called=false;
  await assert.rejects(budgetedProvider(store,async()=>{called=true;})({model,connection,purpose:'memory:curation',usageId:next}),e=>e.notBilled===true);
  assert.equal(called,false);
  assert.equal(store.usage().find(r=>r.id===next).metadata.pricingVersion,undefined,'a rejected request never starts using a rate');
  assert.deepEqual(store.usage().find(r=>r.id===old),oldBefore);
  near(budgetReport(store).spent,5);
 });
}

test('subscription requests keep their separate accounting and receive no paid pricing basis',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 const id=store.startUsage('claude-opus-5-5','chat','main',{connection:'subscription'});
 await budgetedProvider(store,async()=>({}))({model:'claude-opus-5-5',connection:'subscription',purpose:'chat',usageId:id});
 assert.equal(store.usage().find(r=>r.id===id).metadata.pricingVersion,undefined);
});
