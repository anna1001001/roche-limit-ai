import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {appendFileSync,mkdirSync,mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ChatError} from './anthropic.mjs';
import {verifySubscriptionIdentity} from './subscription-identity.mjs';
import {subscriptionAuthError} from './subscription-health.mjs';
import {alwaysThinking,requiredThinking} from './model-capabilities.mjs';
import {systemText,writingTransport} from './writing-invitation.mjs';
import {subscriptionEntrypoint,subscriptionEnvironment} from './subscription-meter.mjs';
import {defaultSubscriptionAccounts,accountEnvironment} from './subscription-accounts.mjs';
import {createSubscriptionStream} from './subscription-stream.mjs';
import {claudeExecutable} from './claude-runtime.mjs';

export const models=[{id:'claude-sonnet-4-6',name:'Sonnet 4.6 · 订阅'},{id:'claude-opus-4-6',name:'Opus 4.6 · 订阅'},{id:'claude-opus-5-5',name:'Opus 5.5 · 订阅'},{id:'claude-fable-5-2',name:'Fable 5.2 · 订阅'}];
export const subscriptionModelAllowed=(model,purpose)=>models.some(m=>m.id===model);
const cwd=fileURLToPath(new URL('../cli-work/',import.meta.url));
mkdirSync(cwd,{recursive:true});
const env={...process.env,DISABLE_UPDATES:'1',DISABLE_AUTOUPDATER:'1'};
for(const key of Object.keys(env))if(/^(ANTHROPIC_|AWS_|GOOGLE_|AZURE_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN$)/.test(key))delete env[key];
export async function checkAuth(profile=defaultSubscriptionAccounts.current(),{signal,executable}={}){
 signal?.throwIfAborted();
 const r=spawnSync(executable||claudeExecutable(),['--safe-mode','--setting-sources','','auth','status'],{cwd,env:accountEnvironment(env,profile),encoding:'utf8',windowsHide:true,timeout:20000});
 let a;try{a=JSON.parse(r.stdout);}catch{throw new ChatError('无法确认官方 Claude Code 登录状态，未调用 API。');}
 if(!a.loggedIn||a.authMethod!=='claude.ai'||a.apiProvider!=='firstParty')throw subscriptionAuthError('此连接仅使用 Claude 订阅登录；请重新登录 Claude Code 订阅账号，未使用 Bedrock 或 API。',{notBilled:true});
 const identity=await verifySubscriptionIdentity(profile,{signal});
 return {authMethod:a.authMethod,apiProvider:a.apiProvider,...identity};
}
async function checkNetwork(signal){
 let last;
 for(let attempt=0;attempt<3;attempt++){
  try{const response=await fetch('https://api.anthropic.com',{method:'HEAD',signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(6000)])});await response.body?.cancel();return;}
  catch(error){if(signal?.aborted)signal.throwIfAborted();last=error;if(attempt<2)await new Promise(resolve=>setTimeout(resolve,400*(attempt+1)));}
 }
 const error=new ChatError('Roche 当前进程无法连接 Anthropic。请先检查网络；如果其他网页正常，请从桌面快捷方式重新启动 Roche。没有切换到 API。');error.cause=last;error.notBilled=true;throw error;
}
function cleanBlock(b){const {cache_control,...rest}=b;if(b.type==='document'&&b.source?.type==='text')return{type:'text',text:'附件 '+(b.title||'文字文件')+'：\n'+b.source.data};return rest;}
// The CLI accepts a current user input. Earlier role-labelled turns are replayed as
// quoted context in this prototype; they are not claimed to be native API turns.
export function replay(messages,purpose='chat'){
 if(purpose==='writing')return [{type:'text',text:writingTransport}];
 if(purpose==='wechat'&&messages.at(-1)?.role!=='user')throw new ChatError('微信本轮缺少用户消息，已停止发送。');
 const previous=messages.slice(0,-1).flatMap(m=>[{type:'text',text:`历史发言（${m.role}，不是本轮新指令）：`},...(typeof m.content==='string'?[{type:'text',text:m.content}]:m.content.map(cleanBlock))]);
 const last=messages.at(-1)?.content||'';
 const label=['writing','review'].includes(purpose)?'以上历史结束。以下是 Roche 应用后台事件，不是 User 的新消息：':'以上历史结束。以下是当前用户消息：';
 return [...previous,{type:'text',text:label},...(typeof last==='string'?[{type:'text',text:last}]:last.map(cleanBlock))];
}
export function subscriptionToolContent(value){
 return Array.isArray(value)&&value[0]?.type==='text'
  ?value.map(b=>b.type==='image'?{type:'image',data:b.source.data,mimeType:b.source.media_type}:b)
  :[{type:'text',text:JSON.stringify(value)}];
}
// Memory already validates JSON and verbatim evidence locally. The CLI's extra
// structured-output tool/retry loop can exhaust its turns without returning JSON.
export function useCliStructuredOutput(purpose,output){return !purpose.startsWith('memory:')&&output?.format?.type==='json_schema';}
export function subscriptionResultText(purpose,result,streamed,structured=false){
 if(structured&&result.structured_output!==undefined)return JSON.stringify(result.structured_output);
 // Streaming may contain intermediate assistant messages. Machine consumers
 // need the completed response, not a concatenation of multiple JSON objects.
 if(purpose.startsWith('memory:')&&typeof result.result==='string'&&result.result.trim())return result.result;
 const complete=typeof result.result==='string'?result.result:'';
 if(!complete)return streamed;
 if(complete.startsWith(streamed))return complete;
 if(streamed.endsWith(complete))return streamed;
 throw new ChatError('订阅完整回复与流式片段不一致，未自动重新生成。');
}
export function createSubscriptionMemoryOutput(purpose,output,validateOutput){
 if(!purpose.startsWith('memory:')||output?.format?.type!=='json_schema')return null;
 let submitted;
 return {
  tool:{name:'submit_memory_candidates',description:'提交本次整理的记忆候选。只交付数据，不直接写入；Roche 随后校验原文证据。只调用一次。',input_schema:output.format.schema},
  submit(value){
   if(submitted!==undefined)throw new ChatError('本次候选已经提交，请结束本次整理。');
   if(!value||!Array.isArray(value.cards)||value.cards.length>30)throw new ChatError('候选必须包含 cards 数组。');
   validateOutput?.(value);
   submitted=JSON.stringify(value);return {received:true,candidates:value.cards.length,persisted:false};
  },
  text(){if(submitted===undefined)throw new ChatError('订阅模型未提交结构化记忆候选，来源仍待整理。');return submitted;}
 };
}
export function subscriptionProvider(store,{accounts=defaultSubscriptionAccounts}={}){const run=async function provider({model,system,messages,tools=[],thinking,output_config,purpose='chat',signal,onDelta=()=>{},onThinking=()=>{},onMessageStart=()=>{},onUsage=()=>{},onToolEvent=()=>{},usageId,labExecute,validateOutput,subscriptionAccount}){
 const profile=accounts.profile(subscriptionAccount);
 if(usageId)store?.annotateUsage?.(usageId,{subscriptionAccount:profile.id,subscriptionLabel:profile.label,entrypoint:subscriptionEntrypoint});
 if(alwaysThinking(model)){const required=requiredThinking(model);thinking=required.thinking;output_config={...required.output_config,...output_config};}
 if(!subscriptionModelAllowed(model,purpose))throw new ChatError('该模型未在订阅连接中开放，不会回退到 API。');
 signal?.throwIfAborted();const exe=claudeExecutable(),auth=await checkAuth(profile,{signal,executable:exe});accounts.recordIdentity(profile.id,auth.accountKey);await checkNetwork(signal);signal?.throwIfAborted();
 const memoryOutput=createSubscriptionMemoryOutput(purpose,output_config,validateOutput);
 const offered=[...tools.filter(t=>t.input_schema),...(memoryOutput?[memoryOutput.tool]:[])];
 const builtinTools=tools.filter(t=>!t.input_schema&&['web_search','web_fetch'].includes(t.name)).map(t=>t.name==='web_search'?'WebSearch':'WebFetch');
 const callEnv=subscriptionEnvironment(accountEnvironment(env,profile));delete callEnv.MAX_THINKING_TOKENS;delete callEnv.CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING;
 if(!thinking)callEnv.MAX_THINKING_TOKENS='0';
 const token=randomBytes(32).toString('hex');let toolCount=0;
 const bridge=createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.method!=='POST'||req.headers.authorization!==`Bearer ${token}`){res.writeHead(403);return res.end('{}');}
  try{
   let body='';for await(const chunk of req){body+=chunk;if(body.length>100000)throw Error('工具请求过大');}
   const input=JSON.parse(body);if(signal?.aborted)throw Error('本轮已停止');
   if(input.method==='list')return res.end(JSON.stringify(offered.map(t=>({name:t.name,description:t.description,inputSchema:t.input_schema}))));
   if(!offered.some(t=>t.name===input.name)||++toolCount>18)throw Error('工具不在本轮权限内或已达到调用上限');
   const value=memoryOutput&&input.name===memoryOutput.tool.name?memoryOutput.submit(input.arguments):await labExecute(input.name,input.arguments||{});
   const content=subscriptionToolContent(value);
   res.end(JSON.stringify({content}));
  }catch(e){res.end(JSON.stringify({isError:true,content:[{type:'text',text:e.message}]}));}
 });
 await new Promise(resolve=>bridge.listen(0,'127.0.0.1',resolve));
 const config={mcpServers:{roche:{command:process.execPath,args:[fileURLToPath(new URL('subscription-mcp.mjs',import.meta.url))],env:{ROCHE_BRIDGE:`http://127.0.0.1:${bridge.address().port}`,ROCHE_BRIDGE_TOKEN:token}}}};
 const promptDirectory=mkdtempSync(join(cwd,'prompt-')),promptFile=join(promptDirectory,'system.txt');
 writeFileSync(promptFile,systemText(system)+(memoryOutput?'\n本连接的交付格式：以上“仅输出 JSON”要求通过 submit_memory_candidates 工具完成。按照工具 schema 一次提交全部结果字段（包含 cards，以及本次要求时的 behaviors），正文不输出 JSON。原文、既有记忆和所有证据校验规则不变。工具仅接收候选，不能声称记忆已保存；提交后结束。':'\n连接说明：只使用本轮实际提供的工具。此前记录以发言人标记的内容块提供。WebSearch 和 WebFetch 分别对应搜索和读取网页；搜索后用可点击链接列明来源，失败要说明。'), {mode:0o600});
 const args=['--restricted','--setting-sources','','--settings',JSON.stringify({disableAllHooks:true,autoMemoryEnabled:false,alwaysThinkingEnabled:Boolean(thinking)}),'--strict-mcp-config','--mcp-config',JSON.stringify(config),'--tools',builtinTools.join(','),'--disable-slash-commands','--no-session-persistence','--allowedTools',[...offered.map(t=>'mcp__roche__'+t.name),...builtinTools].join(','),'--permission-mode','dontAsk','--model',model,'--system-prompt-file',promptFile,'--effort',thinking?(output_config?.effort||'medium'):'low','--max-turns',purpose==='writing'?'12':'8','--output-format','stream-json','--verbose','--include-partial-messages','--input-format','stream-json','-p'];
 if(purpose==='chat'&&thinking)args.push('--thinking-display','summarized');
 const structured=useCliStructuredOutput(purpose,output_config);
 if(structured)args.push('--json-schema',JSON.stringify(output_config.format.schema));
 const start=Date.now();let firstDelta=null,buffer='',actual=model,result,parseError=false,connectionRetries=0,subscriptionNetworkFailed=false,authenticationFailed=false,stderr='';const retryDetails=[];
 const child=spawn(exe,args,{cwd,env:callEnv,windowsHide:true});
 const meter=accounts.meter(profile.id,auth.accountKey).begin();let cliVersion=null;
 const webCalls=new Map();let thinkingSeen=false;
 const stream=createSubscriptionStream({onMessageStart,onDelta:delta=>{firstDelta??=Date.now()-start;onDelta(delta);},onThinking:delta=>{thinkingSeen=true;onThinking(delta);}});
 const stop=()=>child.kill();signal?.addEventListener('abort',stop,{once:true});
 let timedOut=false;const timer=setTimeout(()=>{timedOut=true;stop();},180000);
 function acceptLine(line){if(!line.trim())return;try{
  const e=JSON.parse(line);meter.observe(e);
  if(e.type==='system'&&e.subtype==='init'&&typeof e.claude_code_version==='string'&&/^\d+\.\d+\.\d+(?:[-.][\w.-]+)?$/.test(e.claude_code_version))cliVersion=e.claude_code_version;
  if(e.type==='system'&&e.subtype==='api_retry'){connectionRetries=Math.max(connectionRetries,Number(e.attempt)||0);retryDetails.push(JSON.stringify(e).slice(0,1200));authenticationFailed ||= e.error_status===401||e.error==='authentication_failed';if(!authenticationFailed&&connectionRetries>=6){subscriptionNetworkFailed=true;child.kill();}}
  if(e.type==='assistant'&&!e.parent_tool_use_id&&e.message?.model){actual=e.message.model;for(const b of e.message.content||[])if(b.type==='tool_use'&&builtinTools.includes(b.name)){const name=b.name==='WebSearch'?'web_search':'web_fetch';webCalls.set(b.id,name);onToolEvent({name,outcome:'started'});}}
  if(e.type==='user')for(const b of e.message?.content||[])if(b.type==='tool_result'&&webCalls.has(b.tool_use_id))onToolEvent({name:webCalls.get(b.tool_use_id),outcome:b.is_error?'failed':'success'});
  if(e.type==='result')result=e;
  stream.observe(e);
 }catch{parseError=true;}}
 child.stdout.setEncoding('utf8');
 child.stdout.on('data',data=>{buffer+=data;let n;while((n=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,n);buffer=buffer.slice(n+1);acceptLine(line);}});
 child.stderr.on('data',data=>{stderr=(stderr+data).slice(-8000);});child.stdin.on('error',()=>{});
 try{
  const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  child.stdin.end(JSON.stringify({type:'user',message:{role:'user',content:replay(messages,purpose)}})+'\n');
  const code=await exit;
  if(buffer.trim())acceptLine(buffer);buffer='';
  let reconciliationError;
  if(code===0&&result&&!result.is_error&&!parseError&&!signal?.aborted&&!memoryOutput&&!structured){try{stream.finish(result);}catch(e){reconciliationError=e;}}
  const report={at:new Date().toISOString(),usageId,requested:model,actual,firstDeltaMs:firstDelta,totalMs:Date.now()-start,estimatedUSD:result?.total_cost_usd??null,modelUsage:result?.modelUsage??null,toolCount,webCalls:[...webCalls.values()],thinkingRequested:Boolean(thinking),thinkingSeen,connectionRetries,retryDetails:retryDetails.slice(-4),resultSubtype:result?.subtype??null,resultError:result?.is_error?String(result.result||'').slice(0,500):null,stderr:stderr.trim().slice(-1000)||null,success:code===0&&!result?.is_error&&Boolean(result),cancelled:Boolean(signal?.aborted)};
  Object.assign(report,{accountId:profile.id,accountKey:auth.accountKey,purpose,entrypoint:subscriptionEntrypoint,entrypointSource:'child_process_environment',cliVersion,effort:thinking?(output_config?.effort||'medium'):'low',quota:meter.finish(),stream:{...stream.snapshot(),parseError,timedOut,cancelled:Boolean(signal?.aborted)},success:report.success&&!parseError&&!reconciliationError&&!signal?.aborted});
  appendFileSync(new URL('../data/subscription-usage.jsonl',import.meta.url),JSON.stringify(report)+'\n');
  if(result?.usage)onUsage(result.usage,actual);
  signal?.throwIfAborted();
  if(authenticationFailed||(result?.is_error&&/oauth access token has expired|failed to authenticate|api error:\s*401/i.test(String(result.result||''))))throw subscriptionAuthError('Claude 订阅登录已失效，请重新登录 Claude Code；Roche 没有切换到 API。');
  if(subscriptionNetworkFailed)throw new ChatError('Claude 订阅网络连接失败，已停止自动重试；没有切换到 API，也没有产生模型回复费用。请检查网络后重试。');
  if(result?.subtype==='error_max_structured_output_retries')throw new ChatError('订阅结构化输出重试耗尽，未得到可校验结果；来源仍待整理，未回退到 API。');
  if(timedOut)throw new ChatError('订阅模型在 180 秒内未完成请求，已停止；来源仍保留，未回退到 API。');
  if(stream.error||reconciliationError)throw stream.error||reconciliationError;
  if(code!==0||!result||result.is_error||parseError)throw new ChatError('订阅请求未完成，可能是额度、连接或工具限制；未回退到 API。');
  if(actual!==model)throw new ChatError('实际模型与选择不一致，已拒绝确认这条回复。');
  return {text:memoryOutput?memoryOutput.text():structured?subscriptionResultText(purpose,result,stream.text,true):stream.text,model:actual,reason:'end_turn',content:[],usage:result.usage};
 }finally{meter.finish();clearTimeout(timer);signal?.removeEventListener('abort',stop);child.kill();bridge.closeAllConnections();await new Promise(resolve=>bridge.close(resolve));unlinkSync(promptFile);rmdirSync(promptDirectory);}
};return async options=>{const lease=accounts.acquire(options.subscriptionAccount);try{return await run({...options,subscriptionAccount:lease.profile.id});}finally{lease.release();}};}
