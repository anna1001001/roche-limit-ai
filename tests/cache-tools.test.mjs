import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {converse} from '../server/space.mjs';
import {streamReply} from '../server/anthropic.mjs';
import {connections} from '../server/connections.mjs';
import {cacheStrategy} from '../server/cache-plan.mjs';
import {budgetReport} from '../server/budget.mjs';

const response=()=>new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"done"}}\n\ndata: {"type":"message_stop"}\n\n');
function fixture(t,connection='apipod'){
  const store=openStore(':memory:');t.after(()=>store.close());
  const old=store.begin(undefined,'earlier');store.complete(old.id,'earlier reply','test',null);
  const current=store.begin(undefined,'current');
  return {store,current,call:extra=>converse({store,settings:{...store.preferences(),connection},model:connection==='apipod'?'claude-max/claude-opus-5-5':'claude-opus-5-5',conversation:'main',sourceTurnId:current.id,messages:store.context(current),...extra})};
}

for(const connection of ['api','apipod'])test(`${connection}: normal, regenerate and resume preserve the wire cache prefix without changing source data`,async t=>{
  const f=fixture(t,connection),requests=[];
  const provider=connections(f.store,'fixture-official',{apipodCredentials:{has:()=>true,get:()=>'fixture-apipod'},api:options=>streamReply({...options,request:async(url,init)=>{requests.push({url,body:JSON.parse(init.body)});return response();}})}).provider;
  const before=JSON.stringify(f.store.context(f.current));
  for(const readOnly of [false,true,false])await f.call({readOnly,provider});
  const [normal,regen,resume]=requests.map(r=>r.body);
  for(const next of [regen,resume]){
    assert.deepEqual(next.tools,normal.tools);assert.deepEqual(next.system,normal.system);
    assert.deepEqual(next.messages.slice(0,-1),normal.messages.slice(0,-1));
    assert.deepEqual(next.thinking,normal.thinking);assert.deepEqual(next.output_config,normal.output_config);
    assert.equal(next.cache_control,undefined);assert.equal(next.system[0].cache_control.ttl,'1h');
    assert.equal(next.messages.at(-2).content.at(-1).cache_control.ttl,'1h');
    assert.ok(next.messages.at(-1).content.every(b=>!b.cache_control));
  }
  const policy=regen.messages.at(-1).content.at(-1).text;
  assert.match(policy,/"readOnly":true/);assert.doesNotMatch(policy,/"write_note"|"remember"/);
  assert.match(normal.messages.at(-1).content.at(-1).text,/"write_note"/);
  assert.equal(JSON.stringify(f.store.context(f.current)),before);
  assert.ok(requests.every(r=>r.url===(connection==='apipod'?'https://api.apipod.ai/v1/messages':'https://api.anthropic.com/v1/messages')));
  const usage=f.store.usage();assert.equal(usage[0].metadata.stableChanged,false);assert.equal(usage[0].metadata.configurationChanged,false);
});

test('regenerate rejects every write through returned calls and bridge callbacks before any side effects',async t=>{
  const f=fixture(t),note=f.store.putEntry('note',{text:'KEEP',color:'rose',author:'claude'});
  const names=['write_note','write_piece','write_anniversary','remember','edit_note','trash_note'];
  const before=JSON.stringify(f.store.entries('note'));
  for(const name of names){let round=0;
    await f.call({readOnly:true,provider:async request=>{
      if(!round++){
        await assert.rejects(request.labExecute(name,{id:note.id,text:'BAD'}),/没有本轮执行权限/);
        return {content:[{type:'tool_use',id:'blocked',name,input:{id:note.id,text:'BAD'}}]};
      }
      const result=request.messages.at(-1).content[0];assert.equal(result.is_error,true);assert.match(result.content,/没有本轮执行权限/);
      return {text:'done'};
    }});
  }
  assert.equal(JSON.stringify(f.store.entries('note')),before);
  for(const kind of ['diary','anniversary'])assert.equal(f.store.entries(kind).length,0);
  assert.equal(f.store.memory.recall('main','BAD').length,0);
});

test('normal API chat still executes an allowed note write exactly once',async t=>{
  const f=fixture(t);let round=0;
  await f.call({provider:async()=>!round++?{content:[{type:'tool_use',id:'note',name:'write_note',input:{text:'fixture note'}}]}:{text:'done'}});
  assert.equal(f.store.entries('note').length,1);assert.equal(f.store.entries('note')[0].data.text,'fixture note');
});

test('final API tool round preserves schemas, sends none on the wire, and closes bridge execution',async t=>{
  const f=fixture(t),requests=[];let round=0,wire;
  await f.call({provider:async request=>{
    requests.push({tools:request.tools,system:request.system});
    if(round++<3)return {content:[{type:'tool_use',id:'read-'+round,name:'read_notes',input:{}}]};
    await assert.rejects(request.labExecute('read_notes',{}),/没有本轮执行权限/);
    return streamReply({...request,request:async(_,init)=>{wire=JSON.parse(init.body);return response();}});
  }});
  assert.equal(requests.length,4);for(const request of requests)assert.deepEqual(request,requests[0]);
  assert.deepEqual(wire.tool_choice,{type:'none'});assert.deepEqual(wire.tools,requests[0].tools);
  // Several fixture calls can share the same millisecond; identify the final
  // request by its tool choice instead of depending on timestamp tie ordering.
  const finalCalls=f.store.usage().filter(call=>call.metadata.toolChoice==='none');
  assert.equal(finalCalls.length,1);assert.equal(finalCalls[0].metadata.configurationChanged,true);
});

test('an upstream ignoring the final stop instruction cannot execute a fourth tool round',async t=>{
  const f=fixture(t);let calls=0;
  await assert.rejects(f.call({provider:async()=>{calls++;return {content:[{type:'tool_use',id:'read-'+calls,name:'read_notes',input:{}}]};}}),/工具调用达到上限/);
  assert.equal(calls,4);assert.equal(f.store.activity().filter(r=>r.action==='read_notes'&&r.outcome==='success').length,3);
});

test('subscription regeneration keeps its existing restricted tool catalogue',async t=>{
  const f=fixture(t,'subscription');let sent;
  await f.call({readOnly:true,provider:async request=>{sent=request;return {text:'done'};}});
  assert.ok(!sent.tools.some(t=>t.name==='write_note'));assert.match(sent.system,/仅有只读工具/);
});

test('cache report preserves v4 results and does not mix changed or unknown generation settings into comparable chat',()=>{
  const at=new Date().toISOString(),rows=[
    {cacheStrategy:'stable-history-v4',configurationChanged:undefined},
    {cacheStrategy,configurationChanged:true},
    {cacheStrategy,configurationChanged:null},
    {cacheStrategy,configurationChanged:false},
  ].map((m,i)=>({id:String(i),created_at:at,purpose:'chat',model:'claude-opus-5-5',status:'complete',metadata:{connection:'api',previousGapSeconds:60,stableChanged:false,historyPrefixChanged:false,...m},usage:{input_tokens:10,cache_read_input_tokens:90}}));
  const cache=budgetReport({usage:()=>rows,preferences:()=>({})}).cache;
  assert.equal(cache.byStrategy['stable-history-v4'].calls,1);assert.equal(cache.reportedCalls,3);
  assert.equal(cache.scopes.continuousChat.calls,1);assert.equal(cache.hitRate,.9);
  assert.equal(cache.cohorts.find(c=>c.strategy===cacheStrategy).conditions['思考或工具选择参数变化'],1);
});
