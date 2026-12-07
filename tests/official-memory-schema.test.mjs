import test from 'node:test';
import assert from 'node:assert/strict';
import {apiOutputSchema,validateOutputSchema} from '../server/structured-output.mjs';
import {streamReply} from '../server/anthropic.mjs';
import {memorySchema,createCurator} from '../server/memory-curator.mjs';
import {scopedBehaviorSchema} from '../server/story-statistics.mjs';
import {plotThreadSchema} from '../server/plot-threads.mjs';
import {openStore} from '../server/store.mjs';

const response=value=>new Response([
 {type:'message_start',message:{model:'claude-opus-5-5',usage:{input_tokens:10}}},
 {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
 {type:'content_block_delta',index:0,delta:{type:'text_delta',text:JSON.stringify(value)}},
 {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:10}},
 {type:'message_stop'}
].map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
const options=schema=>({apiKey:'fixture',model:'claude-opus-5-5',purpose:'memory:curation',messages:[{role:'user',content:'合成资料'}],max_tokens:32768,output_config:{format:{type:'json_schema',schema}}});
const assertCompatible=schema=>{
 for(const [k,v] of Object.entries(schema)){
  assert.ok(!['maxItems','maxLength','minLength','minimum','maximum','uniqueItems'].includes(k),k);
  if(k==='minItems')assert.ok(v<=1);
  if(v&&typeof v==='object')assertCompatible(v);
 }
};
test('official wire accepts curation, plot threads and scoped statistics without mutating local bounds',async()=>{
 const schema=structuredClone(memorySchema);schema.properties.plot_threads=plotThreadSchema();schema.properties.behaviors=scopedBehaviorSchema({sources:[{id:'s1',spans:[{id:'q1'}]}],recent:[]});
 const before=structuredClone(schema);let wire;
 await streamReply({...options(schema),request:async(_,request)=>{wire=JSON.parse(request.body);assertCompatible(wire.output_config.format.schema);return response({cards:[],plan_updates:[],plot_threads:[],behaviors:[]});}});
 assert.deepEqual(schema,before);assert.equal(wire.output_config.effort,'low');assert.equal(wire.thinking.type,'adaptive');assert.equal(wire.max_tokens,32768);
 assert.match(wire.output_config.format.schema.properties.cards.description,/maxItems: 12/);
 assert.equal(schema.properties.behaviors.items.properties.ordinal.maximum,30);
});
test('unsupported bounds are enforced locally, including an empty-only statistics array and one-card selection',async()=>{
 for(const [schema,value,rule] of [
  [{type:'array',maxItems:0,items:{type:'string'}},['unexpected'],'maxItems'],
  [{type:'array',minItems:1,maxItems:1,items:{type:'string'}},[],'minItems'],
  [{type:'array',minItems:1,maxItems:1,items:{type:'string'}},['a','b'],'maxItems'],
  [{type:'string',maxLength:2},'abc','maxLength'],
  [{type:'integer',minimum:1,maximum:30},31,'maximum'],
  [{type:'integer',minimum:1},0,'minimum'],
  [{type:'object',properties:{v:{type:'boolean'}},required:['v'],additionalProperties:false},{v:'true'},'type'],
 ])await assert.rejects(streamReply({...options(schema),request:async()=>response(value)}),new RegExp(rule));
 assert.doesNotThrow(()=>validateOutputSchema('😀',{type:'string',maxLength:1}));
 assert.throws(()=>validateOutputSchema('x',{type:'string',pattern:'x'}),/不支持/);
});
test('official schema errors are actionable without leaking provider data; ordinary chat is unchanged',async()=>{
 await assert.rejects(streamReply({...options(memorySchema),request:async()=>new Response(JSON.stringify({error:{message:'output_config.format.schema: maxItems unsupported PRIVATE_CONTENT'}}),{status:400})}),e=>e.notBilled===true&&/格式未被官方 API 接受/.test(e.message)&&!e.message.includes('PRIVATE_CONTENT'));
 const chat={type:'message_stop'};let wire;
 const r=await streamReply({apiKey:'fixture',model:'claude-opus-4-6',messages:[{role:'user',content:'hello'}],request:async(_,request)=>{wire=JSON.parse(request.body);return response('hello');}});
 assert.equal(wire.output_config,undefined);assert.equal(r.text,'"hello"');
});
test('rejected official extraction retains checkpoint; a valid retry commits exactly once',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());store.memory.reconcile('main');store.updatePreferences({connection:'api',model:'claude-opus-5-5',memoryModel:'follow'});
 const turn=store.begin(undefined,'合成资料：他们约定周末去书店。');store.complete(turn.id,'约定好了。','fixture',null);
 let invalid=true;
 const curator=createCurator({store,isChatBusy:()=>false,provider:args=>streamReply({...args,apiKey:'fixture',request:async()=>{
  const source=JSON.parse(args.messages[0].content).sources[0];
  const card={kind:'plan',title:'周末去书店',body:'他们约定周末去书店。',key:'bookshop',character_identity:false,uncertain:false,retrospective:false,salience:'lasting',evidence:[{source:source.id,quote:source.text}]};
  return response({cards:invalid?Array.from({length:13},()=>card):[card]});
 }})});
 assert.match((await curator.run('main',true)).error,/maxItems/);assert.equal(store.memory.queueStatus('main').pending,2);assert.equal(store.memory.list('main').length,0);
 invalid=false;assert.equal((await curator.run('main',true)).saved,1);assert.equal(store.memory.queueStatus('main').pending,0);assert.equal(store.memory.list('main').length,1);
 assert.equal((await curator.run('main',true)).empty,true);
});
