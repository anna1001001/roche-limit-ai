import test from 'node:test';
import assert from 'node:assert/strict';
import {apiMemoryOutput} from '../server/memory-output.mjs';
import {openStore} from '../server/store.mjs';
import {connections} from '../server/connections.mjs';
import {createCurator,memorySchema} from '../server/memory-curator.mjs';
import {streamReply} from '../server/anthropic.mjs';
import {scopedBehaviorSchema} from '../server/story-statistics.mjs';

const options=()=>({purpose:'memory:curation',memorySourceAliases:['s1'],system:'只整理资料。',messages:[{role:'user',content:'合成资料'}],output_config:{effort:'low',format:{type:'json_schema',schema:memorySchema}},tools:[]});
const card=patch=>({kind:'event',title:'带"引号"',body:'第一行\n第二行',key:'quoted.event',character_identity:false,uncertain:false,retrospective:false,salience:'lasting',plan_priority:'routine',evidence_refs:'s1:q1',timeline_mode:'source_order',anchor_source:'s1',story_date:'',due_date:'',...patch});
const call=(name,input)=>({type:'tool_use',name,id:name,input});
const finish=(cards=1,plan_updates=0,behaviors=0)=>call('finish_memory_candidates',{cards,plan_updates,behaviors});
const submission=(value=card())=>({text:'这段文字不作为整理结果',reason:'tool_use',content:[call('submit_memory_card',value),finish()]});
test('APIPod memory uses flat data-only tool submissions; quotes and line breaks survive SSE parsing',async()=>{
  let wire,calls=0;const value=card();
  const result=await apiMemoryOutput({...options(),model:'claude-max/claude-opus-5-5'},args=>streamReply({...args,request:async(_,request)=>{
    calls++;wire=JSON.parse(request.body);const events=[{type:'message_start',message:{model:args.model,usage:{input_tokens:12}}}];
    for(const [i,b] of submission(value).content.entries())events.push({type:'content_block_start',index:i,content_block:{...b,input:{}}},{type:'content_block_delta',index:i,delta:{type:'input_json_delta',partial_json:JSON.stringify(b.input)}});
    events.push({type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:20}},{type:'message_stop'});
    return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
  }}));
  assert.equal(calls,1);const parsed=JSON.parse(result.text);assert.equal(parsed.cards[0].title,value.title);assert.equal(parsed.cards[0].body,value.body);assert.deepEqual(parsed.cards[0].evidence,[{source:'s1',quote_id:'q1'}]);
  assert.equal(wire.tools.length,3);assert.ok(wire.tools.every(t=>Object.values(t.input_schema.properties).every(p=>!['object','array'].includes(p.type))));
  assert.equal(wire.output_config.format,undefined);assert.equal(wire.output_config.effort,'low');assert.equal(wire.thinking.type,'adaptive');assert.equal(wire.tool_choice,undefined);assert.equal(result.usage.output_tokens,20);
});
test('malformed, incomplete, wrong and truncated submissions fail closed without another model call',async()=>{
  for(const result of [{text:'{"cards":[]}'}, {...submission(),reason:'max_tokens'},{...submission(),content:[...submission().content,finish()]}, {...submission(),content:[call('write_note',{}),finish()]},submission(card({uncertain:'false'})),submission(card({evidence_refs:'s1:q999 invalid'})), {...submission(),content:[call('submit_memory_candidates',{cards:'[{"body":"bad"quotes"}]'}),finish()]}]){
    let calls=0;await assert.rejects(apiMemoryOutput(options(),async()=>{calls++;return result;}));assert.equal(calls,1);
  }
  await assert.rejects(apiMemoryOutput({...options(),validateOutput:()=>{throw Error('invalid evidence');}},async()=>submission()),/invalid evidence/);
  const empty=await apiMemoryOutput(options(),async()=>({content:[finish(0)]}));assert.deepEqual(JSON.parse(empty.text),{cards:[],plan_updates:[]});
});
test('ordinary chat keeps its existing protocol untouched',async()=>{
  for(const purpose of ['chat']){const input={...options(),purpose,tools:[{name:'read_notes'}]},result={text:'chat'};let sent;
    assert.equal(await apiMemoryOutput(input,async args=>{sent=args;return result;}),result);assert.equal(sent,input);}
});
test('flat protocol also preserves plan updates and scoped statistics with exact completion counts',async()=>{
  const schema=structuredClone(memorySchema);schema.properties.behaviors=scopedBehaviorSchema({sources:[{id:'s1',spans:[{id:'q1'}]}],recent:[]});
  const plan={id:'existing-plan',revision:2,status:'completed',summary:'讨论已结束。',uncertain:false,evidence_refs:'s1:q1'};
  const behavior={kind:'hug',source:'s1',span:'q1',end_source:'s1',end_span:'q1',ordinal:1,continuation:'',uncertain:false,reason:'一次拥抱'};
  const request={...options(),output_config:{format:{type:'json_schema',schema}}};
  const output=await apiMemoryOutput(request,async args=>{assert.equal(args.tools.length,4);return {content:[call('submit_memory_card',card()),call('submit_memory_plan_update',plan),call('submit_memory_behavior',behavior),finish(1,1,1)]};});
  const parsed=JSON.parse(output.text);assert.deepEqual(parsed.behaviors,[behavior]);assert.equal(parsed.plan_updates[0].revision,2);assert.deepEqual(parsed.plan_updates[0].evidence,[{source:'s1',quote_id:'q1'}]);
  schema.properties.cards={type:'array',maxItems:0,items:{type:'string'}};delete schema.properties.plan_updates;
  const stats=await apiMemoryOutput({...request,purpose:'memory:statistics'},async args=>{assert.equal(args.tools.length,2);return {content:[call('submit_memory_behavior',behavior),finish(0,0,1)]};});assert.deepEqual(JSON.parse(stats.text),{cards:[],behaviors:[behavior]});
});
test('bounded delivery continuation preserves signed blocks, stages data atomically and accepts parallel finish order',async()=>{
  let calls=0;const first={content:[{type:'thinking',thinking:'fixture',signature:'signed'},call('submit_memory_card',card())],usage:{input_tokens:10,output_tokens:20},model:'model'};
  const result=await apiMemoryOutput(options(),async args=>{
    calls++;if(calls===1)return first;
    assert.equal(args.memoryDeliveryRound,1);assert.deepEqual(args.messages.at(-2).content,first.content);assert.match(args.messages.at(-1).content[0].content,/"persisted":false/);
    return {content:[finish(2),{...call('submit_memory_card',card({key:'second'})),id:'second'}],usage:{input_tokens:30,output_tokens:40},model:'model'};
  });
  assert.equal(calls,2);assert.equal(JSON.parse(result.text).cards.length,2);assert.deepEqual(result.usage,first.usage);
  calls=0;await assert.rejects(apiMemoryOutput(options(),async()=>{calls++;return {content:[call('submit_memory_card',card())]};}),/3次调用/);assert.equal(calls,3);
});

