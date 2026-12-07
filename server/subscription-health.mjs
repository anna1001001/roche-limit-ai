import {readFile,mkdir,writeFile,rename,unlink} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {ChatError} from './anthropic.mjs';

export const subscriptionAuthCode='ROCHE_SUBSCRIPTION_AUTH_REQUIRED';
export function subscriptionAuthError(message,{notBilled=false}={}){const error=new ChatError(message);error.code=subscriptionAuthCode;if(notBilled)error.notBilled=true;return error;}
const timestamp=value=>(typeof value==='number'||typeof value==='string'&&value.trim())&&Number.isFinite(Number(value))&&Number(value)>0?Number(value):null;
function credentialState(document,now){
 const o=document?.claudeAiOauth;
 if(!o||typeof o.accessToken!=='string'||!o.accessToken||typeof o.refreshToken!=='string'||!o.refreshToken)return {state:'login_required',version:'missing-oauth'};
 // This hash stays server-side. Never return credentials or a credential hash to the browser.
 const version=createHash('sha256').update(JSON.stringify([o.accessToken,o.refreshToken,o.expiresAt])).digest('hex');
 const access=timestamp(o.expiresAt),refresh=timestamp(o.refreshTokenExpiresAt);
 if(access!==null&&access>now+300000)return {state:'ready',version};
 if(refresh!==null&&refresh<=now)return {state:'login_required',version};
 return {state:'refreshable',version};
}
const purposeGroup=purpose=>String(purpose||'').startsWith('memory:')?'memory':['chat','writing','phone','review','proactive'].includes(purpose)?purpose:'subscription';
export function createSubscriptionHealth({credentialsPath=join(homedir(),'.claude','.credentials.json'),statePath=null,now=Date.now,ttlMs=15000}={}){
 let sample=null,flight=null,loaded=false,loadFlight=null,failure=null,writeQueue=Promise.resolve();
 async function loadFailure(){
  if(loaded)return;if(loadFlight)return loadFlight;
  loadFlight=(async()=>{if(statePath)try{const data=JSON.parse(await readFile(statePath,'utf8'));if(data.format===1&&typeof data.version==='string'&&data.version.length<=80&&typeof data.firstAt==='string')failure={version:data.version,firstAt:data.firstAt,lastAt:data.lastAt,purposes:Array.isArray(data.purposes)?data.purposes.filter(x=>['chat','writing','phone','review','proactive','memory','subscription'].includes(x)):[]};}catch{}loaded=true;})();
  try{await loadFlight;}finally{loadFlight=null;}
 }
 function persist(value){
  if(!statePath)return Promise.resolve();
  writeQueue=writeQueue.catch(()=>{}).then(async()=>{
   if(!value){try{await unlink(statePath);}catch(e){if(e.code!=='ENOENT')throw e;}return;}
   await mkdir(dirname(statePath),{recursive:true});const temp=statePath+'.'+randomUUID()+'.tmp';
   try{await writeFile(temp,JSON.stringify({format:1,...value}),{mode:0o600});await rename(temp,statePath);}finally{try{await unlink(temp);}catch{}}
  });return writeQueue;
 }
 async function inspect(force=false){
  await loadFailure();if(!credentialsPath)return {state:'disabled',version:null,checkedAt:new Date(now()).toISOString()};
  if(flight)return flight;
  if(!force&&sample&&now()-sample.at<ttlMs)return sample;
  flight=(async()=>{
   let value;try{value=credentialState(JSON.parse(await readFile(credentialsPath,'utf8')),now());}
   catch(error){value={state:error.code==='ENOENT'?'login_required':'unknown',version:error.code==='ENOENT'?'missing-file':null};}
   sample={...value,at:now(),checkedAt:new Date(now()).toISOString()};return sample;
  })();try{return await flight;}finally{flight=null;}
 }
 return {
  async checkpoint(){return (await inspect(true)).version;},
  async recordFailure(error,{version,purpose}={}){
   if(error?.code!==subscriptionAuthCode)return false;
   await loadFailure();if(version===undefined)version=await this.checkpoint();if(!version)return false;
   const at=new Date(now()).toISOString(),old=failure?.version===version?failure:null;
   failure={version,firstAt:old?.firstAt||at,lastAt:at,purposes:[...new Set([...(old?.purposes||[]),purposeGroup(purpose)])]};
   try{await persist(failure);}catch{}return true;
  },
  async recordSuccess({version,startedAt=now()}={}){
   await loadFailure();if(!failure||failure.version!==version||Date.parse(failure.lastAt)>startedAt)return;
   failure=null;try{await persist(null);}catch{}
  },
  async status({connection,writingEnabled=true,force=false}={}){
   const current=await inspect(force);
   if(failure&&current.version&&failure.version!==current.version&&['ready','refreshable'].includes(current.state)){
    failure=null;try{await persist(null);}catch{}
   }
   const rejected=Boolean(failure&&current.state!=='disabled'&&(!current.version||failure.version===current.version||!['ready','refreshable'].includes(current.state))),state=rejected?'login_required':current.state;
   return {state,requiresLogin:state==='login_required',active:connection==='subscription',writingEnabled:Boolean(writingEnabled),checkedAt:current.checkedAt,...(rejected?{since:failure.firstAt,failedTasks:[...failure.purposes]}:{})};
  }
 };
}
