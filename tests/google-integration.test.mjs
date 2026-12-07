import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {connections} from '../server/connections.mjs';
import {createApp} from '../server/app.mjs';
import {converse} from '../server/space.mjs';
import {cachePlan} from '../server/cache-plan.mjs';
import {contextPolicy} from '../server/context-window.mjs';
import {validateTaskSettings} from '../server/task-policy.mjs';
import {memoryOutputTokens,memoryRequestTimeout} from '../server/memory-output.mjs';
import {googleReply} from '../server/google.mjs';

const argon='google/gemini-4-argon',neon='google/gemini-4-neon';
const keys={[argon]:'synthetic-argon-key',[neon]:'synthetic-neon-key'};
const credentials=(values=keys)=>({has:model=>Boolean(values[model]),get:model=>values[model]||'',values:()=>Object.values(values)});
function storeFixture(t){const store=openStore(':memory:');store.updatePreferences({proactive:false,eveningWritingEnabled:false,spaceReviewConversation:'fixture-disabled'});t.after(()=>store.close());return store;}
function appFixture(t,store,extra={}){
 const googleCredentials=extra.googleCredentials||credentials(),routes=connections(store,undefined,{googleCredentials,google:async()=>{throw Error('Unexpected model invocation');}});
 const app=createApp({store,googleCredentials,provider:routes.provider,modelProvider:routes.catalog,speechOptions:{credentials:()=>({})},...extra});t.after(()=>app.emit('close'));
 return async(method,url,input,headers={})=>{let status,text='';const req={method,url,headers:{host:'127.0.0.1:3210',...headers},socket:{localPort:3210,remoteAddress:'127.0.0.1'},async *[Symbol.asyncIterator](){if(input!==undefined)yield Buffer.from(JSON.stringify(input));}},res={headersSent:false,setHeader(){},writeHead(code){status=code;this.headersSent=true;},write(chunk){text+=String(chunk);},end(chunk){if(chunk)text+=String(chunk);}};await app.listeners('request')[0](req,res);return {status,body:text?JSON.parse(text):null};};
}

test('Google credentials are model-specific environment snapshots with no legacy fallback',async()=>{
 const {createGoogleCredentials}=await import('../server/google-credentials.mjs');
 const env={GEMINI_ARGON_API_KEY:'  synthetic-argon-key  ',GEMINI_NEON_API_KEY:'synthetic-neon-key',GEMINI_API_KEY:'legacy-secret',APIPOD_API_KEY:'shared-secret'};
 const c=createGoogleCredentials({env});env.GEMINI_ARGON_API_KEY='changed';assert.equal(c.get(argon),'synthetic-argon-key');assert.equal(c.get(neon),'synthetic-neon-key');assert.equal(c.has('gemini-4-argon'),false);assert.equal(c.get('google-lite/gemini-4-neon'),'');assert.deepEqual(c.values(),Object.values(keys));
 const empty=createGoogleCredentials({env:{GEMINI_API_KEY:'legacy-secret',APIPOD_API_KEY:'shared-secret'}});assert.equal(empty.has(argon),false);assert.equal(empty.has(neon),false);assert.deepEqual(empty.values(),[]);
 const one=createGoogleCredentials({env:{GEMINI_ARGON_API_KEY:'one-synthetic-key',GEMINI_NEON_API_KEY:'bad\nkey'}});assert.equal(one.has(argon),true);assert.equal(one.has(neon),false);
});

test('catalog filters exact Google routes by their independent keys without account or model requests',async()=>{
 let calls=0;const routes=connections(null,undefined,{googleCredentials:credentials({[argon]:keys[argon]}),google:async()=>calls++,api:async()=>calls++,auth:()=>calls++});
 assert.deepEqual((await routes.catalog(null,'google')).map(m=>m.id),[argon]);assert.equal(calls,0);
 await assert.rejects(routes.provider({connection:'google',model:neon}),e=>e.notBilled===true&&/Key/.test(e.message));await assert.rejects(routes.provider({connection:'google',model:'google-lite/gemini-4-argon'}),e=>e.notBilled===true);assert.equal(calls,0);
});

test('provider dispatch uses only the selected model key and never falls back',async()=>{
 const seen=[];let legacy=0;const store={preferences:()=>({googleEfforts:{[neon]:'xhigh'}})},routes=connections(store,'legacy',{googleCredentials:credentials(),google:async o=>{seen.push(o);return{text:'ok',model:o.model};},api:async()=>legacy++,subscription:async()=>legacy++});
 await routes.provider({connection:'google',model:argon});await routes.provider({connection:'google',model:neon});await routes.provider({connection:'google',model:neon,thinkingEffort:'low'});
 assert.deepEqual(seen.map(o=>[o.model,o.apiKey,o.thinkingEffort]),[[argon,keys[argon],'medium'],[neon,keys[neon],'xhigh'],[neon,keys[neon],'low']]);assert.equal(legacy,0);
 await assert.rejects(routes.provider({connection:'google',model:argon,thinkingEffort:'xhigh'}));assert.equal(seen.length,3);
});

