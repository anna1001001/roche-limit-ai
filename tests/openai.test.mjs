import test from 'node:test';
import assert from 'node:assert/strict';
import {openaiEffort,openaiInput,normalizeOpenaiUsage,streamOpenai,listOpenaiModels} from '../server/openai.mjs';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {connections} from '../server/connections.mjs';
import {converse} from '../server/space.mjs';
import {contextPolicy} from '../server/context-window.mjs';
import {price} from '../server/budget.mjs';
const model='gpt-5.6-sol';
const event=(type,extra={})=>'data: '+JSON.stringify({type,...extra})+'\n\n';
const completed=(output,usage={input_tokens:1000,output_tokens:20})=>({status:'completed',model,output,usage});
const message=text=>({type:'message',role:'assistant',content:[{type:'output_text',text,annotations:[]}]});
function response(output){return new Response(event('response.created')+event('response.output_text.delta',{delta:'hello'})+event('response.completed',{response:completed(output)}));}
test('model capabilities reject Astra none and unsupported ultra',()=>{assert.equal(openaiEffort(model,'none'),'none');for(const [m,e] of [['gpt-6-astra','none'],[model,'ultra'],['other','medium']])assert.throws(()=>openaiEffort(m,e));});
test('usage separates cached input without double charging reasoning tokens',()=>{const u=normalizeOpenaiUsage({input_tokens:1000,input_tokens_details:{cached_tokens:800},output_tokens:100,output_tokens_details:{reasoning_tokens:80}});assert.equal(price(u,model,'openai'),.00312);assert.equal(u.reasoning_tokens,80);const long=normalizeOpenaiUsage({input_tokens:300000,output_tokens:100});assert.equal(price(long,model,'openai'),2.4+.003);});
test('catalog checks only requested models with no inference',async()=>{let url;const list=await listOpenaiModels('synthetic',{request:async u=>{url=u;return Response.json({data:[{id:model},{id:'other'}]});}});assert.equal(url,'https://api.openai.com/v1/models');assert.deepEqual(list.map(m=>m.id),[model]);});
test('input converts text, image, PDF and tool results; fails on unsupported content',()=>{const a=openaiInput([{role:'user',content:[{type:'text',text:'hello',cache_control:{type:'ephemeral'}},{type:'image',source:{type:'base64',media_type:'image/png',data:'AA=='}},{type:'document',source:{type:'base64',media_type:'application/pdf',data:'AA=='}}]}]);assert.equal(a[0].content[1].image_url,'data:image/png;base64,AA==');assert.equal(a[0].content[2].type,'input_file');assert.doesNotMatch(JSON.stringify(a),/cache_control/);assert.throws(()=>openaiInput([{role:'user',content:[{type:'unsupported'}]}]));});
test('streaming preserves encrypted reasoning for tool continuation and uses captured effort',async()=>{let payload,seen='';const items=[{type:'reasoning',id:'r1',summary:[],encrypted_content:'opaque'},{type:'function_call',id:'fc1',call_id:'call1',name:'recall_memory',arguments:'{"query":"test"}'}];const out=await streamOpenai({apiKey:'synthetic',model,messages:[{role:'user',content:'hi'}],system:[{type:'text',text:'system',cache_control:{type:'ephemeral'}}],reasoningEffort:'high',tools:[{name:'recall_memory',description:'Recall',input_schema:{type:'object'}}],onDelta:d=>seen+=d,request:async(u,o)=>{payload=JSON.parse(o.body);return response(items);}});assert.equal(payload.reasoning.effort,'high');assert.equal(payload.store,false);assert.equal(payload.instructions,'system');assert.equal(seen,'hello');assert.equal(out.content[1].id,'call1');assert.deepEqual(openaiInput([{role:'assistant',content:out.content},{role:'user',content:[{type:'tool_result',tool_use_id:'call1',content:'[]'}]}]),[...items,{type:'function_call_output',call_id:'call1',output:'[]'}]);});
test('incomplete or failed SSE never returns a successful reply',async()=>{for(const raw of [event('response.output_text.delta',{delta:'partial'}),event('response.incomplete',{response:{status:'incomplete'}})])await assert.rejects(streamOpenai({model,request:async()=>new Response(raw)}));await assert.rejects(streamOpenai({model,request:async()=>new Response('',{status:401})}),e=>e.notBilled===true);});
test('memory structured output validates before returning',async()=>{const schema={type:'object',properties:{cards:{type:'array'}},required:['cards']};await assert.rejects(streamOpenai({model,output_config:{format:{schema}},request:async()=>response([message('{"cards":"invalid"}')])}));const r=await streamOpenai({model,output_config:{format:{schema}},request:async()=>response([message('{"cards":[]}')])});assert.deepEqual(JSON.parse(r.text),{cards:[]});});
test('GPT provider missing key fails closed without calling Claude',async()=>{let called=0;const routes=connections(null,'claude',{api:async()=>called++,subscription:async()=>called++});await assert.rejects(routes.provider({connection:'openai',model}));assert.equal(called,0);});
test('Roche conversation uses GPT effort and local tools, independent of Claude thinking',async()=>{const store=openStore(':memory:');try{let captured;await converse({store,model,settings:{...store.preferences(),connection:'openai',model,deepThinking:true,openaiEfforts:{[model]:'high'}},conversation:'main',messages:[{role:'user',content:'Synthetic greeting'}],provider:async o=>{captured=o;return{text:'hello',model,content:[],usage:{input_tokens:1,output_tokens:1}};}});assert.equal(captured.reasoningEffort,'high');assert.equal(captured.thinking,undefined);assert.ok(captured.tools.some(t=>t.name==='recall_memory'));assert.ok(captured.tools.every(t=>t.input_schema));}finally{store.close();}});
test('settings save per-model efforts, protect key, and retain connection until explicitly saved',async t=>{const store=openStore(':memory:');store.updatePreferences({connection:'subscription',model:'claude-sonnet-4-6'});let key='';const credentials={has:()=>!!key,get:()=>key,set:v=>key=v};const models=[{id:model,name:'Sol'},{id:'gpt-6-astra',name:'Astra'}];const server=createApp({store,openaiCredentials:credentials,openaiVerifier:async()=>models,modelProvider:async()=>models});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();store.close();});const origin=`http://127.0.0.1:${server.address().port}`,status=await fetch(origin+'/api/status').then(r=>r.json());const post=(path,data)=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':status.csrfToken},body:JSON.stringify(data)});
 assert.equal((await post('/api/openai/key',{key:'synthetic-openai-key'})).status,200);assert.equal(store.preferences().connection,'subscription');
 assert.equal((await post('/api/settings',{connection:'openai',model,openaiEffort:'max'})).status,200);
 assert.equal((await post('/api/settings',{connection:'openai',model:'gpt-6-astra',openaiEffort:'none'})).status,400);
 assert.equal((await post('/api/settings',{connection:'openai',model:'gpt-6-astra',openaiEffort:'low'})).status,200);
 const p=await fetch(origin+'/api/settings').then(r=>r.json());assert.deepEqual(p.openaiEfforts,{[model]:'max','gpt-6-astra':'low'});assert.doesNotMatch(JSON.stringify(p),/synthetic-openai-key/);
});

