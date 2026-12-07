import test from 'node:test';
import assert from 'node:assert/strict';
import {streamOpenai} from '../server/openai.mjs';
import {memorySchema,createCurator} from '../server/memory-curator.mjs';
import {validateOutputSchema} from '../server/structured-output.mjs';
import {openStore} from '../server/store.mjs';

const model='gpt-6.2-sol';
const card={kind:'event',title:'约定去书店',body:'双方约定去书店。',key:'fixture.bookstore',character_identity:false,uncertain:false,retrospective:false,salience:'lasting',evidence:[{source:'s1',quote:'双方约定去书店。'}]};
const response=value=>new Response([{type:'response.created'},{type:'response.completed',response:{status:'completed',model,usage:{input_tokens:20,output_tokens:30},output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(value)}]}]}}].map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''));
const invoke=(schema,value,inspect=()=>{})=>streamOpenai({apiKey:'synthetic',model,output_config:{format:{type:'json_schema',schema}},request:async(_,options)=>{inspect(JSON.parse(options.body));return response(value);}});
const unwrap=rule=>rule.anyOf?rule.anyOf.find(branch=>branch.type!=='null'):rule;
function assertStrictObjects(schema){
 if(schema.type==='object'){
  assert.deepEqual(schema.required,Object.keys(schema.properties));assert.equal(schema.additionalProperties,false);
  Object.values(schema.properties).forEach(assertStrictObjects);
 }
 if(schema.items)assertStrictObjects(schema.items);
 if(schema.anyOf)schema.anyOf.forEach(assertStrictObjects);
}

test('OpenAI memory schema makes optional fields nullable and all object fields required without mutating local schema',async()=>{
 const schema=structuredClone(memorySchema),before=structuredClone(schema);let wire;
 const value={cards:[{...card,plan_priority:null,timeline:null}],plan_updates:null};
 const result=await invoke(schema,value,body=>{wire=body;});
 assert.equal(wire.text.format.strict,true);assertStrictObjects(wire.text.format.schema);
 const item=wire.text.format.schema.properties.cards.items;
 assert.ok(item.required.includes('salience'));assert.equal(item.properties.salience.anyOf,undefined);
 assert.deepEqual(item.properties.plan_priority.anyOf.at(-1),{type:'null'});
 assert.equal(unwrap(item.properties.timeline).required.length,4);
 assert.deepEqual(JSON.parse(result.text),{cards:[card]});assert.deepEqual(schema,before);
 validateOutputSchema(JSON.parse(result.text),schema);
});

test('normalization removes only optional null placeholders recursively and retains declared null values',async()=>{
 const schema={type:'object',additionalProperties:false,required:['rows','declaredNull'],properties:{
  declaredNull:{type:'null'},optionalNull:{type:'null'},optionalEnum:{enum:['known',null]},
  rows:{type:'array',items:{type:'object',additionalProperties:false,required:['name'],properties:{name:{type:'string'},note:{type:'string'},details:{type:'object',additionalProperties:false,required:['code'],properties:{code:{type:'string'},label:{type:'string'}}}}}}
 }};
 const value={declaredNull:null,optionalNull:null,optionalEnum:null,rows:[{name:'first',note:null,details:{code:'A',label:null}},{name:'second',note:'keep',details:null}]};
 const before=structuredClone(value);const result=await invoke(schema,value,body=>assertStrictObjects(body.text.format.schema));
 assert.deepEqual(JSON.parse(result.text),{declaredNull:null,optionalNull:null,optionalEnum:null,rows:[{name:'first',details:{code:'A'}},{name:'second',note:'keep'}]});
 assert.deepEqual(value,before);validateOutputSchema(JSON.parse(result.text),schema);
});

test('strict output never repairs required fields or drops unknown fields and invalid optional values',async()=>{
 const missing={...card};delete missing.salience;
 for(const value of [
  {cards:[missing]},
  {cards:[{...card,salience:null}]},
  {cards:[{...card,salience:'invented'}]},
  {cards:[{...card,plan_priority:123}]},
  {cards:[{...card,timeline:{mode:'source_order',anchor_source:'s1',story_date:null,due_date:''}}]},
  {cards:[{...card,unexpected:null}]},
  {cards:[card],unknown:null},
 ])await assert.rejects(invoke(memorySchema,value),/本地校验/);
});

test('a real curator retains a batch missing salience and accepts the strict nullable result once',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());store.memory.reconcile('main');store.statistics.enable('main',false);
 store.updatePreferences({connection:'google',model:'chat-model',memoryConnection:'openai',memoryModel:model});
 const turn=store.begin(undefined,card.evidence[0].quote);store.complete(turn.id,'合成确认。','fixture',null);
 let calls=0,broken=true;
 const curator=createCurator({store,isChatBusy:()=>false,provider:args=>streamOpenai({...args,apiKey:'synthetic',request:async(_,options)=>{
  calls++;const body=JSON.parse(options.body);assert.equal(body.text.format.strict,true);assertStrictObjects(body.text.format.schema);
  const candidate={...card,plan_priority:null,timeline:null};if(broken)delete candidate.salience;
  return response({cards:[candidate],plan_updates:null,plot_threads:null});
 }})});
 assert.match((await curator.run('main',true)).error,/salience/);assert.equal(store.memory.queueStatus('main').pending,2);assert.equal(store.memory.list('main').length,0);
 broken=false;assert.equal((await curator.run('main',true)).saved,1);assert.equal(store.memory.queueStatus('main').pending,0);assert.equal(store.memory.list('main').length,1);
 assert.equal(store.memory.list('main')[0].body,card.body);assert.equal((await curator.run('main',true)).empty,true);assert.equal(calls,2);
});

test('ordinary OpenAI chat and tool definitions do not acquire memory schema behavior',async()=>{
 let wire;const result=await streamOpenai({apiKey:'synthetic',model,tools:[{name:'read_fixture',input_schema:{type:'object',properties:{id:{type:'string'}}}}],request:async(_,options)=>{wire=JSON.parse(options.body);return response({plain:'fixture'});}});
 assert.equal(wire.text,undefined);assert.equal(wire.tools[0].strict,false);assert.deepEqual(JSON.parse(result.text),{plain:'fixture'});
});
