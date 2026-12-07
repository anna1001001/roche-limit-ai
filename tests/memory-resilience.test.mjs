import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createCurator} from '../server/memory-curator.mjs';
import {connections} from '../server/connections.mjs';
import {streamReply} from '../server/anthropic.mjs';
import {memoryOutputTokens,memoryRequestTimeout} from '../server/memory-output.mjs';
const model='claude-max/claude-opus-5-5';
const tool=(name,input,id=name)=>({type:'tool_use',name,input,id});
const end=(cards=1)=>tool('finish_memory_candidates',{cards,plan_updates:0,behaviors:0});
const candidate=refs=>({kind:'detail',title:'共同的工作分工',body:'双方确认各自的工作职责与配合安排。',key:'fixture.duties',character_identity:false,uncertain:false,retrospective:false,salience:'lasting',plan_priority:'routine',evidence_refs:refs,timeline_mode:'source_order',anchor_source:'s1',story_date:'',due_date:''});
const create=(t,connection='apipod')=>{
 const store=openStore(':memory:');t.after(()=>store.close());store.memory.reconcile('main');
 store.updatePreferences({connection,model:connection==='apipod'?model:'claude-opus-5-5',memoryModel:'follow'});
 return store;
};
const turn=(store,user,assistant='双方确认这个安排。')=>{const row=store.begin(undefined,user);store.complete(row.id,assistant,'fixture',null);return store.get(row.id);};
const routes=(store,api)=>connections(store,'synthetic',{api,apipodCredentials:{has:()=>true,get:()=> 'synthetic-key'}});
const sse=events=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));

test('Opus 5.5 output ceilings reserve thinking headroom for selection, extraction and statistics only',()=>{
 for(const id of ['claude-opus-5-5','claude-opus-5-5-20260922',model]){
  assert.equal(memoryOutputTokens(id,'memory:selection'),8192);
  assert.equal(memoryOutputTokens(id,'memory:curation'),32768);
  assert.equal(memoryOutputTokens(id,'memory:statistics'),32768);
 }
 assert.equal(memoryOutputTokens('claude-opus-4-6','memory:selection'),1500);
 assert.equal(memoryOutputTokens('claude-sonnet-4-6','memory:curation'),6000);
});

test('truncated memory SSE fails explicitly before parsing an incomplete tool JSON and retains usage',async()=>{
 let calls=0,usage;
 await assert.rejects(streamReply({apiKey:'synthetic',model,purpose:'memory:selection',max_tokens:1500,messages:[],onUsage:u=>usage=u,request:async()=>{
  calls++;return sse([{type:'message_start',message:{model,usage:{input_tokens:12}}},
   {type:'content_block_start',index:0,content_block:tool('submit_memory_card',{})},
   {type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"body":"PRIVATE_PARTIAL'}},
   {type:'message_delta',delta:{stop_reason:'max_tokens'},usage:{output_tokens:1500,output_tokens_details:{thinking_tokens:750}}},{type:'message_stop'}]);
 }}),error=>error.code==='MEMORY_OUTPUT_LIMIT'&&error.maxTokens===1500&&!error.message.includes('PRIVATE_PARTIAL'));
 assert.equal(calls,1);assert.equal(usage.output_tokens,1500);assert.equal(usage.output_tokens_details.thinking_tokens,750);
});

test('ordinary truncated chat still preserves received text through the existing stream result',async()=>{
 const result=await streamReply({apiKey:'synthetic',model:'fixture',messages:[],request:async()=>sse([
  {type:'message_start',message:{model:'fixture'}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'已收到的聊天片段'}},
  {type:'message_delta',delta:{stop_reason:'max_tokens'}},{type:'message_stop'}])});
 assert.equal(result.text,'已收到的聊天片段');assert.equal(result.reason,'max_tokens');
});

