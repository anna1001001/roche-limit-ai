import test from 'node:test';
import assert from 'node:assert/strict';
import {rates,price,budgetReport,budgetedProvider} from '../server/budget.mjs';
import {cacheStrategy} from '../server/cache-plan.mjs';
import {googleReply} from '../server/google.mjs';

test('APIPod Google channel prices include cache and thinking exactly once',()=>{
 assert.deepEqual(rates('google/gemini-4-argon','google','2026-12-03'),{input:2.8,output:14,read:.14});
 assert.deepEqual(rates('gemini-4-neon','google','2026-12-03'),{input:2.1,output:10.5,read:.105});
 const usage={input_tokens:1000000,cache_read_input_tokens:1000000,output_tokens:1000000,google_usage:{thoughtsTokenCount:800000}};
 assert.ok(Math.abs(price(usage,'google/gemini-4-argon','google','2026-12-03')-16.94)<1e-9);
 assert.equal(rates('gemini-lite/gemini-4-argon','google'),null);
 assert.equal(rates('gemini-4-carbon','google'),null);
 assert.equal(rates('google/gemini-4-neon','google','unknown-version'),null);
});

test('Google usage is separately visible and contributes to the enforced budget',async()=>{
 const rows=[{id:'one',created_at:new Date().toISOString(),purpose:'chat',model:'google/gemini-4-neon',status:'complete',usage:{input_tokens:1000000,cache_read_input_tokens:1000000,output_tokens:1000000},metadata:{connection:'google',pricingVersion:'2026-12-03',cacheStrategy,cacheTtl:'implicit'}}];
 const store={usage:()=>rows,preferences:()=>({monthlyBudget:10,enforceBudget:true})},snapshot=JSON.stringify(rows),report=budgetReport(store);
 assert.equal(report.spending.google.calls,1);assert.equal(report.spending.apipod.calls,0);assert.equal(report.spending.api.calls,0);
 assert.ok(Math.abs(report.spending.google.spent-12.705)<1e-9);assert.equal(report.cache.byConnection.google.hitRate,.5);
 assert.equal(report.cache.byConnection.google.unexpected.calls,0);assert.equal(report.blocked,true);
 let calls=0;await assert.rejects(()=>budgetedProvider(store,async()=>{calls++;})({connection:'google',purpose:'chat'}),/预算/);
 assert.equal(calls,0);assert.equal(JSON.stringify(rows),snapshot);
});

test('unknown Google billing stops later calls only when budget enforcement is enabled',async()=>{
 let enforced=true,calls=0;
 const store={usage:()=>[{id:'unknown',created_at:new Date().toISOString(),model:'gemini-4-carbon',purpose:'chat',status:'complete',usage:{input_tokens:100},metadata:{connection:'google'}}],preferences:()=>({enforceBudget:enforced,monthlyBudget:10})};
 const invoke=budgetedProvider(store,async()=>{calls++;return {text:'test'};});
 for(const connection of ['google','api','apipod','openai'])await assert.rejects(()=>invoke({connection,purpose:'chat'}),/费用.*核实/);assert.equal(calls,0);
 const report=budgetReport(store);assert.equal(report.billingUncertain,true);assert.equal(report.blocked,true);assert.equal(report.remaining,null);
 await invoke({connection:'subscription',purpose:'chat'});assert.equal(calls,1);
 enforced=false;await invoke({connection:'google',purpose:'chat'});assert.equal(calls,2);
});

test('a failed Google stream with valid intermediate usage stays uncertain and stops metered calls',async()=>{
 let usage,calls=0,enforced=true;
 const event={modelVersion:'gemini-4-neon',candidates:[{index:0,content:{role:'model',parts:[{text:'Synthetic partial reply'}]}}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:2,thoughtsTokenCount:5,totalTokenCount:107}};
 await assert.rejects(()=>googleReply({model:'google/gemini-4-neon',apiKey:'synthetic',onUsage:value=>{usage=value;},request:async()=>new Response('data: '+JSON.stringify(event)+'\n\n')}),/回复未完成/);
 assert.equal(usage.output_tokens,7);assert.ok(price(usage,'gemini-4-neon','google')>0);
 const row={id:'partial',created_at:new Date().toISOString(),purpose:'chat',model:'gemini-4-neon',status:'failed',usage,metadata:{connection:'google',pricingVersion:'2026-12-03'}};
 const store={usage:()=>[row],preferences:()=>({enforceBudget:enforced,monthlyBudget:30})},invoke=budgetedProvider(store,async()=>{calls++;});
 for(const status of ['failed','interrupted']){
  row.status=status;
  for(const connection of ['google','api','apipod','openai'])await assert.rejects(()=>invoke({connection,purpose:'chat'}),/费用.*核实/);
  const report=budgetReport(store);assert.equal(report.spending.google.unknown,1);assert.equal(report.billingUncertain,true);assert.equal(report.blocked,true);assert.equal(report.remaining,null);
 }
 assert.equal(calls,0);await invoke({connection:'subscription',purpose:'chat'});assert.equal(calls,1);
 enforced=false;await invoke({connection:'google',purpose:'chat'});assert.equal(calls,2);assert.equal(budgetReport(store).blocked,false);
});

test('an active Google call excludes itself but blocks another metered call until completion',async()=>{
 let calls=0;
 const row={id:'active',created_at:new Date().toISOString(),purpose:'chat',model:'gemini-4-neon',status:'pending',usage:{input_tokens:100,output_tokens:7},metadata:{connection:'google'}};
 const store={usage:()=>[row],preferences:()=>({enforceBudget:true,monthlyBudget:30})},invoke=budgetedProvider(store,async()=>{calls++;});
 await invoke({connection:'google',purpose:'chat',usageId:'active'});assert.equal(calls,1);
 await assert.rejects(()=>invoke({connection:'openai',purpose:'chat',usageId:'other'}),/费用.*核实/);assert.equal(calls,1);
 assert.equal(budgetReport(store).billingUncertain,true);
 row.status='complete';await invoke({connection:'openai',purpose:'chat',usageId:'other'});assert.equal(calls,2);
 const report=budgetReport(store);assert.equal(report.billingUncertain,false);assert.equal(report.blocked,false);assert.ok(report.remaining>0);assert.equal(report.spending.google.unknown,0);
});

test('not-billed Google calls and failed calls outside the budget month do not create uncertainty',async()=>{
 let calls=0;
 const rows=[{id:'rejected',created_at:new Date().toISOString(),purpose:'chat',model:'unpriced',status:'not_billed',usage:null,metadata:{connection:'google'}},{id:'old',created_at:'2025-01-01T00:00:00.000Z',purpose:'chat',model:'gemini-4-neon',status:'failed',usage:{input_tokens:100,output_tokens:7},metadata:{connection:'google'}}];
 const store={usage:()=>rows,preferences:()=>({enforceBudget:true,monthlyBudget:30})},invoke=budgetedProvider(store,async()=>{calls++;});
 await invoke({connection:'google',purpose:'chat'});assert.equal(calls,1);
 const report=budgetReport(store);assert.equal(report.billingUncertain,false);assert.equal(report.blocked,false);assert.equal(report.remaining,30);assert.equal(report.spending.google.unknown,0);
});
