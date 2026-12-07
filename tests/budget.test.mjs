import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {budgetedProvider,budgetReport,price,rates,melbourneDay,unexpectedMisses} from '../server/budget.mjs';
import {createProactive} from '../server/proactive.mjs';
import {converse,systemPrompt,toolDefinitions} from '../server/space.mjs';
import {streamReply} from '../server/anthropic.mjs';
import {cacheStrategy} from '../server/cache-plan.mjs';
const model='claude-opus-4-6';
test('billing separates cache reads and both write durations, rejects unknown model versions',()=>{
 assert.equal(price({input_tokens:1000000,output_tokens:1000000,cache_read_input_tokens:1000000,cache_creation_input_tokens:2000000,cache_creation:{ephemeral_1h_input_tokens:1000000}},model),46.75);
 assert.equal(rates('claude-sonnet-4-99'),null);assert.equal(rates('claude-opus-4-6-20260101').input,5);
 assert.equal(melbourneDay(new Date('2026-09-30T15:00:00Z')),'2026-10-01');
});
test('monthly report exposes cache hits, misses and their actual input costs',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());const id=store.startUsage(model,'chat','main',{cacheStrategy});
 store.updateUsage(id,model,{input_tokens:1000000,output_tokens:0,cache_read_input_tokens:1000000,cache_creation_input_tokens:2000000,cache_creation:{ephemeral_1h_input_tokens:1000000}},'complete');
 const cache=budgetReport(store).cache;assert.equal(cache.hitTokens,1000000);assert.equal(cache.missTokens,3000000);assert.equal(cache.hitRate,.25);assert.equal(cache.missRate,.75);assert.equal(cache.hitCost,.5);assert.equal(cache.missCost,21.25);
});
test('ChatGPT web subscription calls do not appear as unknown API spend',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());const id=store.startUsage('chatgpt-sol-5.6-high','chat','main',{connection:'chatgpt-web'});
 store.updateUsage(id,'chatgpt-sol-5.6-high',null,'complete');const report=budgetReport(store);assert.equal(report.spent,0);assert.equal(report.unknown,0);assert.equal(report.cache.reportedCalls,0);
});

test('provider spending uses a durable official baseline without clearing history or weakening the budget',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-10T00:00:00.000Z')});
 const start='2026-10-10T00:00:00.000Z',rows=[],preferences={apiSpendStartsAt:start,monthlyBudget:5,enforceBudget:true};
 const add=(connection,at,purpose='chat')=>rows.push({id:String(rows.length),created_at:at,status:'complete',purpose,model:connection==='apipod'?'claude-max/claude-opus-5-5':'claude-opus-5-5',usage:{input_tokens:1000000},metadata:{connection,cacheStrategy}});
 add('api','2026-10-09T23:59:59.999Z','cache:diagnostic');add('api',start);add('apipod','2026-10-09T23:59:59.999Z');
 add('subscription',start);add('chatgpt-web',start);
 const snapshot=JSON.stringify(rows),store={usage:()=>rows,preferences:()=>preferences},report=budgetReport(store,new Date(start));
 assert.equal(report.spending.api.spent,4);assert.equal(report.spending.api.today,4);assert.equal(report.spending.api.calls,1);assert.equal(report.spending.api.since,start);
 assert.equal(report.spending.apipod.spent,1.2);assert.equal(report.spending.apipod.today,1.2);assert.equal(report.spending.apipod.calls,1);
 assert.equal(report.byConnection.api,8);assert.equal(report.spent,9.2);assert.equal(report.blocked,true);
 let called=false;await assert.rejects(()=>budgetedProvider(store,async()=>{called=true;})({connection:'api',purpose:'chat'}),/本月 API/);assert.equal(called,false);
 preferences.apiSpendStartsAt='2026-10-10T00:01:00Z';
 const reset=budgetReport(store,new Date('2026-10-10T00:01:00Z'));assert.equal(reset.spending.api.spent,0);assert.equal(reset.spending.api.calls,0);assert.equal(reset.spending.apipod.spent,1.2);assert.equal(reset.spent,9.2);
 assert.equal(JSON.stringify(rows),snapshot);
 add('api','2026-11-02T00:00:00Z');const nextMonth=budgetReport(store,new Date('2026-11-02T00:00:00Z'));
 assert.equal(nextMonth.spending.api.spent,4);assert.equal(nextMonth.spending.api.calls,1);assert.equal(nextMonth.spending.apipod.spent,0);
});

