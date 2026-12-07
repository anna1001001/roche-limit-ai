import test from 'node:test';
import assert from 'node:assert/strict';
import {googleInput,normalizeGoogleUsage,googleReply,listGoogleModels} from '../server/google.mjs';
const model='google/gemini-4-neon';
const chunk=(parts=[],extra={})=>({candidates:[{index:0,content:{role:'model',parts},...extra}]});
const frame=value=>'data: '+JSON.stringify(value)+'\r\n\r\n';
const response=(events)=>new Response(events.map(frame).join(''));
const answer=(text='Fixture answer',extra={})=>response([chunk([{text}],{finishReason:'STOP'}),{modelVersion:'gemini-4-neon',...extra}]);

test('native input keeps text, images and documents separate and omits foreign cache flags',()=>{
 const messages=[{role:'user',content:[
  {type:'text',text:'保存',cache_control:{type:'ephemeral'}},
  {type:'image',source:{type:'base64',media_type:'image/png',data:'AA=='}},
  {type:'document',title:'Fixture PDF',source:{type:'base64',media_type:'application/pdf',data:'QQ=='}},
  {type:'document',title:'Fixture text',source:{type:'text',data:'Original document'}},
 ]},{role:'assistant',content:[{type:'thinking',thinking:'foreign provider summary',signature:'foreign'}, {type:'text',text:'Original reply'}]}];
 const result=googleInput(messages);
 assert.equal(result[0].role,'user');assert.equal(result[0].parts[0].text,'保存');
 assert.deepEqual(result[0].parts[1],{inlineData:{mimeType:'image/png',data:'AA=='}});
 assert.deepEqual(result[0].parts[2],{inlineData:{mimeType:'application/pdf',data:'QQ=='}});
 assert.equal(result[0].parts[3].text,'Fixture text\nOriginal document');
 assert.deepEqual(result[1],{role:'model',parts:[{text:'Original reply'}]});
 assert.doesNotMatch(JSON.stringify(result),/cache_control|foreign provider|foreign/);
 assert.equal(messages[0].content[0].cache_control.type,'ephemeral');
});

test('raw Google parts win over duplicate display blocks and keep every signature in place',()=>{
 const raw={role:'model',parts:[{text:'Summary',thought:true},{functionCall:{id:'a',name:'one',args:{query:'fixture'}},thoughtSignature:'opaque-A'},{functionCall:{id:'b',name:'two',args:{}}},{text:'',thoughtSignature:'opaque-tail'}]};
 const messages=[{role:'assistant',content:[{type:'google_content',content:raw},{type:'text',text:'DO NOT DUPLICATE'},{type:'tool_use',id:'a',name:'one',input:{}},{type:'tool_use',id:'b',name:'two',input:{}}]},{role:'user',content:[{type:'tool_result',tool_use_id:'a',content:'first'},{type:'tool_result',tool_use_id:'b',content:'second'}]}];
 const result=googleInput(messages);
 assert.deepEqual(result[0],raw);
 assert.deepEqual(result[1],{role:'user',parts:[{functionResponse:{id:'a',name:'one',response:{result:'first'}}},{functionResponse:{id:'b',name:'two',response:{result:'second'}}}]});
 assert.notEqual(result[0],raw);
 assert.equal(raw.parts[1].thoughtSignature,'opaque-A');
});

test('legacy tool history maps result ids to actual call names and retains tool images',()=>{
 const result=googleInput([{role:'assistant',content:[{type:'tool_use',id:'tool-7',name:'read_camera',input:{target:'fixture'}}]},{role:'user',content:[{type:'tool_result',tool_use_id:'tool-7',content:[{type:'text',text:'fixture photo'},{type:'image',source:{type:'base64',media_type:'image/jpeg',data:'AA=='}}]}]}]);
 assert.deepEqual(result[0].parts[0],{functionCall:{id:'tool-7',name:'read_camera',args:{target:'fixture'}}});
 assert.deepEqual(result[1].parts[0],{functionResponse:{id:'tool-7',name:'read_camera',response:{result:'fixture photo'},parts:[{inlineData:{mimeType:'image/jpeg',data:'AA=='}}]}});
});