test('incorrect completion counts can be corrected within the same call cap, never silently accepted',async()=>{
  let calls=0;const result=await apiMemoryOutput(options(),async args=>{
    calls++;if(calls===1)return {content:[call('submit_memory_card',card()),finish(2)]};
    const receipt=JSON.parse(args.messages.at(-1).content.at(-1).content);assert.equal(receipt.received,false);assert.equal(receipt.persisted,false);assert.equal(receipt.counts.cards,1);assert.match(receipt.error,/数量不符/);
    return {content:[finish(1)]};
  });assert.equal(calls,2);assert.equal(JSON.parse(result.text).cards.length,1);
  calls=0;await assert.rejects(apiMemoryOutput(options(),async()=>{calls++;return {content:[call('submit_memory_card',card()),finish(2)]};}),/数量与结束确认不一致/);assert.equal(calls,3);
});
test('extra APIPod delivery is separately billed and still obeys background limits',async t=>{
  for(const limited of [false,true]){
    const store=openStore(':memory:');t.after(()=>store.close());store.updatePreferences({backgroundDailyCalls:limited?1:0});
    const id=store.startUsage('claude-max/claude-opus-5-5','memory:curation','main',{connection:'apipod'});let calls=0;
    const routes=connections(store,'',{apipodCredentials:{has:()=>true,get:()=> 'fake-key'},api:async args=>{calls++;const usage={input_tokens:10,output_tokens:20};args.onUsage?.(usage,args.model);return {model:args.model,usage,content:calls===1?[call('submit_memory_card',card())]:[finish()]};}});
    const promise=routes.provider({...options(),connection:'apipod',conversation:'memory:main',model:'claude-max/claude-opus-5-5',usageId:id,onUsage:(u,m)=>store.updateUsage(id,m,u)});
    if(limited){await assert.rejects(promise,/上限/);assert.equal(calls,1);assert.equal(store.usage().find(r=>r.purpose.endsWith(':delivery')).status,'not_billed');}
    else{await promise;assert.equal(calls,2);const extra=store.usage().find(r=>r.purpose.endsWith(':delivery'));assert.equal(extra.conversation_id,'main');assert.equal(extra.status,'complete');assert.equal(extra.usage.output_tokens,20);assert.equal(store.usage().find(r=>r.id===id).usage.output_tokens,20);}
  }
});
test('APIPod reference extraction recovers pending sources with exact local evidence and records usage',async t=>{
  const store=openStore(':memory:');t.after(()=>store.close());store.memory.reconcile('main');store.updatePreferences({connection:'apipod',model:'claude-max/claude-opus-5-5',memoryModel:'follow'});
  const turn=store.begin(undefined,'她说"保留这句话"。\n第二行。');store.complete(turn.id,'好的。','fixture',null);
  let broken=true,calls=0;
  const routes=connections(store,'',{apipodCredentials:{has:()=>true,get:()=> 'synthetic-key'},api:async args=>{
    calls++;const src=JSON.parse(args.messages[0].content).sources.find(s=>s.role==='user');assert.ok(src.spans?.length);assert.equal(src.text,undefined);
    return {...submission(card({title:'保留一句话',body:'她要求保留这句话。',key:'keep.words',evidence_refs:src.id+':'+(broken?'q999':src.spans[0].id)})),model:args.model,usage:{input_tokens:100,output_tokens:30}};
  }});
  const curator=createCurator({store,provider:routes.provider,isChatBusy:()=>false});assert.match((await curator.run('main',true)).error,/不存在/);assert.equal(store.memory.queueStatus('main').pending,2);
  broken=false;assert.equal((await curator.run('main',true)).saved,1);assert.equal(store.memory.queueStatus('main').pending,0);assert.equal(calls,2);
  const saved=store.memory.list('main')[0];assert.equal(store.memory.evidence('main',saved.id).sources[0].quote,'她说"保留这句话"。\n第二行。');assert.equal(store.usage().filter(r=>r.status==='complete').length,1);
});

