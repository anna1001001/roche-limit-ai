import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';

const args=process.argv.slice(2),options={};
for(let i=0;i<args.length;i+=2){
 if(!['--since','--file'].includes(args[i])||!args[i+1])throw Error('Use --since <ISO date> and/or --file <local JSONL path>');
 options[args[i].slice(2)]=args[i+1];
}
const since=options.since?Date.parse(options.since):0;if(!Number.isFinite(since))throw Error('Invalid --since date');
const groups=new Map(),recent=[];let malformed=0,matched=0;
const lines=createInterface({input:createReadStream(options.file||new URL('../data/subscription-usage.jsonl',import.meta.url)),crlfDelay:Infinity});
for await(const line of lines){
 if(!line.trim())continue;
 let r;try{r=JSON.parse(line);}catch{malformed++;continue;}
 if(!r||!Number.isFinite(Date.parse(r.at))||Date.parse(r.at)<since)continue;
 const accountId=['A','B'].includes(r.accountId)?r.accountId:'A';
 matched++;const key=JSON.stringify([accountId,r.entrypoint||'unrecorded',r.purpose||'unrecorded',r.requested||'unrecorded',r.effort||'unrecorded']);
 if(!groups.has(key))groups.set(key,{accountId,entrypoint:r.entrypoint||'unrecorded',purpose:r.purpose||'unrecorded',model:r.requested||'unrecorded',effort:r.effort||'unrecorded',calls:0,successful:0,quotaObservedCalls:0,apiEquivalentUSD:0,inputTokens:0,outputTokens:0,cacheReadInputTokens:0,cacheCreationInputTokens:0});
 const g=groups.get(key);g.calls++;g.successful+=r.success===true?1:0;g.quotaObservedCalls+=Object.keys(r.quota?.windows||{}).length?1:0;
 if(Number.isFinite(r.estimatedUSD))g.apiEquivalentUSD+=r.estimatedUSD;
 for(const m of Object.values(r.modelUsage||{}))for(const k of ['inputTokens','outputTokens','cacheReadInputTokens','cacheCreationInputTokens'])if(Number.isFinite(m[k]))g[k]+=m[k];
 recent.push({at:r.at,accountId,entrypoint:r.entrypoint??null,purpose:r.purpose??null,model:r.requested,success:r.success,quotaAvailability:r.quota?.availability||'not_recorded',windows:r.quota?.windows||{},accountWindowChanges:r.quota?.changes||{},concurrentRocheCalls:r.quota?.concurrentRocheCalls??null});
 if(recent.length>50)recent.shift();
}
console.log(JSON.stringify({since:since?new Date(since).toISOString():null,matched,malformed,
 notes:['额度变化属于全账号、从上次观察到本次反馈之间的变化，不是单次Roche扣费；首次反馈已经可能包含本次请求。','API等价估算不是订阅账单；旧记录未保存入口和额度，不能据此计算节省百分比。','没有反馈、跨重置窗口、计量回落时不虚构零消耗；不调用模型或额度接口。'],
 groups:[...groups.values()].map(g=>({...g,apiEquivalentUSD:Number(g.apiEquivalentUSD.toFixed(6))})),recent},null,2));