test('gateway calls without a native id can match the adapter display tool id without mutating raw parts',()=>{
 const raw={role:'model',parts:[{functionCall:{name:'recall_memory',args:{}},thoughtSignature:'opaque'}]};
 const result=googleInput([{role:'assistant',content:[{type:'google_content',content:raw},{type:'tool_use',id:'generated-call-id',name:'recall_memory',input:{}}]},{role:'user',content:[{type:'tool_result',tool_use_id:'generated-call-id',content:'fixture'}]}]);
 assert.deepEqual(result[0],raw);
 assert.deepEqual(result[1].parts[0].functionResponse,{name:'recall_memory',response:{result:'fixture'}});
});

test('invalid content and unmatched or repeated tool results fail before sending',()=>{
 for(const messages of [
  [{role:'user',content:[{type:'tool_result',tool_use_id:'missing',content:'fixture'}]}],
  [{role:'user',content:[{type:'unrecognized',text:'fixture'}]}],
  [{role:'user',content:[{type:'image',source:{type:'url',url:'file:///fixture.png'}}]}],
  [{role:'assistant',content:[{type:'tool_use',id:'a',name:'one',input:{}}]},{role:'user',content:[{type:'tool_result',tool_use_id:'a',content:'ok'},{type:'tool_result',tool_use_id:'a',content:'again'}]}],
 ])assert.throws(()=>googleInput(messages));
});

test('usage separates cached inputs and adds thought/tool prompt counts once',()=>{
 const raw={promptTokenCount:1000,cachedContentTokenCount:800,candidatesTokenCount:50,thoughtsTokenCount:150,toolUsePromptTokenCount:20,totalTokenCount:1220,serviceTier:'standard'};
 const usage=normalizeGoogleUsage(raw,'gemini-4-neon');
 assert.equal(usage.input_tokens,220);assert.equal(usage.cache_read_input_tokens,800);assert.equal(usage.output_tokens,200);
 assert.equal(usage.reasoning_tokens,150);assert.deepEqual(usage.google_usage,raw);assert.equal(usage.google_model_version,'gemini-4-neon');
 assert.equal(usage.google_service_tier,'standard');assert.equal(normalizeGoogleUsage(null),null);
 assert.notEqual(usage.google_usage,raw);
});

test('empty or unrecognized usage metadata stays unknown instead of becoming a free request',()=>{
 for(const value of [{},{serviceTier:'standard'},{totalTokenCount:100},'invalid'])assert.equal(normalizeGoogleUsage(value),null);
 assert.equal(normalizeGoogleUsage({promptTokenCount:0,totalTokenCount:0}).input_tokens,0);
});

test('incomplete usage never becomes a free or undercounted completed request',async()=>{
 for(const raw of [{thoughtsTokenCount:0},{promptTokenCount:100,totalTokenCount:180},{promptTokenCount:100,candidatesTokenCount:20},{promptTokenCount:100,thoughtsTokenCount:20}]){
  assert.equal(normalizeGoogleUsage(raw),null);
  const result=await googleReply({apiKey:'fixture',model,request:async()=>answer('Visible answer',{usageMetadata:raw})});
  assert.equal(result.usage,null);assert.equal(result.text,'Visible answer');
 }
});

test('omitted zero counts need a closed total and contradictory totals stay unknown',()=>{
 const usage=normalizeGoogleUsage({promptTokenCount:100,candidatesTokenCount:20,totalTokenCount:120});
 assert.equal(usage.input_tokens,100);assert.equal(usage.output_tokens,20);assert.equal(usage.reasoning_tokens,0);
 const noOutput=normalizeGoogleUsage({promptTokenCount:100,totalTokenCount:100});
 assert.equal(noOutput.output_tokens,0);
 assert.equal(normalizeGoogleUsage({promptTokenCount:100,candidatesTokenCount:20,thoughtsTokenCount:0,toolUsePromptTokenCount:0}).output_tokens,20);
 for(const raw of [{promptTokenCount:100,candidatesTokenCount:20,thoughtsTokenCount:3,totalTokenCount:120},{promptTokenCount:100,candidatesTokenCount:20,totalTokenCount:130},{promptTokenCount:100,candidatesTokenCount:20,toolUsePromptTokenCount:5,totalTokenCount:120}])assert.equal(normalizeGoogleUsage(raw),null);
});