test("tool image outputs remain images rather than serialized base64 text",()=>{const out=openaiInput([{role:"user",content:[{type:"tool_result",tool_use_id:"c1",content:[{type:"text",text:"photo"},{type:"image",source:{type:"base64",media_type:"image/png",data:"AA=="}}]}]}]);assert.equal(out[0].output[1].type,"input_image");assert.equal(out[0].output[0].text,"photo");});


test('GPT-4o omits reasoning and clamps output without increasing explicit small limits',async()=>{
 for(const requested of [undefined,32,128000]){let payload;await streamOpenai({model:'gpt-4o',max_tokens:requested,reasoningEffort:'high',messages:[{role:'user',content:'hello'}],request:async(_,o)=>{payload=JSON.parse(o.body);return response([message('OK')]);}});assert.equal('reasoning' in payload,false);assert.equal(payload.max_output_tokens,requested===32?32:16384);assert.equal(payload.model,'gpt-4o');}
 assert.throws(()=>openaiEffort('gpt-4o','medium'));
 const list=await listOpenaiModels('fixture',{request:async()=>Response.json({data:[{id:'gpt-4o'},{id:'chatgpt-4o-latest'}]})});assert.deepEqual(list.map(m=>m.id),['gpt-4o']);
});
test('GPT-4o tool continuation keeps calls and results with no reasoning parameter',async()=>{
 let payload;const call={type:'function_call',call_id:'c4o',name:'recall_memory',arguments:'{"query":"fixture"}'};
 const first=await streamOpenai({model:'gpt-4o',request:async()=>response([call])});assert.equal(first.reason,'tool_use');
 await streamOpenai({model:'gpt-4o',messages:[{role:'assistant',content:first.content},{role:'user',content:[{type:'tool_result',tool_use_id:'c4o',content:'fixture result'}]}],request:async(_,o)=>{payload=JSON.parse(o.body);return response([message('OK')]);}});
 assert.equal(payload.input[0].call_id,'c4o');assert.equal(payload.input[1].output,'fixture result');assert.equal('reasoning' in payload,false);
});
test('GPT-4o conversation and route preserve local tools without reporting fake reasoning effort',async()=>{
 const store=openStore(':memory:');try{store.updatePreferences({connection:'openai',model:'gpt-4o'});let captured;
 const route=connections(store,'fixture',{openaiCredentials:{has:()=>true,get:()=>'fixture'},openai:async o=>{captured=o;return{text:'OK',model:'gpt-4o',content:[],usage:{input_tokens:1,output_tokens:1}};}});
 await converse({store,model:'gpt-4o',settings:{...store.preferences(),deepThinking:true},conversation:'main',messages:[{role:'user',content:'fixture'}],provider:route.provider});
 assert.equal(captured.model,'gpt-4o');assert.equal(captured.reasoningEffort,undefined);assert.equal(captured.thinking,undefined);assert.ok(captured.tools.some(t=>t.name==='recall_memory'));
 const row=store.usage()[0];assert.equal(row.metadata.thinking,false);assert.equal(row.metadata.reasoningEffort,undefined);
 }finally{store.close();}
});
test('GPT-4o actual snapshots use official input, cache and output rates',()=>{
 const u=normalizeOpenaiUsage({input_tokens:1000,input_tokens_details:{cached_tokens:800},output_tokens:100});
 for(const id of ['gpt-4o','gpt-4o-2024-08-06','gpt-4o-2024-11-20'])assert.equal(price(u,id,'openai'),.0025);
 assert.equal(price(u,'chatgpt-4o-latest','openai'),null);
});
test('GPT-4o recent history leaves headroom and rebuilds after switching from Sol',()=>{
 const sol=contextPolicy({connection:'openai',model:'gpt-5.6-sol',contextWindowOpenai:'extended'});
 for(const profile of ['balanced','extended']){const p=contextPolicy({connection:'openai',model:'gpt-4o',contextWindowOpenai:profile});assert.equal(p.target,48000);assert.equal(p.maximum,64000);assert.notEqual(p.signature,sol.signature);}
 assert.equal(contextPolicy({connection:'openai',model:'gpt-4o',contextWindowOpenai:'legacy'}).unit,'characters');
});