test('five selected spans use scalar APIPod delivery, restore exact quotes and complete one queued card',async t=>{
 const store=create(t),selections=[];
 for(let i=0;i<5;i++){const text='第'+i+'项职责：保留“引号”、换行\n和😀。'+('合成工作安排。'.repeat(35)),row=turn(store,text);selections.push({turnId:row.id,role:'user',revision:row.revision,text});}
 const job=store.memory.enqueueSelection('main',{requestKey:'resilience-fixture',selections,context:true});let calls=0;
 const provider=routes(store,async args=>{
  calls++;assert.equal(args.max_tokens,8192);assert.equal(args.output_config.format,undefined);
  assert.equal(args.tools.length,3);assert.ok(args.tools.every(tool=>Object.values(tool.input_schema.properties).every(p=>!['object','array'].includes(p.type))));
  const input=JSON.parse(args.messages[0].content);assert.equal(input.selections.length,5);
  for(let i=0;i<5;i++)assert.equal(input.selections[i].spans.map(s=>s.text).join(''),selections[i].text);
  assert.ok(input.contextSources.some(s=>s.id==='c1'));assert.equal(input.selections[0].text,undefined);
  const refs=[...input.selections.map(s=>s.id+':'+s.spans[0].id),'c1:q1'].join(' ');
  return {model:args.model,usage:{input_tokens:100,output_tokens:2000},reason:'tool_use',content:[tool('submit_memory_card',candidate(refs)),end()]};
 }).provider;
 const curator=createCurator({store,provider,isChatBusy:()=>false});assert.equal((await curator.drainSelections()).saved,1);assert.equal(calls,1);
 const recent=store.memory.lifecycle.recent('main'),completed=recent.jobs.find(j=>j.id===job.id);assert.equal(completed.state,'complete');
 const saved=store.memory.list('main');assert.equal(saved.length,1);assert.equal(saved[0].body,'双方确认各自的工作职责与配合安排。');
 const quotes=store.memory.evidence('main',saved[0].id).sources.map(s=>s.quote);
 for(const selection of selections)assert.ok(quotes.includes(selection.text));assert.equal(quotes.length,6);
 assert.equal((await curator.drainSelections()).empty,true);assert.equal(store.memory.list('main').length,1);assert.equal(calls,1);
});

test('manual delivery continuation bills its original story and does not duplicate the submitted card',async t=>{
 const store=create(t),row=turn(store,'双方确认合成工作分工。');let calls=0;
 const provider=routes(store,async args=>{
  calls++;return {model:args.model,usage:{input_tokens:10,output_tokens:20},reason:'tool_use',content:calls===1?[tool('submit_memory_card',candidate('s1:q1'))]:[end()]};
 }).provider;
 const curator=createCurator({store,provider,isChatBusy:()=>false});await curator.captureSelection('main',{turnId:row.id,role:'user',text:row.user_text,context:false});
 assert.equal(calls,2);assert.equal(store.memory.list('main').length,1);
 const extra=store.usage().find(r=>r.purpose==='memory:selection:delivery');assert.equal(extra.conversation_id,'main');assert.equal(extra.status,'complete');assert.ok(extra.metadata.parentUsageId);
});

test('missing, extra, invalid and truncated manual submissions never write a card or consume the selected task',async t=>{
 for(const mode of ['empty','extra','bad-context','truncated']){
  const store=create(t),row=turn(store,'选中的合成职责。');const job=store.memory.enqueueSelection('main',{requestKey:mode,selections:[{turnId:row.id,role:'user',text:row.user_text}],context:false});
  let calls=0;const provider=routes(store,async args=>{
   calls++;return {model:args.model,reason:mode==='truncated'?'max_tokens':'tool_use',content:mode==='empty'?[end(0)]:[tool('submit_memory_card',candidate(mode==='bad-context'?'c99:q1':'s1:q1')),...(mode==='extra'?[tool('submit_memory_card',candidate('s1:q1'),'extra')]:[]),end()]};
  }).provider;
  const result=await createCurator({store,provider,isChatBusy:()=>false}).drainSelections();assert.ok(result.error);assert.equal(store.memory.list('main').length,0);assert.equal(calls,1);
  const failed=store.memory.lifecycle.recent('main').jobs.find(j=>j.id===job.id);assert.equal(failed.state,'failed');assert.equal(failed.preview,row.user_text);
 }
});

test('revision change during manual delivery invalidates staged evidence and prevents commit',async t=>{
 const store=create(t),row=turn(store,'修改前的合成职责。');
 const provider=routes(store,async args=>{store.changeMessage(row.id,'user','edit','修改后的职责。',row.revision);return {model:args.model,reason:'tool_use',content:[tool('submit_memory_card',candidate('s1:q1')),end()]};}).provider;
 await assert.rejects(createCurator({store,provider,isChatBusy:()=>false}).captureSelection('main',{turnId:row.id,role:'user',text:row.user_text,context:false}));
 assert.equal(store.memory.list('main').length,0);
});