test('invalid token counters and impossible cache counts cannot turn into zero estimates',()=>{
 const complete={promptTokenCount:100,candidatesTokenCount:20,thoughtsTokenCount:0,toolUsePromptTokenCount:0,totalTokenCount:120};
 for(const key of ['promptTokenCount','candidatesTokenCount','thoughtsTokenCount','toolUsePromptTokenCount','cachedContentTokenCount','totalTokenCount'])for(const value of [null,-1,0.5,NaN,Infinity,'0',Number.MAX_SAFE_INTEGER+1])assert.equal(normalizeGoogleUsage({...complete,[key]:value}),null,`${key}: ${value}`);
 assert.equal(normalizeGoogleUsage({...complete,cachedContentTokenCount:101}),null);
});

test('streaming replaces incomplete usage with the final complete snapshot without inventing tokens',async()=>{
 const seen=[],complete={promptTokenCount:100,candidatesTokenCount:20,totalTokenCount:120};
 const result=await googleReply({apiKey:'fixture',model,onUsage:usage=>seen.push(usage),request:async()=>response([{...chunk([{text:'Visible'}]),usageMetadata:{thoughtsTokenCount:0}},{...chunk([{text:' answer'}],{finishReason:'STOP'}),usageMetadata:complete}])});
 assert.equal(seen[0],null);assert.equal(result.usage.output_tokens,20);assert.equal(seen.at(-1).output_tokens,20);
 const incomplete=await googleReply({apiKey:'fixture',model,request:async()=>response([{...chunk([{text:'Visible answer'}],{finishReason:'STOP'}),usageMetadata:complete},{usageMetadata:{promptTokenCount:100,totalTokenCount:180}}])});
 assert.equal(incomplete.usage,null);
});

test('transport only selects the exact APIPod Google route and Bearer key',async()=>{
 let captured;
 const result=await googleReply({apiKey:'synthetic-neon',model,system:[{type:'text',text:'Fixture system',cache_control:{type:'ephemeral'}}],messages:[{role:'user',content:'Fixture user'}],thinkingEffort:'xhigh',max_tokens:12345,request:async(url,options)=>{captured={url,...options,payload:JSON.parse(options.body)};return answer();}});
 assert.equal(captured.url,'https://api.apipod.ai/v1beta/models/google/gemini-4-neon:streamGenerateContent?alt=sse');
 assert.equal(captured.headers.Authorization,'Bearer synthetic-neon');assert.equal(captured.headers['x-goog-api-key'],undefined);assert.equal(captured.redirect,'error');
 assert.deepEqual(captured.payload.systemInstruction,{parts:[{text:'Fixture system'}]});
 assert.deepEqual(captured.payload.generationConfig.thinkingConfig,{thinkingLevel:'XHIGH',includeThoughts:true});
 assert.equal(captured.payload.generationConfig.maxOutputTokens,12345);assert.equal(captured.payload.tools,undefined);
 assert.doesNotMatch(captured.body,/synthetic-neon|cache_control|cachedContent|temperature|topP/);
 assert.equal(result.text,'Fixture answer');assert.equal(result.model,'gemini-4-neon');assert.equal(result.reason,'end_turn');
});

test('invalid models, efforts, keys and output ceilings fail before a request',async()=>{
 let calls=0;const request=async()=>{calls++;return answer();};
 for(const options of [{model:'gemini-4-neon'},{model:'gemini-lite/gemini-4-neon'},{model:'https://example.test/steal'},{thinkingEffort:'none'},{model:'google/gemini-4-argon',thinkingEffort:'xhigh'},{max_tokens:65537},{max_tokens:0},{apiKey:''},{messages:[{role:'user',content:[{type:'unrecognized'}]}]}])await assert.rejects(googleReply({apiKey:'fixture',model,request,...options}),error=>error.notBilled===true);
 assert.equal(calls,0);
});