test('spending reports preserve legacy API attribution and separate incomplete usage',()=>{
 const now=new Date(),row={id:'legacy',created_at:now.toISOString(),status:'complete',purpose:'chat',model:'claude-opus-5-5',usage:{input_tokens:1000000},metadata:{}};
 const rows=[row,{...row,id:'missing',usage:null},{...row,id:'cancelled',status:'not_billed'},{...row,id:'gateway',model:'claude-max/claude-opus-5-5',metadata:{connection:'apipod'},status:'interrupted'}];
 const {spending}=budgetReport({usage:()=>rows,preferences:()=>({apiSpendStartsAt:'invalid'})},now);
 assert.equal(spending.api.spent,4);assert.equal(spending.api.calls,2);assert.equal(spending.api.unknown,1);assert.equal(spending.api.since,null);
 assert.equal(spending.apipod.spent,1.2);assert.equal(spending.apipod.calls,1);assert.equal(spending.apipod.unknown,1);
});

test('cache reports separate providers, token-weighted totals, scope and priced misses',()=>{
 const at='2026-10-10T00:00:00Z',rows=[];
 const add=(connection,purpose,usage,metadata={})=>rows.push({id:String(rows.length),created_at:at,status:'complete',model:connection==='apipod'?'claude-max/claude-opus-5-5':'claude-opus-5-5',purpose,usage,metadata:{connection,cacheStrategy,...metadata}});
 add('apipod','chat',{cache_read_input_tokens:200,input_tokens:100,cache_creation_input_tokens:700,cache_creation:{ephemeral_1h_input_tokens:700}});
 add('apipod','chat:tool',{cache_read_input_tokens:9000,input_tokens:1000});
 add('api','chat',{cache_read_input_tokens:990,input_tokens:10},{previousGapSeconds:20,stableChanged:false,configurationChanged:false,historyPrefixChanged:false});
 add('api','writing',{cache_creation_input_tokens:100});
 add('api','chat',{cache_read_input_tokens:100000},{cacheStrategy:'stable-history-v4'});
 const report=budgetReport({usage:()=>rows,preferences:()=>({})},new Date(at)),{apipod,api}=report.cache.byConnection;
 assert.equal(apipod.hitRate,9200/11000);assert.equal(api.hitRate,990/1100);
 assert.equal(apipod.reportedCalls,2);assert.equal(api.reportedCalls,2);
 assert.equal(apipod.hitTokens,9200);assert.equal(apipod.missTokens,1800);
 assert.equal(apipod.hitCost,9200*.06/1e6);assert.equal(apipod.missCost,(1100*1.2+700*2.4)/1e6);
 assert.equal(api.hitCost,990*.2/1e6);assert.equal(api.missCost,(10*4+100*5)/1e6);
 assert.equal(apipod.scopes.chat.hitRate,.2);assert.equal(apipod.scopes.tool.hitRate,.9);assert.equal(api.scopes.background.hitRate,0);
 assert.equal(apipod.scopes.continuousChat.hitRate,null);assert.equal(api.scopes.continuousChat.hitRate,.99);
 assert.equal(api.byStrategy['stable-history-v4'].hitRate,1);assert.equal(apipod.byStrategy['stable-history-v4'],undefined);
 assert.equal(report.cache.hitTokens,apipod.hitTokens+api.hitTokens);assert.equal(report.cache.missTokens,apipod.missTokens+api.missTokens);
});

