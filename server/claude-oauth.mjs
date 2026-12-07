import {open,readFile,rename,stat,unlink,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname,join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
import {subscriptionAuthError} from './subscription-health.mjs';

const clientId='9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const tokenUrl='https://platform.claude.com/v1/oauth/token';
const defaultPath=join(homedir(),'.claude','.credentials.json');
const minimumValidityMs=5*60*1000;

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function load(path){
 try{return JSON.parse(await readFile(path,'utf8'));}
 catch(error){const message='无法读取 Claude 订阅登录凭证，请重新登录 Claude Code；没有切换到 API。';throw error.code==='ENOENT'||error instanceof SyntaxError?subscriptionAuthError(message,{notBilled:true}):new ChatError(message);}
}
function oauthOf(document){
 const oauth=document?.claudeAiOauth;
 if(!oauth||typeof oauth.accessToken!=='string'||typeof oauth.refreshToken!=='string')throw subscriptionAuthError('Claude 订阅登录信息不完整，请重新登录 Claude Code；没有切换到 API。',{notBilled:true});
 return oauth;
}
async function acquire(lockPath,credentialsPath,now){
 for(let attempt=0;attempt<80;attempt++){
  try{return await open(lockPath,'wx',0o600);}
  catch(error){
   if(error.code!=='EEXIST')throw error;
   try{if(now()-(await stat(lockPath)).mtimeMs>30000)await unlink(lockPath);}catch(e){if(e.code!=='ENOENT')throw e;}
   await wait(125);
   const oauth=oauthOf(await load(credentialsPath));
   if(Number(oauth.expiresAt)>now()+minimumValidityMs)return null;
  }
 }
 throw new ChatError('Claude 订阅凭证正在被其他进程更新，请稍后重试；没有切换到 API。');
}
async function refresh(request,refreshToken,signal){
 let lastStatus=0,lastError;
 for(let attempt=0;attempt<3;attempt++){
  try{
   const response=await request(tokenUrl,{method:'POST',redirect:'error',signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(10000)]),headers:{'content-type':'application/json'},body:JSON.stringify({grant_type:'refresh_token',refresh_token:refreshToken,client_id:clientId})});
   lastStatus=response.status;
   if(response.ok)return response.json();
   await response.body?.cancel();
   if(response.status<500&&response.status!==429)break;
  }catch(error){if(signal?.aborted)signal.throwIfAborted();lastError=error;}
  if(attempt<2)await wait(500*(attempt+1));
 }
 const error=lastStatus===400||lastStatus===401?subscriptionAuthError('Claude 订阅的刷新凭证已失效，需要重新登录 Claude Code；没有切换到 API。',{notBilled:true}):new ChatError('Claude 订阅凭证自动续期失败，请检查网络后重试；没有切换到 API。');
 error.cause=lastError;error.notBilled=true;throw error;
}

export async function ensureClaudeOauth({credentialsPath=defaultPath,request=fetch,now=Date.now,signal}={}){
 let document=await load(credentialsPath),oauth=oauthOf(document),time=now();
 if(Number(oauth.expiresAt)>time+minimumValidityMs)return{refreshed:false,expiresAt:Number(oauth.expiresAt)};
 if(Number.isFinite(Number(oauth.refreshTokenExpiresAt))&&Number(oauth.refreshTokenExpiresAt)<=time)throw subscriptionAuthError('Claude 订阅登录已到期，需要重新登录 Claude Code；没有切换到 API。',{notBilled:true});
 const lockPath=credentialsPath+'.roche-refresh.lock',lock=await acquire(lockPath,credentialsPath,now);
 if(!lock){oauth=oauthOf(await load(credentialsPath));return{refreshed:false,expiresAt:Number(oauth.expiresAt)};}
 try{
  document=await load(credentialsPath);oauth=oauthOf(document);time=now();
  if(Number(oauth.expiresAt)>time+minimumValidityMs)return{refreshed:false,expiresAt:Number(oauth.expiresAt)};
  const originalRefreshToken=oauth.refreshToken,result=await refresh(request,originalRefreshToken,signal);
  if(typeof result.access_token!=='string'||typeof result.refresh_token!=='string'||!Number.isFinite(Number(result.expires_in)))throw new ChatError('Claude 返回了无法识别的续期结果，需要重新登录 Claude Code；没有切换到 API。');
  const latest=await load(credentialsPath),latestOauth=oauthOf(latest);
  if(latestOauth.refreshToken!==originalRefreshToken){
   if(Number(latestOauth.expiresAt)>now()+minimumValidityMs)return{refreshed:false,expiresAt:Number(latestOauth.expiresAt),raced:true};
   throw new ChatError('Claude 登录凭证刚被其他进程改动，请重试；没有切换到 API。');
  }
  const refreshedAt=now(),nextOauth={...latestOauth,accessToken:result.access_token,refreshToken:result.refresh_token,expiresAt:refreshedAt+Number(result.expires_in)*1000};
  if(Number.isFinite(Number(result.refresh_token_expires_in)))nextOauth.refreshTokenExpiresAt=refreshedAt+Number(result.refresh_token_expires_in)*1000;
  if(Array.isArray(result.scope))nextOauth.scopes=result.scope;
  const next={...latest,claudeAiOauth:nextOauth},temporary=join(dirname(credentialsPath),`.credentials.roche-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
  try{await writeFile(temporary,JSON.stringify(next),{encoding:'utf8',mode:0o600});await rename(temporary,credentialsPath);}
  catch(error){try{await unlink(temporary);}catch{}throw error;}
  return{refreshed:true,expiresAt:nextOauth.expiresAt};
 }finally{await lock.close();try{await unlink(lockPath);}catch(error){if(error.code!=='ENOENT')throw error;}}
}