test('APIPod curation bounds healthy batches without skipping or truncating the pending suffix',async t=>{
  for(const connection of ['apipod','api']){
    const store=openStore(':memory:');t.after(()=>store.close());store.memory.reconcile('main');store.updatePreferences({connection,model:connection==='apipod'?'claude-max/claude-opus-5-5':'claude-opus-4-6',memoryModel:'follow'});
    for(let i=0;i<6;i++){const turn=store.begin(undefined,'来源'+i+'。'+('合成原文。'.repeat(280)));store.complete(turn.id,'回复'+i,'fixture',null);}
    const expected=store.memory.batch('main').map(s=>s.body),received=[];let calls=0;
    const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{
      calls++;const sources=JSON.parse(args.messages[0].content).sources,texts=sources.map(s=>s.spans?s.spans.map(q=>q.text).join(''):s.text);
      if(connection==='apipod'){assert.ok(sources.length<=4);assert.ok(texts.join('').length<=6000);}else assert.equal(sources.length,12);
      received.push(...texts);return {text:JSON.stringify({cards:[]}),model:args.model,usage:{input_tokens:1,output_tokens:1}};
    }});
    while(store.memory.queueStatus('main').pending)assert.equal((await curator.run('main',true)).error,undefined);
    assert.deepEqual(received,expected);assert.equal(calls,connection==='apipod'?3:1);
  }
});
