import {fileURLToPath} from 'node:url';
import {createApipodCredentials} from './apipod.mjs';
import {ChatError} from './anthropic.mjs';
import {validateOutputSchema} from './structured-output.mjs';
import {openaiOutputSchema,normalizeOpenaiOutput} from './openai-output-schema.mjs';

export const openaiModels=[{id:'gpt-6.2-sol',name:'GPT-6.2 Sol',efforts:['low','medium','high','xhigh','max']},{id:'gpt-5.6-sol',name:'GPT-5.6 Sol',efforts:['none','low','medium','high','xhigh','max']},{id:'gpt-6-astra',name:'GPT-6 Astra',efforts:['low','medium','high','xhigh','max']},{id:'gpt-4o',name:'GPT-4o',efforts:[]}];
export function openaiEffort(model,effort='medium'){
 if(!openaiModels.find(m=>m.id===model)?.efforts.includes(effort))throw new ChatError('GPT 模型或思考强度无效。');
 return effort;
}
export function openaiReasoningOptions(model,effort){return model==='gpt-4o'?{}:{reasoningEffort:openaiEffort(model,effort)};}
export function createOpenaiCredentials(options={}){return createApipodCredentials({initial:process.env.OPENAI_API_KEY?.trim()||'',path:fileURLToPath(new URL('../data/openai-key.txt',import.meta.url)),...options});}
export async function listOpenaiModels(key,{request=fetch}={}){
 const r=await request('https://api.openai.com/v1/models',{headers:{Authorization:`Bearer ${key}`},redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!r.ok){await r.body?.cancel();throw new ChatError(`OpenAI 账户验证失败（HTTP ${r.status}），请检查 Key 和权限。`);}
 const data=await r.json(),available=new Set((data.data||[]).map(m=>m.id));return openaiModels.filter(m=>available.has(m.id));
}
export function openaiInput(messages){
 const input=[];
 for(const m of messages){
  if(m.role==='assistant'&&m.content?.some?.(b=>b.type==='openai_output')){input.push(...m.content.find(b=>b.type==='openai_output').items);continue;}
  let parts=[];const flush=()=>{if(parts.length)input.push({role:m.role,content:parts});parts=[];};
  for(const b of typeof m.content==='string'?[{type:'text',text:m.content}]:m.content||[]){
   if(b.type==='text')parts.push({type:m.role==='assistant'?'output_text':'input_text',text:b.text,...(m.role==='assistant'?{annotations:[]}:{})});
   else if(b.type==='image'&&m.role!=='assistant'){const s=b.source;parts.push({type:'input_image',image_url:s.type==='base64'?`data:${s.media_type};base64,${s.data}`:s.url});}
   else if(b.type==='document'&&m.role!=='assistant'){
    const s=b.source;if(s.type==='text')parts.push({type:'input_text',text:(b.title||'')+'\n'+s.data});
    else if(s.type==='base64'&&s.media_type==='application/pdf')parts.push({type:'input_file',filename:b.title?.endsWith('.pdf')?b.title:'attachment.pdf',file_data:`data:application/pdf;base64,${s.data}`});
    else throw new ChatError('GPT 暂不支持此附件格式。');
   }else if(b.type==='tool_use'){flush();input.push({type:'function_call',call_id:b.id,name:b.name,arguments:JSON.stringify(b.input)});}
   else if(b.type==='tool_result'){flush();input.push({type:'function_call_output',call_id:b.tool_use_id,output:typeof b.content==='string'?b.content:openaiInput([{role:'user',content:b.content}]).flatMap(item=>item.content||[])});}
   else if(!['thinking','redacted_thinking'].includes(b.type))throw new ChatError('GPT 暂不支持此消息内容，未发送请求。');
  }flush();
 }return input;
}
export function normalizeOpenaiUsage(u){
 if(!u)return null;
 const details=u.input_tokens_details||{},read=details.cached_tokens||0,write=details.cache_write_tokens||0;
 return {input_tokens:Math.max(0,(u.input_tokens||0)-read-write),cache_read_input_tokens:read,
  ...(details.cache_write_tokens!==undefined?{cache_creation_input_tokens:write,
   openai_cache_write_tokens_details:{ttl_30m_tokens:details.cache_write_tokens_details?.ttl_30m_tokens??write,
    ttl_12h_tokens:details.cache_write_tokens_details?.ttl_12h_tokens??0}}:{}),
  output_tokens:u.output_tokens||0,reasoning_tokens:u.output_tokens_details?.reasoning_tokens||0,openai_total_input_tokens:u.input_tokens||0};
}
export async function streamOpenai({apiKey,model,messages=[],system='',reasoningEffort='medium',tools=[],tool_choice,output_config,max_tokens=128000,onDelta=()=>{},onMessageStart=()=>{},onUsage=()=>{},signal,request=fetch}){
 const schema=output_config?.format?.schema;
 const options=openaiReasoningOptions(model,reasoningEffort);
 const body={model,store:false,stream:true,...(options.reasoningEffort?{reasoning:{effort:options.reasoningEffort}}:{}),max_output_tokens:model==='gpt-4o'?Math.min(max_tokens,16384):max_tokens,instructions:typeof system==='string'?system:system.map(b=>b.text||'').join('\n'),input:openaiInput(messages),tools:tools.map(t=>{if(!t.input_schema)throw new ChatError('GPT 暂未适配这个工具。');return{type:'function',name:t.name,description:t.description,parameters:t.input_schema,strict:false};}),...(tool_choice?{tool_choice:tool_choice.type==='tool'?{type:'function',name:tool_choice.name}:tool_choice.type==='any'?'required':tool_choice.type}:{}),...(schema?{text:{format:{type:'json_schema',name:'roche_memory',schema:openaiOutputSchema(schema),strict:true}}}:{})};
 if(model==='gpt-6.2-sol'){
  // GPT-6.2 appends top-level instructions after input. Keep the exact existing
  // Persona/context at the front so it remains eligible for prefix caching.
  if(body.instructions)body.input.unshift({role:'developer',content:[{type:'input_text',text:body.instructions}]});
  delete body.instructions;
  body.prompt_cache_options={ttl:'30m'};
  body.include=['reasoning.encrypted_content'];
 }
 const r=await request('https://api.openai.com/v1/responses',{method:'POST',redirect:'error',headers:{'content-type':'application/json',Authorization:`Bearer ${apiKey}`},body:JSON.stringify(body),signal});
 if(!r.ok){await r.body?.cancel();const e=new ChatError(`OpenAI 请求失败（HTTP ${r.status}）。请检查额度、模型权限和配置；未切换其他连接。`);e.notBilled=true;throw e;}
 let buffer='',reply='',completed=null;const decoder=new TextDecoder();
 function consume(frame){const raw=frame.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');if(!raw||raw==='[DONE]')return;const e=JSON.parse(raw);
  if(e.type==='response.created')onMessageStart();
  if(e.type==='response.output_text.delta'){reply+=e.delta;onDelta(e.delta);}
  if(e.type==='response.completed'){completed=e.response;onUsage(normalizeOpenaiUsage(completed.usage),completed.model||model);}
  if(['response.failed','response.incomplete','error'].includes(e.type)){if(e.response?.usage)onUsage(normalizeOpenaiUsage(e.response.usage),e.response.model||model);throw new ChatError('OpenAI 回复未完成，未自动重试。');}
 }
 for await(const chunk of r.body){buffer+=decoder.decode(chunk,{stream:true});buffer=buffer.replace(/\r\n/g,'\n');let n;while((n=buffer.indexOf('\n\n'))>=0){consume(buffer.slice(0,n));buffer=buffer.slice(n+2);}}
 buffer+=decoder.decode();if(buffer.trim())consume(buffer);
 if(!completed||completed.status!=='completed')throw new ChatError('OpenAI 连接中断，未收到完整回复。');
 const items=completed.output||[],calls=items.filter(i=>i.type==='function_call').map(i=>({type:'tool_use',id:i.call_id,name:i.name,input:JSON.parse(i.arguments)}));
 let text=items.filter(i=>i.type==='message').flatMap(i=>i.content||[]).filter(c=>c.type==='output_text').map(c=>c.text).join('')||reply;
 if(!text.trim()&&!calls.length)throw new ChatError('OpenAI 没有返回可用回复。');
 if(schema){let parsed;try{parsed=JSON.parse(text);}catch{throw new ChatError('GPT 记忆结果不是完整 JSON，原文保留。');}parsed=normalizeOpenaiOutput(parsed,schema);validateOutputSchema(parsed,schema);text=JSON.stringify(parsed);}
 // Replay provider output only within this tool loop, including encrypted reasoning.
 return{text,model:completed.model||model,reason:calls.length?'tool_use':'end_turn',content:[{type:'openai_output',items},...calls],usage:normalizeOpenaiUsage(completed.usage)};
}