test('settings expose independent readiness and persist validated per-model efforts without credentials',async t=>{
 const store=storeFixture(t),dispatch=appFixture(t,store),status=await dispatch('GET','/api/status'),headers={'content-type':'application/json','x-csrf-token':status.body.csrfToken};
 assert.deepEqual((await dispatch('GET','/api/settings')).body.googleConfigured,{argon:true,neon:true});
 for(const [model,googleEffort]of [[argon,'medium'],[neon,'xhigh']])assert.equal((await dispatch('POST','/api/settings',{connection:'google',model,googleEffort},headers)).status,200);
 assert.equal((await dispatch('POST','/api/settings',{connection:'google',model:argon,googleEffort:'xhigh'},headers)).status,400);assert.equal(store.preferences().model,neon);
 assert.equal((await dispatch('POST','/api/settings',{connection:'google',model:'gemini-4-neon'},headers)).status,400);
 const p=(await dispatch('GET','/api/settings')).body;assert.deepEqual(p.googleEfforts,{[argon]:'medium',[neon]:'xhigh'});assert.doesNotMatch(JSON.stringify(p),/synthetic-.*-key/);assert.equal((await dispatch('GET','/api/status')).body.configured,true);
 const revision=store.conversationPersona('main').revision||1;assert.equal((await dispatch('POST','/api/conversation-thinking',{conversation:'main',enabled:true,revision},headers)).status,400);
 assert.equal((await dispatch('POST','/api/google/key',{key:'ignored-key'},headers)).status,404);
 store.updatePreferences({connection:'subscription'});assert.equal((await dispatch('POST','/api/settings',{googleEffort:'high'},headers)).status,400);
});

test('missing one model key keeps the other catalog available and unavailable selection unready',async t=>{
 const store=storeFixture(t);store.updatePreferences({connection:'google',model:neon});const dispatch=appFixture(t,store,{googleCredentials:credentials({[argon]:keys[argon]})});
 const p=(await dispatch('GET','/api/settings')).body;assert.deepEqual(p.googleConfigured,{argon:true,neon:false});assert.equal((await dispatch('GET','/api/status')).body.configured,false);
 assert.deepEqual((await dispatch('GET','/api/models?connection=google')).body.models.map(m=>m.id),[argon]);
});

test('chat captures Google effort across native tool continuations without Claude thinking or web tools',async t=>{
 const store=storeFixture(t);store.updatePreferences({connection:'google',model:neon,googleEfforts:{[neon]:'high'}});const seen=[];
 await converse({store,model:neon,settings:{...store.preferences(),deepThinking:true},conversation:'main',messages:[{role:'user',content:'保存 设置 关闭'}],provider:async o=>{
  seen.push(o);if(seen.length===1){store.updatePreferences({googleEfforts:{[neon]:'low'}});return {text:'',model:neon,reason:'tool_use',content:[{type:'google_content',content:{role:'model',parts:[{functionCall:{id:'g1',name:'recall_memory',args:{query:'fixture'}},thoughtSignature:'opaque-signature'}]}},{type:'tool_use',id:'g1',name:'recall_memory',input:{query:'fixture'}}]};}
  return {text:'原样正文',model:neon,reason:'end_turn',content:[]};
 }});
 assert.equal(seen.length,2);for(const o of seen){assert.equal(o.thinkingEffort,'high');assert.equal(o.thinking,undefined);assert.equal(o.reasoningEffort,undefined);assert.ok(o.tools.every(tool=>tool.input_schema));assert.equal(o.systemCacheTtl,undefined);assert.doesNotMatch(JSON.stringify(o.messages),/cache_control/);}
 assert.match(JSON.stringify(seen[1].messages),/opaque-signature/);assert.match(JSON.stringify(seen[1].messages),/tool_result/);assert.match(JSON.stringify(seen[0].messages),/保存 设置 关闭/);assert.ok(store.usage().every(row=>row.metadata.thinkingEffort==='high'&&row.metadata.cacheMode==='implicit'&&!row.metadata.cacheTtl));
});

test('Google cache and context policies stay independent and preserve source messages',()=>{
 const messages=[{role:'user',content:'past'},{role:'assistant',content:'reply'},{role:'user',content:'now'}],before=JSON.stringify(messages),p=cachePlan('system',messages,[],'runtime','1h','google');
 assert.equal(p.systemCacheTtl,undefined);assert.equal(p.metadata.cacheTtl,undefined);assert.equal(p.metadata.cacheMode,'implicit');assert.doesNotMatch(JSON.stringify(p.messages),/cache_control/);assert.equal(JSON.stringify(messages),before);
 assert.equal(contextPolicy({connection:'google',model:argon,contextWindowApi:'legacy',contextWindowGoogle:'balanced'}).maximum,96000);assert.equal(contextPolicy({connection:'google',model:neon,contextWindowGoogle:'legacy'}).maximum,36000);assert.deepEqual(validateTaskSettings({contextWindowGoogle:'extended'}),{contextWindowGoogle:'extended'});assert.throws(()=>validateTaskSettings({contextWindowGoogle:'invalid'}));
});