test('cache provider reports distinguish no samples from zero, exclude diagnostics and preserve old records',()=>{
 const at='2026-10-10T00:00:00Z',row={id:'fixture',created_at:at,status:'complete',purpose:'chat',model:'claude-opus-5-5',usage:{input_tokens:100},metadata:{cacheStrategy}};
 const rows=[row,
  {...row,metadata:{connection:'apipod',cacheStrategy:'stable-history-v4'},model:'claude-max/claude-opus-5-5'},
  ...['api','apipod','subscription','chatgpt-web'].map(connection=>({...row,purpose:connection==='api'||connection==='apipod'?'cache:diagnostic':'chat',usage:{cache_read_input_tokens:900000},model:connection==='apipod'?'claude-max/claude-opus-5-5':row.model,metadata:{connection,cacheStrategy}})),
  {...row,status:'not_billed'},{...row,usage:null},{...row,created_at:'2026-09-01T00:00:00Z'}];
 const report=budgetReport({usage:()=>rows,preferences:()=>({})},new Date(at)),{apipod,api}=report.cache.byConnection;
 assert.equal(api.hitRate,0);assert.equal(api.reportedCalls,1);assert.equal(api.missTokens,100);
 assert.equal(apipod.hitRate,null);assert.equal(apipod.missRate,null);assert.equal(apipod.reportedCalls,0);
 assert.equal(apipod.byStrategy['stable-history-v4'].calls,1);assert.equal(report.cache.hitTokens,0);
 assert.equal(report.cache.cohorts.some(c=>c.connection==='api'&&c.read>0),false);
 assert.ok(report.spent>api.missCost,'diagnostic costs remain in the bill, outside normal hit rates');
});
test('an API evening writing prompt is reported separately from chat costs',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 const id=store.startUsage(model,'writing','main',{connection:'api'});
 store.updateUsage(id,model,{input_tokens:1000,output_tokens:0},'complete');
 const report=budgetReport(store);assert.ok(report.categories.writing>0);assert.equal(report.categories.chat,0);
});
test('budget is advisory: overspend, legacy reservations and unknown rates never block generation or tools',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());let paid=0,counters=0;
 const seed=store.startUsage(model,'chat','main');store.updateUsage(seed,model,{input_tokens:8000000,output_tokens:0},'complete');store.reserveUsage(seed,45);
 const provider=budgetedProvider(store,async()=>{paid++;return paid===1?{content:[{type:'tool_use',id:'n',name:'write_note',input:{text:'fixture',color:'mint'}}],usage:{input_tokens:100,output_tokens:30},model}:{text:'done',usage:{input_tokens:100,output_tokens:30},model};},async()=>{counters++;throw new Error('counter unavailable');});
 const result=await converse({store,provider,model,messages:[],settings:store.preferences(),conversation:'main'});
 assert.equal(result.text,'done');assert.equal(paid,2);assert.equal(store.entries('note').length,1);assert.equal(counters,0);assert.equal(budgetReport(store).blocked,false);assert.equal(budgetReport(store).overBudget,true);
 await converse({store,provider:budgetedProvider(store,async()=>{paid++;return{text:'unknown model allowed',model:'claude-future'};}),model:'claude-future',messages:[],settings:store.preferences(),conversation:'main'});assert.equal(paid,3);assert.ok(budgetReport(store).unknown>0);
});
test('disabled proactive does not wake, write logs or incur token counting across days and restarts',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());let calls=0,date=new Date();
 for(let restart=0;restart<2;restart++){
  const scheduler=createProactive({store,isBusy:()=>false,now:()=>date,run:async()=>{calls++;}});
  for(let n=0;n<300;n++){date=new Date(date.getTime()+3600000);await scheduler.tick();}
 }
 assert.equal(calls,0);assert.equal(store.usage().length,0);assert.equal(store.activity().length,0);
});
test('activity records real tool success and rejection, never enters prompts or tools',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());let round=0;
 const provider=async()=>++round===1?{content:[{type:'tool_use',id:'a',name:'write_note',input:{text:'fixture',color:'mint'}},{type:'tool_use',id:'b',name:'delete_calendar',input:{}}]}:{text:'done'};
 await converse({store,provider,model,messages:[],settings:store.preferences(),conversation:'main'});
 assert.equal(store.activity().length,2);assert.equal(store.activity()[0].outcome,'failed');
 store.logActivity('secret-log-marker','success','ONLY_USER');
 assert.ok(!systemPrompt(store,store.preferences()).includes('ONLY_USER'));assert.ok(!JSON.stringify(toolDefinitions()).includes('activity'));
 assert.equal(store.activity(store.activity()[0].seq).length,2);
});
test('provider retains passive caching without budget preflight',async()=>{
 let body;
 await streamReply({apiKey:'fixture',model,messages:[{role:'user',content:'hello'}],system:'stable',request:async(_,args)=>{body=JSON.parse(args.body);return new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hello"}}\n\ndata: {"type":"message_stop"}\n\n');}});
 assert.equal(body.cache_control.type,'ephemeral');assert.equal(body.system[0].cache_control.type,'ephemeral');

});

test('unexpected cache misses: same prefix inside the cache time, rewritten upstream; the extra is only what a normal turn would not write',()=>{
 const meta=(gap,extra={})=>({connection:'apipod',cacheStrategy:'stable-tools-v5',cacheTtl:'1h-system+1h-history',previousGapSeconds:gap,stableChanged:false,configurationChanged:false,historyHeadChanged:false,historyPrefixChanged:false,...extra});
 const call=(at,gap,read,write,extra,hour=0)=>({purpose:'chat',model:'claude-max/claude-opus-5-5',status:'complete',created_at:'2026-10-25T03:'+at+':00.000Z',metadata:meta(gap,extra),usage:{input_tokens:2,cache_read_input_tokens:read,cache_creation_input_tokens:write,cache_creation:{ephemeral_1h_input_tokens:hour,ephemeral_5m_input_tokens:write-hour},output_tokens:800}});
 const calls=[call('01',60,80000,5000),call('02',60,80500,5200),call('03',60,81000,5400),
  call('04',120,0,90000,{},90000),                       // lost within five minutes
  call('05',1200,2000,88000,{},0),                       // after twenty minutes: perhaps kept for less time
  call('06',30,0,95000,{historyPrefixChanged:true}),     // our prefix changed: expected
  call('07',5000,0,95000),                               // beyond the hour asked for: expected
  {...call('08',60,0,90000),purpose:'memory:curate'}];   // not chat
 const u=unexpectedMisses(calls,'apipod');
 assert.equal(u.checked,5,'only chat inside the cache time with the same prefix');assert.deepEqual(u.typicalWrite,{'claude-max/claude-opus-5-5 / 1h-system+1h-history':5200});assert.equal(u.unknownCost,0);
 assert.deepEqual([u.calls,u.withinFive,u.longer],[2,1,1]);
 assert.equal(u.extraTokens,(90000-5200)+(88000-5200));
 // 1h writes at 2x input (1.2) minus read (0.06); 5m writes at 1.25x minus read.
 assert.ok(Math.abs(u.extraCost-((90000-5200)*(2.4-.06)+(88000-5200)*(1.5-.06))/1e6)<1e-9);
 assert.deepEqual(u.recent.map(m=>m.gapSeconds),[1200,120],'newest first');
 assert.deepEqual(unexpectedMisses([],'apipod'),{checked:0,typicalWrite:{},calls:0,withinFive:0,longer:0,unknownCost:0,extraTokens:0,extraCost:0,recent:[]});
});

test('unexpected cache misses stay conservative: a missing prefix field is not taken as unchanged; no baseline of the same model and cache time leaves the extra unknown (ASTRA CX-034)',()=>{
 const call=(at,gap,read,write,{model='claude-max/claude-opus-5-5',ttl='1h-system+1h-history',head=false}={})=>({purpose:'chat',model,status:'complete',created_at:'2026-10-25T03:'+at+':00.000Z',
  metadata:{connection:'apipod',cacheStrategy:'stable-tools-v5',cacheTtl:ttl,previousGapSeconds:gap,stableChanged:false,configurationChanged:false,...(head==='missing'?{}:{historyHeadChanged:head}),historyPrefixChanged:false},
  usage:{input_tokens:2,cache_read_input_tokens:read,cache_creation_input_tokens:write,cache_creation:{ephemeral_1h_input_tokens:write,ephemeral_5m_input_tokens:0},output_tokens:800}});
 assert.equal(unexpectedMisses([call('01',60,80000,5000),call('02',60,0,90000,{head:'missing'})],'apipod').calls,0,'an older record without the history-start field is not checked');
 const mixed=unexpectedMisses([call('01',60,80000,5000),call('02',60,0,90000,{model:'claude-max/claude-opus-4-8'})],'apipod');
 assert.deepEqual([mixed.calls,mixed.unknownCost,mixed.extraTokens,mixed.extraCost],[1,1,0,0],'another model has no baseline here: counted, cost unknown');
 assert.equal(mixed.recent[0].extraCost,null);
 const alone=unexpectedMisses([call('01',60,0,90000)],'apipod');assert.deepEqual([alone.calls,alone.unknownCost],[1,1],'no normal request at all: unknown, not the whole write');
});
