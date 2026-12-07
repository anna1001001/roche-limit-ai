import test from 'node:test';
import assert from 'node:assert/strict';
import * as policy from '../server/task-policy.mjs';
import {openStore} from '../server/store.mjs';
import {createCurator} from '../server/memory-curator.mjs';
import {connections} from '../server/connections.mjs';
import {validateOutputSchema} from '../server/structured-output.mjs';
import {openaiModels,streamOpenai} from '../server/openai.mjs';
import {memoryOutputTokens,memoryRequestTimeout} from '../server/memory-output.mjs';

const model='gpt-6.2-sol';
const candidate={kind:'event',title:'约定在书店见面',body:'双方约定下午三点在书店见面。',key:'fixture.bookstore',character_identity:false,uncertain:false,retrospective:false,salience:'lasting',evidence:[{source:'s1',quote:'下午三点在书店见面。'}]};
const line={id:'fixture-line',role:'user',status:'complete',text:'下午三点在书店见面。'};
function fixture(t,connection='google'){
 const store=openStore(':memory:');t.after(()=>store.close());
 store.memory.reconcile('main');store.statistics.enable('main',false);
 store.updatePreferences({connection,model:connection?'chat-only-model':'',memoryConnection:'openai',memoryModel:model});
 const turn=store.begin(undefined,line.text);store.complete(turn.id,'好，按约定见面。','fixture',null);
 return {store,turn:store.get(turn.id)};
}
const result=args=>{
 const value={cards:args.purpose==='memory:statistics'?[]:[candidate],...(args.output_config.format.schema.properties.behaviors?{behaviors:[]}:{} )};
 validateOutputSchema(value,args.output_config.format.schema);
 return {model:args.model,usage:{input_tokens:20,output_tokens:30},text:JSON.stringify(value)};
};

test('supported OpenAI reasoning models reserve output and time for reasoning as well as memory delivery',()=>{
 for(const entry of openaiModels.filter(m=>m.efforts.some(e=>e!=='none'))){
  assert.equal(memoryOutputTokens(entry.id,'memory:selection'),8192);
  assert.equal(memoryRequestTimeout(entry.id,'memory:selection'),220000);
  for(const purpose of ['memory:curation','memory:statistics']){
   assert.equal(memoryOutputTokens(entry.id,purpose),32768);
   assert.equal(memoryRequestTimeout(entry.id,purpose),600000);
  }
 }
 for(const id of ['gpt-4o','unknown-model']){
  assert.equal(memoryOutputTokens(id,'memory:selection'),1500);
  assert.equal(memoryOutputTokens(id,'memory:curation'),6000);
  assert.equal(memoryRequestTimeout(id,'memory:curation'),220000);
 }
});

test('memory target preserves legacy routing and resolves a fixed OpenAI model independently',()=>{
 assert.equal(policy.taskSettings({}).memoryConnection,'follow');
 assert.deepEqual(policy.memoryTarget({connection:'subscription',model:'chat'}),{connection:'subscription',model:'claude-sonnet-4-6'});
 assert.deepEqual(policy.memoryTarget({connection:'google',model:'chat',memoryModel:'follow'}),{connection:'google',model:'chat'});
 for(const connection of ['google','subscription','api','openai',''])assert.deepEqual(policy.memoryTarget({connection,model:'chat',memoryConnection:'openai',memoryModel:model}),{connection:'openai',model});
 assert.equal(policy.taskModel({connection:'google',model:'chat',memoryConnection:'openai',memoryModel:model,writingModel:'follow'},'writing'),'chat');
 assert.deepEqual(policy.validateTaskSettings({memoryConnection:'openai'}),{memoryConnection:'openai'});
 assert.deepEqual(policy.validateTaskSettings({memoryConnection:'follow'}),{memoryConnection:'follow'});
 for(const memoryConnection of ['google','subscription','',null,42])assert.throws(()=>policy.validateTaskSettings({memoryConnection}),/记忆.*连接/);
 for(const memoryModel of [undefined,'','follow','legacy',null,42])assert.throws(()=>policy.memoryTarget({connection:'google',model:'chat',memoryConnection:'openai',memoryModel}),/记忆.*模型/);
 assert.throws(()=>policy.memoryTarget({memoryConnection:'unexpected',model:'chat'}),/记忆.*连接/);
});

