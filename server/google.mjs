import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {ChatError,memoryOutputLimitError} from './anthropic.mjs';
import {validateOutputSchema} from './structured-output.mjs';
import {googleModels,googleThinkingOptions} from './google-models.mjs';

const invalidContent=()=>new ChatError('Gemini 暂不支持此消息内容或工具续接格式，未发送请求。');
function ordinaryPart(block){
 if(block.type==='text'&&typeof block.text==='string')return {text:block.text};
 if(['image','document'].includes(block.type)){
  const source=block.source;
  if(block.type==='document'&&source?.type==='text'&&typeof source.data==='string')return {text:[block.title,source.data].filter(value=>value!==undefined&&value!=='').join('\n')};
  if(source?.type==='base64'&&typeof source.data==='string'&&typeof source.media_type==='string'&&(block.type==='image'?/^image\/(png|jpeg|webp|gif)$/.test(source.media_type):source.media_type==='application/pdf'))return {inlineData:{mimeType:source.media_type,data:source.data}};
 }
 if(['thinking','redacted_thinking'].includes(block.type))return null;
 throw invalidContent();
}
function toolResponse(block,calls){
 const call=calls.get(block.tool_use_id);
 if(!call)throw invalidContent();
 calls.delete(block.tool_use_id);
 const content=typeof block.content==='string'?[{type:'text',text:block.content}]:block.content;
 if(!Array.isArray(content))throw invalidContent();
 const parts=content.map(ordinaryPart).filter(Boolean),text=parts.filter(part=>'text' in part).map(part=>part.text).join('\n'),media=parts.filter(part=>!('text' in part));
 return {functionResponse:{...(call.id?{id:call.id}:{}),name:call.name,response:{[block.is_error?'error':'result']:text},...(media.length?{parts:media}:{})}};
}
// Keep native parts opaque. Display blocks are intentionally ignored when native
// content is present, so signatures and parallel function calls retain their order.
export function googleInput(messages=[]){
 const result=[],calls=new Map();
 for(const message of messages){
  if(!['user','assistant'].includes(message.role))throw invalidContent();
  const blocks=typeof message.content==='string'?[{type:'text',text:message.content}]:message.content;
  if(!Array.isArray(blocks))throw invalidContent();
  const native=message.role==='assistant'&&blocks.find(block=>block.type==='google_content');
  if(native){
   const content=native.content;
   if(content?.role!=='model'||!Array.isArray(content.parts))throw invalidContent();
   const displayCalls=blocks.filter(block=>block.type==='tool_use');let callIndex=0;
   for(const part of content.parts){
    if(!part.functionCall)continue;
    const call=part.functionCall,display=displayCalls[callIndex++],id=call.id||display?.id;
    if(!id||!call.name||(display&&display.name!==call.name))throw invalidContent();
    calls.set(id,{id:call.id,name:call.name});
   }
   result.push(structuredClone(content));continue;
  }
  const parts=[];
  for(const block of blocks){
   if(block.type==='tool_use'&&message.role==='assistant'){
    if(!block.id||!block.name||!block.input||typeof block.input!=='object'||Array.isArray(block.input))throw invalidContent();
    const call={id:block.id,name:block.name,args:structuredClone(block.input)};calls.set(block.id,call);parts.push({functionCall:call});
   }else if(block.type==='tool_result'&&message.role==='user')parts.push(toolResponse(block,calls));
   else{const part=ordinaryPart(block);if(part)parts.push(part);}
  }
  if(parts.length)result.push({role:message.role==='assistant'?'model':'user',parts});
 }
 return result;
}
const validTokenCount=value=>Number.isSafeInteger(value)&&value>=0;
export function normalizeGoogleUsage(usage,modelVersion){
 if(!usage||typeof usage!=='object'||Array.isArray(usage)||!validTokenCount(usage.promptTokenCount))return null;
 const keys=['promptTokenCount','cachedContentTokenCount','toolUsePromptTokenCount','candidatesTokenCount','thoughtsTokenCount','totalTokenCount'];
 if(keys.some(key=>Object.hasOwn(usage,key)&&!validTokenCount(usage[key])))return null;
 const prompt=usage.promptTokenCount,cache=usage.cachedContentTokenCount??0,toolPrompt=usage.toolUsePromptTokenCount??0,candidates=usage.candidatesTokenCount??0,thoughts=usage.thoughtsTokenCount??0,total=prompt+toolPrompt+candidates+thoughts;
 if(cache>prompt||!Number.isSafeInteger(total))return null;
 // Streaming snapshots can omit counters. A matching total proves omitted
 // output counters are zero; never infer a positive missing component.
 if(Object.hasOwn(usage,'totalTokenCount')){if(usage.totalTokenCount!==total)return null;}
 else if(!Object.hasOwn(usage,'candidatesTokenCount')||!Object.hasOwn(usage,'thoughtsTokenCount'))return null;
 return {input_tokens:prompt-cache+toolPrompt,cache_read_input_tokens:cache,output_tokens:candidates+thoughts,reasoning_tokens:thoughts,
  google_usage:structuredClone(usage),...(modelVersion?{google_model_version:modelVersion}:{}),...(usage.serviceTier?{google_service_tier:usage.serviceTier}:{})};
}
const interrupted=()=>new ChatError('APIPod Gemini 回复未完成，未自动重试或切换其他连接。');
function nativeTools(tools,choice){
 if(!Array.isArray(tools))throw invalidContent();
 const declarations=tools.map(tool=>{
  if(!tool.name||!tool.input_schema||typeof tool.input_schema!=='object')throw new ChatError('Gemini 暂未适配这个工具，未发送请求。');
  return {name:tool.name,description:tool.description||'',parametersJsonSchema:tool.input_schema};
 });
 const result=declarations.length?{tools:[{functionDeclarations:declarations}]}:{};
 if(choice){
  const mode={auto:'AUTO',any:'ANY',none:'NONE',tool:'ANY'}[choice.type];
  if(!mode||(choice.type==='tool'&&!declarations.some(tool=>tool.name===choice.name)))throw new ChatError('Gemini 工具选择无效，未发送请求。');
  result.toolConfig={functionCallingConfig:{mode,...(choice.type==='tool'?{allowedFunctionNames:[choice.name]}:{})}};
 }
 return result;
}
function systemParts(system){
 if(typeof system==='string')return system?[{text:system}]:[];
 if(!Array.isArray(system)||system.some(block=>block.type!=='text'||typeof block.text!=='string'))throw invalidContent();
 return system.map(block=>({text:block.text}));
}
// This adapter is intentionally APIPod-only. No endpoint override, redirects,
// direct Google fallback, implicit key lookup, or paid catalog verification.
export async function googleReply({apiKey,model,messages=[],system='',tools=[],tool_choice,purpose='chat',thinkingEffort,output_config,max_tokens=65536,onDelta=()=>{},onThinking=()=>{},onUsage=()=>{},onMessageStart=()=>{},signal,request=fetch,retryDelay=3000}={}){
 const schema=output_config?.format?.schema;let payload;
 try{
  if(signal?.aborted)throw new DOMException('请求已取消。','AbortError');
  const thinkingConfig=googleThinkingOptions(model,thinkingEffort===undefined?output_config?.effort:thinkingEffort);
  if(typeof apiKey!=='string'||!apiKey.trim())throw new ChatError('此 Gemini 模型尚未配置 APIPod Key。');
  if(!Number.isInteger(max_tokens)||max_tokens<1||max_tokens>65536)throw new ChatError('Gemini 单次流式输出上限须为 1 至 65536 tokens（含思考）。');
  const instructions=systemParts(system);
  const body={contents:googleInput(messages),...(instructions.length?{systemInstruction:{parts:instructions}}:{}),
   generationConfig:{maxOutputTokens:max_tokens,thinkingConfig,...(schema?{responseMimeType:'application/json',responseJsonSchema:schema}:{})},...nativeTools(tools,tool_choice)};
  payload=JSON.stringify(body);
 }catch(error){error.notBilled=true;throw error;}
 let response;
 // APIPod answers 429/503 before any output when its upstream pool is busy or
 // down. User approved exactly one automatic retry for these (2026-12-04).
 for(let attempt=0;;attempt++){
  try{
   response=await request(`https://api.apipod.ai/v1beta/models/${model}:streamGenerateContent?alt=sse`,{
    method:'POST',redirect:'error',signal,headers:{'content-type':'application/json',Authorization:`Bearer ${apiKey}`},body:payload,
   });
  }catch{
   if(signal?.aborted)throw new DOMException('请求已取消。','AbortError');
   throw interrupted();
  }
  if(attempt||![429,503].includes(response.status))break;
  await response.body?.cancel().catch(()=>{});
  try{await delay(retryDelay,undefined,{signal});}catch{throw new DOMException('请求已取消。','AbortError');}
 }
 if(!response.ok){
  await response.body?.cancel().catch(()=>{});
  const status=response.status,message=[401,403].includes(status)?'APIPod Gemini 凭据或模型权限无效，请检查所选模型的 Key。':status===402?'APIPod 账户余额或额度不足，请检查 APIPod 账户；未切换其他连接。':status===429?'APIPod 的 Gemini 上游繁忙（429），已自动重试一次仍未成功；未切换其他连接，请稍后再试。':status===503?'APIPod 的 Gemini 上游暂时不可用（503），已自动重试一次仍未成功；不是 Key 或设置问题，未切换其他连接。':'APIPod Gemini 请求失败，请检查渠道状态或稍后重试；未切换其他连接。';
  const error=new ChatError(message);error.httpStatus=status;error.notBilled=true;throw error;
 }
 let buffer='',reply='',reason=null,actualModel=model,usage=null,started=false;
 const parts=[],decoder=new TextDecoder();
 function consume(frame){
  const data=frame.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
  if(!data||data==='[DONE]')return;
  let event;try{event=JSON.parse(data);}catch{throw interrupted();}
  if(!event||typeof event!=='object'||event.error)throw interrupted();
  if(typeof event.modelVersion==='string'&&event.modelVersion)actualModel=event.modelVersion;
  if(event.usageMetadata){usage=normalizeGoogleUsage(event.usageMetadata,actualModel);onUsage(usage,actualModel);}
  else if(usage&&usage.google_model_version!==actualModel){usage={...usage,google_model_version:actualModel};onUsage(usage,actualModel);}
  if(event.promptFeedback?.blockReason)throw interrupted();
  for(const candidate of event.candidates||[]){
   if(candidate.index!==undefined&&candidate.index!==0)continue;
   if(!started){started=true;onMessageStart();}
   for(const part of candidate.content?.parts||[]){
    if(!part||typeof part!=='object')throw interrupted();
    parts.push(structuredClone(part));
    if(typeof part.text==='string'){
     if(part.thought){if(part.text)onThinking(part.text);}
     else{reply+=part.text;if(part.text)onDelta(part.text);}
    }
   }
   if(candidate.finishReason)reason=candidate.finishReason;
  }
 }
 try{
  if(!response.body)throw interrupted();
  for await(const bytes of response.body){
   if(signal?.aborted)throw new DOMException('请求已取消。','AbortError');
   buffer+=decoder.decode(bytes,{stream:true});buffer=buffer.replace(/\r\n/g,'\n');
   let end;while((end=buffer.indexOf('\n\n'))>=0){consume(buffer.slice(0,end));buffer=buffer.slice(end+2);}
  }
  buffer+=decoder.decode();if(buffer.trim())consume(buffer);
 }catch{
  if(signal?.aborted)throw new DOMException('请求已取消。','AbortError');
  throw interrupted();
 }
 if(reason==='CONTINUATION'){
  const error=interrupted();error.code='GOOGLE_CONTINUATION_REQUIRED';error.stopReason='continuation';throw error;
 }
 if(reason==='MAX_TOKENS'&&purpose.startsWith('memory:'))throw memoryOutputLimitError(max_tokens);
 if(!['STOP','MAX_TOKENS'].includes(reason))throw interrupted();
 const calls=[],ids=new Set();
 for(const part of parts){
  if(!part.functionCall)continue;
  const call=part.functionCall,args=call.args===undefined?{}:call.args;
  if(typeof call.name!=='string'||!call.name||!args||typeof args!=='object'||Array.isArray(args)||call.partialArgs)throw interrupted();
  const id=call.id||`google_${randomUUID()}`;
  if(ids.has(id))throw interrupted();ids.add(id);
  calls.push({type:'tool_use',id,name:call.name,input:structuredClone(args)});
 }
 if(reason==='MAX_TOKENS'&&calls.length)throw interrupted();
 if(!reply.trim()&&!calls.length)throw interrupted();
 if(schema){
  let parsed;try{parsed=JSON.parse(reply);}catch{throw new ChatError('Gemini 结构化结果不是完整 JSON，未保存，原文保留。');}
  try{validateOutputSchema(parsed,schema);}catch{throw new ChatError('Gemini 结构化结果未通过本地校验，未保存，原文保留。');}
 }
 return {text:reply,model:actualModel,reason:reason==='MAX_TOKENS'?'max_tokens':calls.length?'tool_use':'end_turn',content:[{type:'google_content',content:{role:'model',parts}},...calls],usage};
}
export async function listGoogleModels(){return googleModels.map(model=>({...model}));}
