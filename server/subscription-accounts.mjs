import {readFileSync,writeFileSync,mkdirSync,renameSync,unlinkSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
import {createSubscriptionHealth} from './subscription-health.mjs';
import {createSubscriptionQuota} from './subscription-quota.mjs';
import {createSubscriptionMeter} from './subscription-meter.mjs';
import {ensureClaudeOauth} from './claude-oauth.mjs';

export function accountEnvironment(base,profile){
 if(typeof profile?.configDir!=='string'||!profile.configDir.trim())throw new ChatError('订阅账号缺少独立登录目录，已停止连接。');
 return {...base,CLAUDE_CONFIG_DIR:profile.configDir};
}
export function createSubscriptionAccounts({dataDirectory=fileURLToPath(new URL('../data/',import.meta.url)),now=Date.now,quotaRequest=fetch}={}){
 const statePath=join(dataDirectory,'subscription-accounts.json'),profiles=new Map(),meters=new Map(),identities=new Map();
 let selection={active:'A',revision:0},selectionError=false,inFlight=0,switching=false;
 try{const saved=JSON.parse(readFileSync(statePath,'utf8'));if(!['A','B'].includes(saved.active)||!Number.isSafeInteger(saved.revision))throw Error('invalid');selection={active:saved.active,revision:saved.revision};}catch(e){if(e.code!=='ENOENT')selectionError=true;}
 function makeQuota(profile){return createSubscriptionQuota({now,request:quotaRequest,credentials:async()=>{
  await ensureClaudeOauth({credentialsPath:profile.credentialsPath,now,signal:AbortSignal.timeout(12000)});
  return JSON.parse(await readFile(profile.credentialsPath,'utf8')).claudeAiOauth?.accessToken;
 }});}
 for(const id of ['A','B']){
  const configDir=join(dataDirectory,'subscription-profiles',id),credentialsPath=join(configDir,'.credentials.json');
  const profile={id,label:'订阅 '+id,configDir,credentialsPath};
  profile.health=createSubscriptionHealth({credentialsPath,statePath:join(dataDirectory,id==='A'?'subscription-alert.json':`subscription-alert-${id}.json`),now});profile.quota=makeQuota(profile);profiles.set(id,profile);
 }
 function profile(id){const value=profiles.get(id);if(!value)throw new ChatError('请选择订阅 A 或订阅 B。');return value;}
 function current(){if(selectionError)throw new ChatError('订阅选择记录无法读取，请在模型页重新选择账号。');return profile(selection.active);}
 function recordIdentity(id,key){
  if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))return;
  if(identities.get(id)!==key){identities.set(id,key);profile(id).quota=makeQuota(profile(id));}
 }
 const service={profile,current,recordIdentity,
  get inFlight(){return inFlight;},get switching(){return switching;},
  acquire(id){if(switching)throw Object.assign(new ChatError('正在切换订阅，请稍后再试。'),{notBilled:true});const p=profile(id||current().id);inFlight++;let released=false;return {profile:p,release(){if(!released){released=true;inFlight--;}}};},
  meter(id,key){
   const safeKey=typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)?key:'unidentified',name=id+'-'+safeKey;profile(id);
   if(!meters.has(name))meters.set(name,createSubscriptionMeter({statePath:safeKey==='unidentified'?null:join(dataDirectory,`subscription-quota-observed-${name}.json`),now}));return meters.get(name);
  },
  async overview(){return {active:selectionError?null:selection.active,revision:selection.revision,switching,busy:inFlight>0,accounts:await Promise.all([...profiles.values()].map(async p=>({id:p.id,label:p.label,health:await p.health.status({connection:'subscription',force:true})})))};},
  async quota(id){
   const p=profile(id),health=await p.health.status({connection:'subscription',force:true});
   const quota=health.requiresLogin?{windows:[],updatedAt:null,stale:false,error:p.label+'需要登录。'}:await p.quota();
   return {id:p.id,label:p.label,...quota};
  },
  async quotas(){const view=await service.overview();return {...view,accounts:await Promise.all(view.accounts.map(async p=>({...p,...await service.quota(p.id)})))};},
  async select(id,revision,{busy=()=>false,verify}={}){
   const p=profile(id);if(revision!==selection.revision)throw new ChatError('账号选择已变化，请刷新模型页账号状态后重试。');
   if(switching||inFlight||busy())throw new ChatError('请等当前回复、写作或整理完成后再切换订阅。');
   switching=true;
   try{
    const health=await p.health.status({connection:'subscription',force:true});if(health.requiresLogin||health.state==='unknown')throw new ChatError(p.label+'尚未完成登录，请先在电脑上授权。');
    if(typeof verify!=='function')throw new ChatError('暂时无法验证订阅账号，未切换。');
    const verified=await verify(p);if(!/^[a-f0-9]{64}$/.test(verified.accountKey||''))throw new ChatError('无法确认该订阅的账号身份，未切换。');recordIdentity(id,verified.accountKey);
    const other=profile(id==='A'?'B':'A'),otherHealth=await other.health.status({connection:'subscription',force:true});
    if(!otherHealth.requiresLogin&&otherHealth.state!=='unknown'){
     let otherVerified;try{otherVerified=await verify(other);}catch{}
     if(otherVerified){recordIdentity(other.id,otherVerified.accountKey);if(verified.accountKey&&verified.accountKey===otherVerified.accountKey)throw new ChatError('订阅 A 和订阅 B 登录的是同一个账号，请重新登录另一账号。');}
    }
    if(inFlight||busy())throw new ChatError('有任务正在运行，请完成后再切换订阅。');
    const next={active:id,revision:selection.revision+1};mkdirSync(dataDirectory,{recursive:true});const temp=statePath+'.'+randomUUID()+'.tmp';
    try{writeFileSync(temp,JSON.stringify(next)+'\n',{mode:0o600});renameSync(temp,statePath);}finally{try{unlinkSync(temp);}catch{}}
    selection=next;selectionError=false;
   }finally{switching=false;}
   return service.overview();
  },
  health:{
   async checkpoint(id){const p=profile(id||current().id);return {id:p.id,version:await p.health.checkpoint()};},
   async recordFailure(error,{version,purpose}={}){if(version?.id)return profile(version.id).health.recordFailure(error,{version:version.version,purpose});},
   async recordSuccess({version,startedAt}={}){if(version?.id)return profile(version.id).health.recordSuccess({version:version.version,startedAt});},
   async status(options){const p=current();return {...await p.health.status(options),accountId:p.id,accountLabel:p.label};}
  }
 };
 return service;
}
export const defaultSubscriptionAccounts=createSubscriptionAccounts();