test('manual JSON parse errors expose a safe reason and stage instead of private partial result text',async t=>{
 const store=create(t,'api'),row=turn(store,'合成来源');
 const curator=createCurator({store,isChatBusy:()=>false,provider:async()=>({text:'{"cards": PRIVATE_SECRET_INVALID_JSON'})});
 await assert.rejects(curator.captureSelection('main',{turnId:row.id,role:'user',text:row.user_text,context:false}),/不是有效 JSON/);
 assert.equal(store.usage()[0].metadata.memoryFailure.stage,'parse');assert.equal(store.usage()[0].metadata.memoryFailure.code,'MEMORY_JSON_INVALID');
 assert.ok(!JSON.stringify(store.activity()).includes('PRIVATE_SECRET'));assert.equal(store.memory.list('main').length,0);
});

test('complete-looking manual JSON stopped at the token limit is rejected with recoverable diagnostics',async t=>{
 const store=create(t,'api'),row=turn(store,'合成来源');
 const curator=createCurator({store,isChatBusy:()=>false,provider:async()=>({reason:'max_tokens',text:JSON.stringify({cards:[{kind:'detail',title:'合成',body:'合成来源',evidence:[{source:'s1',quote:row.user_text}]}]})})});
 await assert.rejects(curator.captureSelection('main',{turnId:row.id,role:'user',text:row.user_text,context:false}),/输出上限/);
 assert.equal(store.memory.list('main').length,0);assert.equal(store.usage()[0].metadata.memoryFailure.code,'MEMORY_OUTPUT_LIMIT');
});

test('automatic Opus 5.5 extraction receives reasoning headroom while preserving batch, evidence and pending suffix',async t=>{
 const deadlines=[];t.mock.method(AbortSignal,'timeout',ms=>{deadlines.push(ms);return new AbortController().signal;});
 const store=create(t);for(let i=0;i<3;i++)turn(store,'第'+i+'段新原文。');let calls=0,seen=[];
 const provider=routes(store,async args=>{
  calls++;assert.equal(args.max_tokens,32768);const payload=JSON.parse(args.messages[0].content);assert.ok(payload.sources.length<=4);seen.push(...payload.sources.map(s=>s.id));
  return {model:args.model,reason:'tool_use',content:[tool('submit_memory_card',candidate('s1:q1')),end()]};
 }).provider;
 const curator=createCurator({store,provider,isChatBusy:()=>false});assert.equal((await curator.run('main',true)).saved,1);
 assert.equal(store.memory.queueStatus('main').pending,2);assert.equal(seen.length,4);assert.equal(calls,1);assert.equal(store.memory.list('main').length,1);
 assert.deepEqual(deadlines,[600000]);assert.equal(memoryRequestTimeout(model,'memory:selection'),220000);assert.equal(memoryRequestTimeout('claude-opus-4-6','memory:curation'),220000);
});

test('APIPod timeline anchors are restricted to offered source aliases and invalid anchors never consume a batch',async t=>{
 for(const anchor of ['s2','s1:q1','s99','outside-story-source']){
  const store=create(t);turn(store,'合成安排已经确认。');const expectedAnchor=store.memory.batch('main')[1].id;let calls=0;
  const provider=routes(store,async args=>{
   calls++;const payload=JSON.parse(args.messages[0].content);
   const field=args.tools.find(t=>t.name==='submit_memory_card').input_schema.properties.anchor_source;
   assert.deepEqual(field.enum,['',...payload.sources.map(s=>s.id)]);
   return {model:args.model,reason:'tool_use',content:[tool('submit_memory_card',{...candidate('s1:q1'),anchor_source:anchor}),end()]};
  }).provider;
  const result=await createCurator({store,provider,isChatBusy:()=>false}).run('main',true);
  assert.equal(calls,1);
  if(anchor==='s2'){
   assert.equal(result.saved,1);const card=store.memory.list('main')[0];
   assert.equal(card.lifecycle.anchor_source,expectedAnchor);
   assert.equal(card.lifecycle.placement,'event');assert.equal(store.memory.queueStatus('main').pending,0);
  }else{
   assert.match(result.error,/anchor_source/);assert.equal(store.memory.list('main').length,0);assert.equal(store.memory.queueStatus('main').pending,2);
  }
 }
});