for(const connection of ['google','subscription',''])for(const purpose of ['curation','selection','statistics','phone'])test(`${purpose} uses fixed OpenAI with ${connection||'no'} chat connection and records matching usage`,async t=>{
 const {store,turn}=fixture(t,connection);if(purpose==='statistics')store.statistics.enable('main',true);
 let sent;const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{sent=args;return result(args);}});
 let outcome;
 if(purpose==='curation')outcome=await curator.run('main',true);
 if(purpose==='selection')outcome=await curator.captureSelection('main',{turnId:turn.id,role:'user',text:turn.user_text,context:false});
 if(purpose==='statistics')outcome=await curator.statistics('main',true);
 if(purpose==='phone')outcome=await curator.summarizePhone('main',[line]);
 assert.equal(outcome.error,undefined);assert.ok(sent,'must run independently of chat configuration');
 assert.equal(sent.connection,'openai');assert.equal(sent.model,model);
 const usage=store.usage();assert.equal(usage.length,1);assert.equal(usage[0].metadata.connection,'openai');assert.equal(usage[0].model,model);assert.equal(usage[0].status,'complete');assert.equal(usage[0].conversation_id,'main');assert.equal(usage[0].purpose,'memory:'+purpose);
 assert.equal(store.preferences().connection,connection);assert.equal(store.preferences().model,connection?'chat-only-model':'');
});

test('queued selections work with an independent memory connection even when chat is unconfigured',async t=>{
 const {store,turn}=fixture(t,'');let calls=0;
 const job=store.memory.enqueueSelection('main',{requestKey:'independent-fixture',selections:[{turnId:turn.id,role:'user',text:turn.user_text}],context:false});
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{calls++;assert.equal(args.connection,'openai');return result(args);}});
 assert.equal((await curator.drainSelections()).saved,1);assert.equal(calls,1);
 assert.equal(store.memory.lifecycle.recent('main').jobs.find(j=>j.id===job.id).state,'complete');
 assert.equal((await curator.drainSelections()).empty,true);assert.equal(calls,1);
});

test('invalid fixed memory settings do not consume queued sources or fall back to chat',async t=>{
 const {store,turn}=fixture(t);store.updatePreferences({memoryModel:'follow'});let calls=0;
 const job=store.memory.enqueueSelection('main',{requestKey:'unconfigured-fixture',selections:[{turnId:turn.id,role:'user',text:turn.user_text}],context:false});
 const curator=createCurator({store,isChatBusy:()=>false,provider:async()=>{calls++;throw Error('should not be called');}});
 await assert.rejects(curator.run('main',true),/记忆.*模型/);
 await assert.rejects(curator.drainSelections(),/记忆.*模型/);
 await assert.rejects(curator.summarizePhone('main',[line]),/记忆.*模型/);
 assert.equal(store.memory.lifecycle.recent('main').jobs.find(j=>j.id===job.id).state,'queued');
 assert.equal(store.memory.queueStatus('main').pending,2);assert.equal(store.usage().length,0);assert.equal(calls,0);assert.equal(curator.running,false);
});

test('missing OpenAI key never falls back and a later successful retry consumes retained sources once',async t=>{
 const {store}=fixture(t);let ready=false,openaiCalls=0,otherCalls=0;
 const routed=connections(store,'synthetic',{openaiCredentials:{has:()=>ready,get:()=> 'synthetic-key'},openai:async args=>{openaiCalls++;assert.equal(args.apiKey,'synthetic-key');return result(args);},google:async()=>{otherCalls++;return{};},subscription:async()=>{otherCalls++;return{};},api:async()=>{otherCalls++;return{};}});
 const curator=createCurator({store,isChatBusy:()=>false,provider:routed.provider});
 assert.match((await curator.run('main',true)).error,/OpenAI Key/);assert.equal(store.memory.queueStatus('main').pending,2);assert.equal(store.memory.list('main').length,0);assert.equal(openaiCalls,0);assert.equal(otherCalls,0);
 ready=true;store.updatePreferences({connection:'subscription',model:'different-chat'});
 assert.equal((await curator.run('main',true)).saved,1);assert.equal(store.memory.queueStatus('main').pending,0);assert.equal(store.memory.list('main').length,1);assert.equal(openaiCalls,1);assert.equal(otherCalls,0);
 assert.equal((await curator.run('main',true)).empty,true);assert.equal(openaiCalls,1);
 assert.ok(store.usage().every(u=>u.metadata.connection==='openai'&&u.model===model));
});

