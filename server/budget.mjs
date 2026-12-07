import {taskSettings} from './task-policy.mjs';
import {ChatError} from './anthropic.mjs';
import {cacheStrategy,cacheWriteDurations} from './cache-plan.mjs';
const cacheStrategies=['layered-v2','anchored-v3','stable-history-v4',cacheStrategy];
const tokenGroup=()=>({calls:0,read:0,write:0,input:0});
const cacheScopes=()=>({chat:tokenGroup(),tool:tokenGroup(),background:tokenGroup(),continuousChat:tokenGroup()});
const emptyCache=()=>({hitTokens:0,missTokens:0,hitCost:0,missCost:0,reportedCalls:0,byStrategy:{},scopes:cacheScopes()});
const addTokens=(group,usage)=>{group.calls++;group.read+=usage.cache_read_input_tokens||0;group.write+=usage.cache_creation_input_tokens||0;group.input+=usage.input_tokens||0;};
const finishTokens=group=>{const total=group.read+group.write+group.input;group.hitRate=total?group.read/total:null;};
function cacheCondition(m){
 if(m.previousGapSeconds==null)return '无前次对照';
 const ttl=m.cacheTtl?.startsWith('5m')?300:m.cacheTtl?.startsWith('1h')?3600:null;
 if(ttl!==null&&m.previousGapSeconds>ttl)return '超过请求的缓存时长';
 if(m.stableChanged)return '系统或工具变化';
 if(m.configurationChanged)return '思考或工具选择参数变化';
 if(m.historyHeadChanged)return '历史起点变化';
 if(m.historyPrefixChanged===true)return '历史前缀变化';
 if(m.historyPrefixChanged===false&&m.stableChanged===false)return '此前缓存前缀相同';
 return '旧记录未校验完整前缀';
}
export const monthlyLimit=30;
export const melbourneDay=(date=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Melbourne',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
// This is the date Roche verified these prices, not an inferred provider change date.
// Unversioned usage retains the old estimate; only newly dispatched calls get this version.
const currentPricingVersion='2026-12-03';
// Keep published version entries when adding a later one: saved calls must not change price.
const sol56RatesByVersion={'2026-12-03':{input:5,output:30,read:.5}};
const googleRatesByVersion={'2026-12-03':{
 'gemini-4-argon':{input:2.8,output:14,read:.14},
 'gemini-4-neon':{input:2.1,output:10.5,read:.105},
}};
export function rates(model,connection='api',pricingVersion){
 const id=model.replace(/-\d{8}$/,'');
 if(connection==='google'){
  // Prices belong to APIPod's Google route; never price a Lite or redirected model as Argon.
  const canonical=id.replace(/^google\//,'');
  const rate=googleRatesByVersion[pricingVersion||'2026-12-03']?.[canonical];
  return rate?{...rate}:null;
 }
 if(connection==='openai'){if(/^gpt-4o(?:-2024-(?:08-06|11-20))?$/.test(id))return{input:2.5,output:10,read:1.25};if(id==='gpt-6.2-sol')return{input:2,output:10,read:.1};if(id==='gpt-5.6-sol')return Object.hasOwn(sol56RatesByVersion,pricingVersion)?{...sol56RatesByVersion[pricingVersion]}:{input:4,output:20,read:.4};if(id==='gpt-6-astra')return{input:10,output:50,read:1};return null;}
 if(connection==='apipod'){
  if(id==='claude-max/claude-opus-5-5')return{input:1.2,output:6,read:.06};
  if(/^claude-max\/claude-opus-4-[68]$/.test(id))return{input:1.5,output:7.5,read:.15};
  if(id==='claude-lite/claude-opus-4-8')return{input:.5,output:2.5,read:.05};
  if(id==='claude-lite/claude-fable-5')return{input:1,output:5,read:.1};
  if(id==='claude-max/claude-fable-5')return{input:3,output:15,read:.3};
  return null;
 }
 if(id==='claude-opus-5-5')return{input:4,output:20,read:.2};
 if(/^claude-(fable|mythos)-5-1$/.test(id))return{input:10,output:50,read:.25};
 if(/^claude-(fable|mythos)-5$/.test(id))return{input:10,output:50,read:1};
 if(/^claude-opus-(4-[5678]|5)$/.test(id))return{input:5,output:25,read:.5};
 if(/^claude-sonnet-4(-[56])?$/.test(id))return{input:3,output:15,read:.3};
 if(id==='claude-sonnet-5')return{input:2,output:10,read:.2};
 if(id==='claude-haiku-4-5')return{input:1,output:5,read:.1};
 if(/^claude-(opus-4(-1)?|3-opus)$/.test(id))return{input:15,output:75,read:1.5};
 if(id==='claude-3-5-haiku')return{input:.8,output:4,read:.08};
 return null;
}
export function price(usage,model,connection='api',pricingVersion){
 const c=costBreakdown(usage,model,connection,pricingVersion);return c.unknown?null:c.total;
}
// Intermediate stream counters are only a lower bound until the call completes.
// Pending calls retain this guard even after their first usage snapshot arrives.
function hasUnsettledGoogleUsage(call){
 return call.metadata?.connection==='google'&&call.status!=='not_billed'&&(call.status!=='complete'||price(call.usage,call.model,'google',call.metadata?.pricingVersion)===null);
}
export function costBreakdown(usage,model,connection='api',pricingVersion){
 let r=rates(model,connection,pricingVersion);const u=usage||{};if(connection==='openai'&&/^gpt-(5\.6-sol|6-astra|6\.2-sol)$/.test(model)&&r&&u.openai_total_input_tokens>272000)r={input:r.input*2,read:r.read*2,output:r.output*1.5};const t=u.server_tool_use||{},write=u.cache_creation_input_tokens||0,hour=u.cache_creation?.ephemeral_1h_input_tokens||0;
 const longWrite=connection==='openai'?(u.openai_cache_write_tokens_details?.ttl_12h_tokens||0):hour;
 const writeMultiplier=connection==='openai'?2.5:2;
 const unknown=!r||!usage||Object.entries(t).some(([k,v])=>!['web_search_requests','web_fetch_requests'].includes(k)&&Number(v)>0);
 const c={input:r?(u.input_tokens||0)*r.input/1e6:null,output:r?(u.output_tokens||0)*r.output/1e6:null,cacheRead:r?(u.cache_read_input_tokens||0)*r.read/1e6:null,cacheWrite:r?((write-longWrite)*r.input*1.25+longWrite*r.input*writeMultiplier)/1e6:null,search:(t.web_search_requests||0)*.01,searches:t.web_search_requests||0,fetches:t.web_fetch_requests||0,unknown};
 return {...c,total:[c.input,c.output,c.cacheRead,c.cacheWrite,c.search].reduce((a,v)=>a+(v||0),0)};
}
export function monologueUsage(all,month){
 const groups=new Map();
 for(const r of all){if(!['chat','chat:tool'].includes(r.purpose)||typeof r.metadata?.characterMonologue!=='boolean'||r.status==='not_billed'||melbourneDay(new Date(r.created_at)).slice(0,7)!==month)continue;
  const enabled=r.metadata.characterMonologue,connection=r.metadata.connection||'api',key=JSON.stringify([connection,r.model,enabled]);
  const g=groups.get(key)||{enabled,connection,model:r.model,turns:new Set(),calls:0,outputTokens:0,inputTokens:0,monologueChars:0,bodyChars:0,paidCost:0,unknown:0};
  g.turns.add(r.metadata.turnId||r.id);g.calls++;g.monologueChars+=r.metadata.monologueChars||0;g.bodyChars+=r.metadata.bodyChars||0;
  g.outputTokens+=r.usage?.output_tokens||0;g.inputTokens+=(r.usage?.input_tokens||0)+(r.usage?.cache_read_input_tokens||0)+(r.usage?.cache_creation_input_tokens||0);
  const paid=connection!=='subscription',cost=paid?price(r.usage,r.model,connection,r.metadata?.pricingVersion):null;if(paid)g.paidCost+=cost||0;
  if(!r.usage||r.status!=='complete'||(paid&&cost===null))g.unknown++;groups.set(key,g);
 }
 return {groups:[...groups.values()].map(g=>({...g,turns:g.turns.size,paidCost:g.connection==='subscription'?null:g.paidCost})),scope:'whole_chat_requests'};
}
// Unexpected misses (memory stage four, S4-3): a chat request inside the cache time it asked
// for, with every recorded part of the prefix unchanged since the request before (system,
// tools, settings, history start and history prefix), whose prefix was written again instead
// of read. It says the upstream did not read the cache; it does not say why. The extra cost
// counts only what a normal turn would not have written, at the write price instead of the
// read price, against normal requests of the same model and cache time; without such a
// baseline the extra stays unknown (ASTRA CX-034).
const requestedTtl=m=>m?.cacheTtl?.startsWith('1h')?3600:m?.cacheTtl?.startsWith('5m')?300:null;
const samePrefix=m=>m?.previousGapSeconds!=null&&requestedTtl(m)!==null&&m.previousGapSeconds<=requestedTtl(m)&&m.stableChanged===false&&m.configurationChanged===false&&m.historyHeadChanged===false&&m.historyPrefixChanged===false;
export function unexpectedMisses(calls,connection){
 const chat=calls.filter(c=>c.purpose==='chat'&&c.usage&&c.status!=='not_billed'&&samePrefix(c.metadata)).sort((a,b)=>a.created_at.localeCompare(b.created_at));
 const missed=u=>(u.cache_creation_input_tokens||0)>(u.cache_read_input_tokens||0),stratum=c=>c.model+' / '+c.metadata.cacheTtl;
 const normal=new Map();for(const c of chat)if(!missed(c.usage)){const k=stratum(c);if(!normal.has(k))normal.set(k,[]);normal.get(k).push(c.usage.cache_creation_input_tokens||0);}
 const typical=new Map([...normal].map(([k,v])=>{v.sort((a,b)=>a-b);return [k,v[Math.floor(v.length/2)]];}));
 const out={checked:chat.length,typicalWrite:Object.fromEntries(typical),calls:0,withinFive:0,longer:0,unknownCost:0,extraTokens:0,extraCost:0,recent:[]};
 for(const c of chat){
  const u=c.usage;if(!missed(u))continue;
  const r=rates(c.model,connection,c.metadata?.pricingVersion),write=u.cache_creation_input_tokens||0,base=typical.get(stratum(c)),detail=costBreakdown(u,c.model,connection,c.metadata?.pricingVersion),gap=c.metadata.previousGapSeconds;
  const known=base!==undefined&&r&&write&&detail.cacheWrite!=null,extra=known?Math.max(0,write-base):null,cost=known?extra*(detail.cacheWrite/write-r.read/1e6):null;
  out.calls++;if(gap<=300)out.withinFive++;else out.longer++;
  if(known){out.extraTokens+=extra;out.extraCost+=cost;}else out.unknownCost++;
  out.recent.push({at:c.created_at,model:c.model,gapSeconds:gap,read:u.cache_read_input_tokens||0,write,extraTokens:extra,extraCost:cost});
 }
 out.recent=out.recent.slice(-5).reverse();return out;
}
export function budgetReport(store,now=new Date()){
 const day=melbourneDay(now),month=day.slice(0,7),all=store.usage();let spent=0,held=0,today=0,saved=0,unknown=0;const categories={chat:0,tools:0,proactive:0,memory:0,writing:0},components={input:0,output:0,cacheRead:0,cacheWrite:0,search:0,searches:0,fetches:0},cache={...emptyCache(),byConnection:{openai:emptyCache(),apipod:emptyCache(),api:emptyCache(),google:emptyCache()}};
 const settings=taskSettings(store.preferences?.()),limit=settings.monthlyBudget;
 const apiStart=Date.parse(settings.apiSpendStartsAt||''),apiSince=Number.isFinite(apiStart)?new Date(apiStart).toISOString():null;
 // A display baseline preserves the complete ledger and budget enforcement.
 const spending={openai:{spent:0,today:0,calls:0,unknown:0,since:null},api:{spent:0,today:0,calls:0,unknown:0,since:apiSince},apipod:{spent:0,today:0,calls:0,unknown:0,since:null},google:{spent:0,today:0,calls:0,unknown:0,since:null}};
 const byConnection={api:0,apipod:0};
 for(const call of all){if(['subscription','chatgpt-web'].includes(call.metadata?.connection)||call.status==='not_billed'||melbourneDay(new Date(call.created_at)).slice(0,7)!==month)continue;const connection=call.metadata?.connection||'api',cost=price(call.usage,call.model,connection,call.metadata?.pricingVersion),reserve=call.reserved_usd||0;
  if(cost===null||call.status!=='complete'||reserve>0){unknown++;held+=Math.max(reserve-(cost||0),0);}
  const detail=costBreakdown(call.usage,call.model,connection,call.metadata?.pricingVersion);for(const key of Object.keys(components))components[key]+=detail[key]||0;spent+=detail.total;byConnection[connection]=(byConnection[connection]||0)+detail.total;if(melbourneDay(new Date(call.created_at))===day)today+=detail.total;
  const providerSpend=spending[connection];
  if(providerSpend&&(connection!=='api'||apiSince===null||Date.parse(call.created_at)>=apiStart)){
   providerSpend.spent+=detail.total;providerSpend.calls++;if(melbourneDay(new Date(call.created_at))===day)providerSpend.today+=detail.total;
   if(cost===null||call.status!=='complete'||reserve>0)providerSpend.unknown++;
  }
  const category=call.purpose.startsWith('memory:')?'memory':call.purpose.startsWith('writing')?'writing':(call.purpose.startsWith('proactive')||call.purpose.startsWith('review'))?'proactive':call.purpose.endsWith(':tool')?'tools':'chat';categories[category]+=detail.total;
  const r=rates(call.model,connection,call.metadata?.pricingVersion);if(r&&call.usage){const u=call.usage,read=u.cache_read_input_tokens||0,write=u.cache_creation_input_tokens||0;
  saved+=connection==='openai'
   ?costBreakdown({input_tokens:read+write,openai_total_input_tokens:u.openai_total_input_tokens},call.model,connection,call.metadata?.pricingVersion).input-detail.cacheRead-detail.cacheWrite
   :read*(r.input-r.read)/1e6-write*r.input*.25/1e6-(u.cache_creation?.ephemeral_1h_input_tokens||0)*r.input*.75/1e6;
  if(cacheStrategies.includes(call.metadata?.cacheStrategy)&&!call.purpose.startsWith('cache:')){
   for(const report of [cache,cache.byConnection[connection]].filter(Boolean)){
    const key=call.metadata.cacheStrategy,group=report.byStrategy[key]??={...tokenGroup(),firstAt:call.created_at,lastAt:call.created_at};addTokens(group,u);group.firstAt=group.firstAt<call.created_at?group.firstAt:call.created_at;group.lastAt=group.lastAt>call.created_at?group.lastAt:call.created_at;
    if(key===cacheStrategy){report.hitCost+=detail.cacheRead||0;report.missCost+=(detail.input||0)+(detail.cacheWrite||0);}
   }
  }}
 }
 const cohorts={};
 for(const call of all){
  if(!call.metadata?.cacheStrategy||!call.usage||call.purpose.startsWith('cache:')||call.status==='not_billed'||melbourneDay(new Date(call.created_at)).slice(0,7)!==month)continue;
  const m=call.metadata,u=call.usage,key=[m.connection||'api',call.model,m.cacheStrategy,m.cacheTtl||'unknown'].join(' / ');
  const g=cohorts[key]??={connection:m.connection||'api',model:call.model,strategy:m.cacheStrategy,ttl:m.cacheTtl||'unknown',...tokenGroup(),reportedWrites:{hour:0,five:0,unknown:0},shorterWriteCalls:0,conditions:{}};
  addTokens(g,u);const writes=cacheWriteDurations(u);for(const key of Object.keys(writes))g.reportedWrites[key]+=writes[key];
  if(m.cacheTtl==='1h-system+1h-history'&&writes.five>0)g.shorterWriteCalls++;
  const condition=cacheCondition(m);g.conditions[condition]=(g.conditions[condition]||0)+1;
  if(m.cacheStrategy===cacheStrategy&&!['subscription','chatgpt-web'].includes(m.connection)&&rates(call.model,m.connection||'api',m.pricingVersion)){
   for(const report of [cache,cache.byConnection[m.connection||'api']].filter(Boolean)){
    addTokens(report.scopes[call.purpose==='chat'?'chat':call.purpose==='chat:tool'?'tool':'background'],u);
    if(call.purpose==='chat'&&m.previousGapSeconds!=null&&m.previousGapSeconds<=300&&m.stableChanged===false&&m.configurationChanged===false&&m.historyPrefixChanged===false)addTokens(report.scopes.continuousChat,u);
   }
  }
 }
 for(const g of Object.values(cohorts))finishTokens(g);cache.cohorts=Object.values(cohorts);
 for(const [connection,report] of Object.entries(cache.byConnection))report.unexpected=unexpectedMisses(all.filter(c=>(c.metadata?.connection||'api')===connection&&c.metadata?.cacheStrategy===cacheStrategy&&melbourneDay(new Date(c.created_at)).slice(0,7)===month),connection);
 for(const report of [cache,...Object.values(cache.byConnection)]){
  for(const group of [...Object.values(report.byStrategy),...Object.values(report.scopes)])finishTokens(group);
  // New strategy starts with no samples, independently for each connection.
  const current=report.byStrategy[cacheStrategy]||{...tokenGroup(),hitRate:null};
  report.hitTokens=current.read;report.missTokens=current.write+current.input;report.reportedCalls=current.calls;report.hitRate=current.hitRate;report.missRate=current.hitRate===null?null:1-current.hitRate;report.strategy=cacheStrategy;
 }
 const requests=new Map();for(const call of all){if(call.status==='not_billed'||melbourneDay(new Date(call.created_at)).slice(0,7)!==month)continue;const id=call.metadata?.turnId||call.id,paid=!['subscription','chatgpt-web'].includes(call.metadata?.connection),cost=paid?price(call.usage,call.model,call.metadata?.connection,call.metadata?.pricingVersion):null,r=requests.get(id)||{id,at:call.created_at,purpose:call.purpose,connection:call.metadata?.connection||'api',calls:0,cost:0,incomplete:false};r.calls++;if(paid)r.cost+=cost||0;r.incomplete ||= call.status!=='complete'||(paid&&cost===null);requests.set(id,r);}
 const billingUncertain=all.some(c=>melbourneDay(new Date(c.created_at)).slice(0,7)===month&&hasUnsettledGoogleUsage(c));
 return{billingUncertain,month,limit,spent,held,today,saved,unknown,categories,components,cache,byConnection,spending,monologue:monologueUsage(all,month),requests:[...requests.values()].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,30),enforced:settings.enforceBudget,remaining:limit&&!billingUncertain?Math.max(0,limit-spent):null,warning:limit>0&&spent+held>=limit*.8,blocked:settings.enforceBudget&&(billingUncertain||(limit>0&&spent>=limit)),overBudget:limit>0&&spent>=limit,ratesUpdated:currentPricingVersion,timezone:'Australia/Melbourne'};
}
// This is a stop-before-next-call guard, not a guaranteed upstream billing ceiling.
export function budgetedProvider(store,provider){return async options=>{
 const p=taskSettings(store.preferences?.()),background=/^(memory:|writing|proactive|review)/.test(options.purpose||''),paid=!['subscription','chatgpt-web'].includes(options.connection);
 if(p.enforceBudget||(background&&p.backgroundDailyCalls>0)){
  const today=melbourneDay(),month=today.slice(0,7);let monthly=0,daily=0,backgroundCost=0,calls=0,googleBillingUnknown=false;
  for(const row of store.usage()){
   if(row.id===options.usageId||row.status==='not_billed')continue;
   const day=melbourneDay(new Date(row.created_at)),bg=/^(memory:|writing|proactive|review)/.test(row.purpose);
   if(day===today&&bg)calls++;
   if(['subscription','chatgpt-web'].includes(row.metadata?.connection))continue;
   const estimated=price(row.usage,row.model,row.metadata?.connection,row.metadata?.pricingVersion),cost=estimated||0;
   if(day.slice(0,7)===month&&hasUnsettledGoogleUsage(row))googleBillingUnknown=true;
   if(day.slice(0,7)===month)monthly+=cost;if(day===today){daily+=cost;if(bg)backgroundCost+=cost;}
  }
  let reason='';
  if(background&&p.backgroundDailyCalls&&calls>=p.backgroundDailyCalls)reason='后台任务今日调用次数已达到设置的上限';
  if(p.enforceBudget&&paid){if(p.monthlyBudget&&monthly>=p.monthlyBudget)reason='本月 API 估算费用已达到预算';else if(p.dailyBudget&&daily>=p.dailyBudget)reason='今日 API 估算费用已达到预算';else if(background&&p.backgroundDailyBudget&&backgroundCost>=p.backgroundDailyBudget)reason='后台任务今日 API 估算费用已达到预算';}
  if(p.enforceBudget&&paid&&googleBillingUnknown)reason='Google · APIPod 存在费用尚待核实的记录，暂不能确认预算余量';
  if(reason){const e=new ChatError(reason+'。可在设置中调整；本次未调用模型。');e.notBilled=true;throw e;}
 }
 if(paid&&options.usageId)store.annotateUsage?.(options.usageId,{pricingVersion:currentPricingVersion});
 return provider(options);
};}