test('Google memory tasks reserve reasoning and JSON delivery space with bounded deadlines',()=>{
 for(const model of [argon,neon]){assert.equal(memoryOutputTokens(model,'memory:selection'),8192);assert.equal(memoryOutputTokens(model,'memory:curation'),32768);assert.equal(memoryRequestTimeout(model,'memory:selection'),220000);assert.equal(memoryRequestTimeout(model,'memory:curation'),600000);}
 assert.equal(memoryOutputTokens('other','memory:selection'),1500);
});

test('native Gemini tool replies pass through converse with the right key, fixed effort and unchanged signatures',async t=>{
 const store=storeFixture(t);store.updatePreferences({connection:'google',model:neon,googleEfforts:{[neon]:'high'}});const requests=[];
 const request=async(url,options)=>{
  const body=JSON.parse(options.body);requests.push({url,options,body});
  if(requests.length===1)store.updatePreferences({googleEfforts:{[neon]:'low'}});
  const parts=requests.length===1?[{functionCall:{id:'native-call',name:'recall_memory',args:{query:'fixture'}},thoughtSignature:'literal-opaque-signature'}]:[{text:'保存、设置、关闭。'}];
  return new Response('data: '+JSON.stringify({modelVersion:'gemini-4-neon',candidates:[{index:0,content:{role:'model',parts},finishReason:'STOP'}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:5,thoughtsTokenCount:10}})+'\n\n');
 };
 const routes=connections(store,undefined,{googleCredentials:credentials(),google:options=>googleReply({...options,request})});
 const result=await converse({store,provider:routes.provider,model:neon,settings:store.preferences(),conversation:'main',messages:[{role:'user',content:'合成中文原文'}]});
 assert.equal(result.text,'保存、设置、关闭。');assert.equal(requests.length,2);
 for(const {url,options,body}of requests){assert.equal(url,'https://api.apipod.ai/v1beta/models/google/gemini-4-neon:streamGenerateContent?alt=sse');assert.equal(options.headers.Authorization,'Bearer '+keys[neon]);assert.equal(body.generationConfig.thinkingConfig.thinkingLevel,'HIGH');assert.doesNotMatch(JSON.stringify(body),/cache_control|cacheTtl|web_search_2025|web_fetch_2025/);}
 const continuation=requests[1].body.contents;assert.ok(continuation.some(m=>m.parts.some(p=>p.thoughtSignature==='literal-opaque-signature')));assert.ok(continuation.some(m=>m.parts.some(p=>p.functionResponse?.name==='recall_memory')));
 assert.ok(store.usage().every(row=>row.model==='gemini-4-neon'&&row.usage.output_tokens===15));
});

test('Google writing preserves system-only task controls and uses implicit cache metadata',async t=>{
 const store=storeFixture(t);let sent;
 await converse({store,model:argon,settings:{...store.preferences(),connection:'google',model:argon},purpose:'writing',conversation:'main',provider:async options=>{sent=options;return {text:'fixture',model:argon,content:[]};}});
 assert.ok(Array.isArray(sent.system));assert.match(sent.system.map(b=>b.text).join('\n'),/Roche 系统写作任务控制/);assert.deepEqual(sent.messages,[{role:'user',content:'.'}]);assert.doesNotMatch(JSON.stringify(sent.system),/cache_control/);assert.equal(sent.systemCacheTtl,undefined);assert.equal(sent.thinkingEffort,'medium');assert.equal(store.usage()[0].metadata.cacheMode,'implicit');assert.equal(store.usage()[0].metadata.cacheTtl,undefined);
});

test('status redaction knows both independent Google keys',async t=>{
 const store=storeFixture(t);store.updatePreferences({connection:'google',model:keys[argon]+' '+keys[neon]});const dispatch=appFixture(t,store),status=await dispatch('GET','/api/status');
 assert.equal(status.body.model,'[已隐藏密钥] [已隐藏密钥]');assert.deepEqual(status.body.googleConfigured,{argon:true,neon:true});assert.equal(status.body.configured,false);
});

test('direct memory calls record the exact per-model effort without a cache TTL',async t=>{
 const store=storeFixture(t);store.updatePreferences({googleEfforts:{[argon]:'low',[neon]:'xhigh'}});const id=store.startUsage(argon,'memory:curation','main',{connection:'google'});let sent;
 const routes=connections(store,undefined,{googleCredentials:credentials(),google:async options=>{sent=options;return{text:'{"cards":[]}',model:argon};}});
 await routes.provider({connection:'google',model:argon,usageId:id,purpose:'memory:curation'});
 assert.equal(sent.thinkingEffort,'low');assert.equal(store.usage()[0].metadata.thinkingEffort,'low');assert.equal(store.usage()[0].metadata.cacheMode,'implicit');assert.equal(store.usage()[0].metadata.cacheTtl,undefined);
});
