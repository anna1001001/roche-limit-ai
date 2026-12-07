import {readFileSync,writeFileSync,statSync} from 'node:fs';

export const subscriptionEntrypoint='roche';
export function subscriptionEnvironment(base){return {...base,CLAUDE_CODE_ENTRYPOINT:subscriptionEntrypoint};}
const windowIds=new Set(['five_hour','seven_day','seven_day_opus','seven_day_sonnet','seven_day_fable','seven_day_oauth_apps','seven_day_overage_included']);
const statuses=new Set(['allowed','allowed_warning','rejected']);
function date(value){
 if(typeof value==='number'&&Number.isFinite(value)&&value>0)value=value<1e12?value*1000:value;
 else if(typeof value!=='string'||!value.trim())return null;
 const ms=typeof value==='number'?value:Date.parse(value);
 return Number.isFinite(ms)&&ms>0&&ms<8640000000000000?new Date(ms).toISOString():null;
}
const fraction=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1;

// CLI stream utilization is a fraction, unlike the OAuth usage endpoint's percent.
// Whitelist only meter fields: never persist arbitrary payloads, prompts or credentials.
export function subscriptionRateLimit(event,at){
 if(event?.type!=='rate_limit_event')return null;
 const info=event.rate_limit_info;if(!info||typeof info!=='object')return null;
 const windows={};
 for(const id of windowIds){
  const w=info.unifiedWindows?.[id];
  if(w&&fraction(w.utilization))windows[id]={usedPercent:w.utilization*100,resetsAt:date(w.resetsAt??w.resets_at)};
 }
 if(windowIds.has(info.rateLimitType)&&fraction(info.utilization)&&!windows[info.rateLimitType]){
  windows[info.rateLimitType]={usedPercent:info.utilization*100,resetsAt:date(info.resetsAt)};
 }
 const status=statuses.has(info.status)?info.status:null;
 const isUsingOverage=typeof info.isUsingOverage==='boolean'?info.isUsingOverage:null;
 if(!Object.keys(windows).length&&!status&&isUsingOverage===null)return null;
 return {at:date(at),status,isUsingOverage,rateLimitType:windowIds.has(info.rateLimitType)||info.rateLimitType==='overage'?info.rateLimitType:null,resetsAt:date(info.resetsAt),windows};
}

function savedWindow(w){
 if(!w||typeof w.usedPercent!=='number'||!Number.isFinite(w.usedPercent)||w.usedPercent<0||w.usedPercent>100||!date(w.observedAt))return null;
 return {usedPercent:w.usedPercent,resetsAt:date(w.resetsAt),observedAt:date(w.observedAt)};
}
export function quotaWindowChanges(previous,current){
 return Object.fromEntries(Object.entries(current).map(([id,w])=>{
  const p=previous[id];let reason=null;
  if(!p)reason='no_previous_observation';
  else if(!p.resetsAt||!w.resetsAt)reason='reset_time_missing';
  else if(p.resetsAt!==w.resetsAt)reason='window_reset';
  else if(Date.parse(w.observedAt)<Date.parse(p.observedAt))reason='out_of_order';
  else if(w.usedPercent<p.usedPercent)reason='meter_decreased';
  return [id,{percentagePoints:reason?null:Number((w.usedPercent-p.usedPercent).toFixed(6)),reason,
   from:p?.observedAt??null,to:w.observedAt}];
 }));
}

// Passive observation only: no credential reads, network requests or model probes.
// The previous observation may precede this call; changes are NOT per-call billing.
export function createSubscriptionMeter({statePath=null,now=Date.now}={}){
 let latest={},persistenceError=null;const active=new Set();
 if(statePath)try{
  if(statSync(statePath).size<=65536){
   const state=JSON.parse(readFileSync(statePath,'utf8'));
   if(state.version===1)for(const id of windowIds){const w=savedWindow(state.windows?.[id]);if(w)latest[id]=w;}
  }
 }catch{}
 return {begin(){
  const previousObserved=structuredClone(latest),startedAt=date(now()),activity={concurrent:active.size>0};
  for(const other of active)other.concurrent=true;active.add(activity);
  let firstObserved=null,lastObserved=null,observations=0,dropped=0,finished=null;
  const events=[],callWindows={};
  return {
   observe(event){
    if(finished)return;
    const sample=subscriptionRateLimit(event,now());if(!sample)return;
    observations++;firstObserved??=sample;lastObserved=sample;
    if(events.length===64){events.shift();dropped++;}events.push(sample);
    for(const [id,w] of Object.entries(sample.windows)){
     const value={...w,observedAt:sample.at};callWindows[id]=value;latest[id]=value;
    }
   },
   finish(){
    if(finished)return finished;
    active.delete(activity);const endedAt=date(now());
    if(statePath&&observations)try{
     writeFileSync(statePath,JSON.stringify({version:1,windows:latest})+'\n',{mode:0o600});persistenceError=null;
    }catch{persistenceError='state_write_failed';}
    finished={source:'cli_rate_limit_event',scope:'account',startedAt,endedAt,
     availability:observations?'observed':'not_reported',previousObserved,firstObserved,lastObserved,
     windows:callWindows,changes:quotaWindowChanges(previousObserved,callWindows),
     attribution:'account_since_previous_observation_not_task_billing',concurrentRocheCalls:activity.concurrent,
     observations,droppedEvents:dropped,events,persistenceError};
    return finished;
   }
  };
 }};
}