test('streaming separates thought summaries, retains empty signature parts and handles byte boundaries',async()=>{
 const events=[chunk([{text:'思考摘要',thought:true}]),chunk([{text:'保存'}]),chunk([{text:'',thoughtSignature:'opaque-empty'}],{finishReason:'STOP'})];
 const bytes=new TextEncoder().encode(events.map(frame).join(''));let text='',thought='',starts=0;
 const result=await googleReply({apiKey:'fixture',model,onDelta:value=>text+=value,onThinking:value=>thought+=value,onMessageStart:()=>starts++,request:async()=>new Response(new ReadableStream({start(controller){for(let i=0;i<bytes.length;i+=3)controller.enqueue(bytes.slice(i,i+3));controller.close();}}))});
 assert.equal(text,'保存');assert.equal(thought,'思考摘要');assert.equal(starts,1);
 assert.deepEqual(result.content[0],{type:'google_content',content:{role:'model',parts:events.flatMap(event=>event.candidates[0].content.parts)}});
 assert.equal(result.text,'保存');assert.equal(result.model,model);
});

test('native tool calls preserve signatures through the existing tool loop and declare only local tools',async()=>{
 const parts=[{functionCall:{id:'call-a',name:'recall_memory',args:{query:'fixture'}},thoughtSignature:'opaque-a'},{functionCall:{id:'call-b',name:'list_notes',args:{}}}];let body;
 const first=await googleReply({apiKey:'fixture',model,tools:[{name:'recall_memory',description:'Recall',input_schema:{type:'object',properties:{query:{type:'string'}}}}],tool_choice:{type:'tool',name:'recall_memory'},request:async(_,options)=>{body=JSON.parse(options.body);return response([chunk(parts,{finishReason:'STOP'})]);}});
 assert.equal(first.reason,'tool_use');assert.deepEqual(first.content.slice(1),[{type:'tool_use',id:'call-a',name:'recall_memory',input:{query:'fixture'}},{type:'tool_use',id:'call-b',name:'list_notes',input:{}}]);
 assert.deepEqual(body.tools,[{functionDeclarations:[{name:'recall_memory',description:'Recall',parametersJsonSchema:{type:'object',properties:{query:{type:'string'}}}}]}]);
 assert.deepEqual(body.toolConfig,{functionCallingConfig:{mode:'ANY',allowedFunctionNames:['recall_memory']}});
 await googleReply({apiKey:'fixture',model,messages:[{role:'assistant',content:first.content},{role:'user',content:[{type:'tool_result',tool_use_id:'call-a',content:'first'},{type:'tool_result',tool_use_id:'call-b',content:'second'}]}],request:async(_,options)=>{body=JSON.parse(options.body);return answer();}});
 assert.deepEqual(body.contents[0],{role:'model',parts});assert.equal(body.contents[1].parts[1].functionResponse.name,'list_notes');
});

test('usage snapshots overwrite stream totals and report the actual upstream model',async()=>{
 const usages=[],first={promptTokenCount:100,candidatesTokenCount:2,thoughtsTokenCount:3},last={promptTokenCount:1000,cachedContentTokenCount:800,candidatesTokenCount:50,thoughtsTokenCount:150,serviceTier:'standard'};
 const result=await googleReply({apiKey:'fixture',model:'google/gemini-4-argon',onUsage:(value,actual)=>usages.push({value,actual}),request:async()=>response([{...chunk([{text:'First'}]),usageMetadata:first,modelVersion:'gemini-4-carbon'}, {...chunk([{text:' last'}],{finishReason:'STOP'}),usageMetadata:last,modelVersion:'gemini-4-carbon'}])});
 assert.equal(result.model,'gemini-4-carbon');assert.equal(result.usage.input_tokens,200);assert.equal(result.usage.output_tokens,200);
 assert.deepEqual(result.usage.google_usage,last);assert.equal(usages.at(-1).actual,'gemini-4-carbon');assert.equal(usages.at(-1).value.output_tokens,200);
});

