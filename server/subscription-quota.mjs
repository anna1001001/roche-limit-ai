import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {ensureClaudeOauth} from './claude-oauth.mjs';
const labels={five_hour:'当前时段 · 5 小时',seven_day:'本周 · 全模型',seven_day_opus:'本周 · Opus',seven_day_sonnet:'本周 · Sonnet'};
const quotaWindow=(id,label,used,reset)=>({id,label,used:Math.max(0,Math.min(100,used)),resetsAt:typeof reset==='string'&&Number.isFinite(Date.parse(reset))?new Date(reset).toISOString():null});
export function quotaWindows(data){
 const windows=Object.entries(labels).flatMap(([id,label])=>{
  const w=data?.[id];return w&&typeof w.utilization==='number'&&Number.isFinite(w.utilization)?[quotaWindow(id,label,w.utilization,w.resets_at)]:[];
 });
 // Verified OAuth shape: Fable is a model-scoped weekly limit, not a top-level window.
 // Its percentage is relative to its own allowance; never add it to all-model usage.
 const fable=(Array.isArray(data?.limits)?data.limits:[]).find(w=>{
  const model=w?.scope?.model;
  return w?.kind==='weekly_scoped'&&w.group==='weekly'&&!w.scope?.surface&&
   (model?.display_name==='Fable'||/^claude-fable(?:-|$)/.test(model?.id||''))&&
   typeof w.percent==='number'&&Number.isFinite(w.percent);
 });
 if(fable)windows.push(quotaWindow('seven_day_fable','本周 · Fable',fable.percent,fable.resets_at));
 return windows;
}
// Account metadata only. No inference calls; credentials and raw responses never leave this module.
export function createSubscriptionQuota({request=fetch,now=Date.now,credentials=async()=>{await ensureClaudeOauth({signal:AbortSignal.timeout(12000)});return JSON.parse(await readFile(join(homedir(),'.claude','.credentials.json'),'utf8')).claudeAiOauth?.accessToken;}}={}){
 let cached=null,next=0,pending=null,error=null;
 const snapshot=()=>({windows:cached?.windows||[],updatedAt:cached?.updatedAt||null,stale:Boolean(error&&cached),error,nextRefreshAt:new Date(next).toISOString()});
 return async()=>{
  if(pending)return pending;if(now()<next)return snapshot();
  pending=(async()=>{try{
   const token=await credentials();if(!token)throw Error('login');
   const res=await request('https://api.anthropic.com/api/oauth/usage',{headers:{authorization:'Bearer '+token,'anthropic-beta':'oauth-2025-04-20'},redirect:'error',signal:AbortSignal.timeout(15000)});
   if(!res.ok){await res.body?.cancel();throw Error(res.status===429?'rate':res.status===401||res.status===403?'login':'service');}
   const windows=quotaWindows(await res.json());if(!windows.length)throw Error('format');
   cached={windows,updatedAt:new Date(now()).toISOString()};error=null;
  }catch(e){error=e.message==='rate'?'官方用量接口暂时限流，稍后再试。':e.message==='login'?'订阅登录无法读取额度，请检查 Claude Code 登录状态。':'暂时无法读取官方订阅额度；不会影响聊天连接。';}
  next=now()+5*60000;return snapshot();})().finally(()=>{pending=null;});return pending;
 };
}