test('fixed OpenAI curation reads and writes only its requested story',async t=>{
 const {store}=fixture(t),other=store.newConversation('另一合成故事');store.statistics.enable(other.id,false);
 const row=store.begin(undefined,'另一故事独有的合成事实。',other.id);store.complete(row.id,'另一故事确认。','fixture',null);
 const otherPending=store.memory.queueStatus(other.id).pending;
 assert.ok(otherPending>0);let calls=0;
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{
  calls++;assert.equal(args.conversation,'memory:main');assert.equal(args.connection,'openai');
  assert.ok(!args.messages[0].content.includes('另一故事独有的合成事实'));
  return result(args);
 }});
 assert.equal((await curator.run('main',true)).saved,1);assert.equal(calls,1);
 assert.equal(store.memory.list('main').length,1);assert.equal(store.memory.list(other.id).length,0);assert.equal(store.memory.queueStatus(other.id).pending,otherPending);
 assert.equal(store.usage()[0].conversation_id,'main');
});

for(const purpose of ['curation','selection'])test(`OpenAI SSE ${purpose} validates its real schema and evidence before committing`,async t=>{
 const {store,turn}=fixture(t);let calls=0,mode='extra-field';
 const routed=connections(store,'synthetic',{openaiCredentials:{has:()=>true,get:()=> 'synthetic-key'},openai:args=>streamOpenai({...args,request:async(url,options)=>{
  calls++;const wire=JSON.parse(options.body);
  assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(wire.model,model);assert.equal(wire.reasoning.effort,'medium');
  assert.equal(wire.max_output_tokens,purpose==='selection'?8192:32768);assert.equal(wire.text.format.schema.additionalProperties,false);assert.deepEqual(wire.tools,[]);
  assert.equal(wire.text.format.schema.properties.behaviors,undefined);
  assert.equal(wire.text.format.strict,true);
  const value={cards:[{...candidate,plan_priority:null,timeline:null,evidence:[{source:mode==='bad-evidence'?'s99':'s1',quote:line.text}]}],...(wire.text.format.schema.properties.plan_updates?{plan_updates:null}:{}),plot_threads:null,...(mode==='extra-field'?{behaviors:[]}:{} )};
  const text=JSON.stringify(value);
  return new Response([
   {type:'response.created'},
   {type:'response.output_text.delta',delta:text.slice(0,18)},
   {type:'response.output_text.delta',delta:text.slice(18)},
   {type:'response.completed',response:{status:'completed',model,usage:{input_tokens:20,output_tokens:530,output_tokens_details:{reasoning_tokens:500}},output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]}}
  ].map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''));
 }})});
 const curator=createCurator({store,isChatBusy:()=>false,provider:routed.provider});
 const run=()=>purpose==='curation'?curator.run('main',true):curator.captureSelection('main',{turnId:turn.id,role:'user',text:turn.user_text,context:false});
 for(const failure of ['extra-field','bad-evidence']){
  mode=failure;
  if(purpose==='curation')assert.ok((await run()).error);else await assert.rejects(run());
  assert.equal(store.memory.list('main').length,0);assert.equal(store.memory.queueStatus('main').pending,2);
  assert.equal(store.get(turn.id).user_text,turn.user_text);assert.equal(store.get(turn.id).assistant_text,turn.assistant_text);
 }
 mode='valid';const saved=await run();assert.equal(saved.error,undefined);assert.equal(calls,3);
 const cards=store.memory.list('main');assert.equal(cards.length,1);assert.equal(cards[0].body,candidate.body);
 assert.ok(store.memory.evidence('main',cards[0].id).sources.some(source=>source.quote===line.text));
 assert.equal(store.usage().filter(row=>row.status==='complete').length,1);
 assert.ok(store.usage().every(row=>row.model===model&&row.metadata.connection==='openai'&&row.usage.reasoning_tokens===500));
 if(purpose==='curation'){assert.equal(store.memory.queueStatus('main').pending,0);assert.equal((await run()).empty,true);assert.equal(calls,3);}
});