test('memory output limits fail before parsing and continuation never retries',async()=>{
 let calls=0,partial='';
 await assert.rejects(googleReply({apiKey:'fixture',model,purpose:'memory:review',max_tokens:10,request:async()=>response([chunk([{text:'{"cards":'}],{finishReason:'MAX_TOKENS'})])}),error=>error.code==='MEMORY_OUTPUT_LIMIT');
 await assert.rejects(googleReply({apiKey:'fixture',model,onDelta:value=>partial+=value,request:async()=>{calls++;return response([chunk([{text:'Visible partial'}],{finishReason:'CONTINUATION',continuationToken:'opaque'})]);}}),error=>error.code==='GOOGLE_CONTINUATION_REQUIRED');
 assert.equal(calls,1);assert.equal(partial,'Visible partial');
 const chat=await googleReply({apiKey:'fixture',model,request:async()=>response([chunk([{text:'Partial answer'}],{finishReason:'MAX_TOKENS'})])});assert.equal(chat.reason,'max_tokens');
});

test('structured output is passed natively and validated locally before return',async()=>{
 const schema={type:'object',properties:{cards:{type:'array'}},required:['cards'],additionalProperties:false};let body;
 const options={apiKey:'fixture',model,output_config:{format:{type:'json_schema',schema},effort:'medium'}};
 const result=await googleReply({...options,request:async(_,o)=>{body=JSON.parse(o.body);return answer('{"cards":[]}');}});
 assert.deepEqual(JSON.parse(result.text),{cards:[]});assert.equal(body.generationConfig.responseMimeType,'application/json');assert.deepEqual(body.generationConfig.responseJsonSchema,schema);assert.equal(body.generationConfig.thinkingConfig.thinkingLevel,'MEDIUM');
 for(const text of ['{"cards":"invalid"}','not json'])await assert.rejects(googleReply({...options,request:async()=>answer(text)}));
});

test('provider errors and malformed/incomplete streams expose no provider body or key',async()=>{
 for(const raw of [frame(chunk([{text:'Partial'}])),frame(chunk([{text:'',thought:true}],{finishReason:'STOP'})),frame({error:{message:'SECRET_PROVIDER_BODY'}}),'data: SECRET_PROVIDER_BODY\n\n',frame({promptFeedback:{blockReason:'SAFETY'}}),frame(chunk([{text:'Partial'}],{finishReason:'SAFETY'}))])await assert.rejects(googleReply({apiKey:'SECRET_KEY',model,request:async()=>new Response(raw)}),error=>!String(error).includes('SECRET'));
 await assert.rejects(googleReply({apiKey:'SECRET_KEY',model,request:async()=>new Response('SECRET_PROVIDER_BODY',{status:401})}),error=>error.notBilled===true&&!String(error).includes('SECRET'));
 await assert.rejects(googleReply({apiKey:'SECRET_KEY',model,request:async()=>{throw Error('SECRET_PROVIDER_BODY');}}),error=>!String(error).includes('SECRET'));
});

test('HTTP errors use fixed translatable messages and keep status separately without provider details',async()=>{
 const messages=new Map([[401,'APIPod Gemini 凭据或模型权限无效，请检查所选模型的 Key。'],[403,'APIPod Gemini 凭据或模型权限无效，请检查所选模型的 Key。'],[402,'APIPod 账户余额或额度不足，请检查 APIPod 账户；未切换其他连接。'],[429,'APIPod 的 Gemini 上游繁忙（429），已自动重试一次仍未成功；未切换其他连接，请稍后再试。'],[503,'APIPod 的 Gemini 上游暂时不可用（503），已自动重试一次仍未成功；不是 Key 或设置问题，未切换其他连接。'],[500,'APIPod Gemini 请求失败，请检查渠道状态或稍后重试；未切换其他连接。']]);
 for(const [status,message] of messages){
  let requests=0;
  await assert.rejects(googleReply({apiKey:'SECRET_KEY',model,retryDelay:0,request:async()=>{requests++;return new Response('SECRET_PROVIDER_BODY',{status});}}),error=>{assert.equal(error.message,message);assert.equal(error.httpStatus,status);assert.equal(error.notBilled,true);assert.doesNotMatch(String(error),/SECRET/);return true;});
  assert.equal(requests,[429,503].includes(status)?2:1,`HTTP ${status}`);
 }
});

test('APIPod 429/503 before any output is retried once with the same request',async()=>{
 for(const status of [429,503]){
  const sent=[];
  const result=await googleReply({apiKey:'fixture',model,retryDelay:0,request:async(url,options)=>{sent.push([url,options.body]);return sent.length===1?new Response('busy',{status}):answer('Retried answer');}});
  assert.equal(result.text,'Retried answer');assert.equal(sent.length,2);assert.deepEqual(sent[1],sent[0]);
 }
});

test('cancelling during the retry wait sends no second request and leaks no reason',async()=>{
 const controller=new AbortController();let requests=0;
 await assert.rejects(googleReply({apiKey:'fixture',model,signal:controller.signal,request:async()=>{requests++;controller.abort('SECRET_ABORT_REASON');return new Response('',{status:503});}}),error=>error.name==='AbortError'&&!String(error).includes('SECRET'));
 assert.equal(requests,1);
});

test('catalog is local and cannot probe either key or broaden the route list',async()=>{
 let requests=0;const models=await listGoogleModels('synthetic',{request:async()=>requests++});
 assert.deepEqual(models.map(item=>item.id),['google/gemini-4-argon','google/gemini-4-neon']);assert.equal(requests,0);
});

test('argument-free calls without provider ids can continue with generated local ids',async()=>{
 const raw={functionCall:{name:'list_notes'},thoughtSignature:'opaque'};
 const first=await googleReply({apiKey:'fixture',model,request:async()=>response([chunk([raw],{finishReason:'STOP'})])});
 const call=first.content.find(block=>block.type==='tool_use');assert.ok(call.id);assert.deepEqual(call.input,{});
 let sent;await googleReply({apiKey:'fixture',model,messages:[{role:'assistant',content:first.content},{role:'user',content:[{type:'tool_result',tool_use_id:call.id,content:'fixture'}]}],request:async(_,options)=>{sent=JSON.parse(options.body);return answer();}});
 assert.deepEqual(sent.contents[0].parts,[raw]);assert.deepEqual(sent.contents[1].parts[0].functionResponse,{name:'list_notes',response:{result:'fixture'}});
});

test('cancelled requests stop before transport and do not leak an abort reason',async()=>{
 const controller=new AbortController();controller.abort('SECRET_ABORT_REASON');let requests=0;
 await assert.rejects(googleReply({apiKey:'fixture',model,signal:controller.signal,request:async()=>{requests++;return answer();}}),error=>error.name==='AbortError'&&!String(error).includes('SECRET'));
 assert.equal(requests,0);
});

test('endpoint options cannot override the APIPod origin and redirects never retry',async()=>{
 let requests=0;
 await assert.rejects(googleReply({apiKey:'fixture',model,endpoint:'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent',request:async(url,options)=>{requests++;assert.ok(url.startsWith('https://api.apipod.ai/'));assert.equal(options.redirect,'error');return new Response('',{status:307,headers:{location:'https://example.test/collect'}});}}));
 assert.equal(requests,1);
});

test('a truncated or duplicated function call is never returned for execution',async()=>{
 for(const [parts,finishReason] of [
  [[{functionCall:{id:'a',name:'one',args:{}}}], 'MAX_TOKENS'],
  [[{functionCall:{id:'a',name:'one',args:{}}},{functionCall:{id:'a',name:'one',args:{}}}], 'STOP'],
  [[{functionCall:{id:'a',name:'one',args:'not an object'}}], 'STOP'],
 ])await assert.rejects(googleReply({apiKey:'fixture',model,request:async()=>response([chunk(parts,{finishReason})])}));
});

test('model-only final metadata updates the usage model without adding tokens',async()=>{
 const seen=[];const result=await googleReply({apiKey:'fixture',model,onUsage:(u,m)=>seen.push([u,m]),request:async()=>response([{...chunk([{text:'Fixture answer'}],{finishReason:'STOP'}),usageMetadata:{promptTokenCount:10,candidatesTokenCount:5,totalTokenCount:15}},{modelVersion:'gemini-4-carbon'}])});
 assert.equal(result.model,'gemini-4-carbon');assert.equal(result.usage.google_model_version,'gemini-4-carbon');assert.equal(seen.at(-1)[1],'gemini-4-carbon');assert.equal(seen.at(-1)[0].output_tokens,5);
});
