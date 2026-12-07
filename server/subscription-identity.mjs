import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {ChatError} from './anthropic.mjs';
import {ensureClaudeOauth} from './claude-oauth.mjs';

const profileUrl='https://api.anthropic.com/api/oauth/profile';
const cache=new Map(),cacheMs=5*60*1000;
const hash=value=>createHash('sha256').update(value).digest('hex');
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const failure=()=>Object.assign(new ChatError('暂时无法向 Claude 核实订阅账号身份，请稍后重试。本次没有调用模型。'),{notBilled:true});
async function tokenAt(path){
 try{const token=JSON.parse(await readFile(path,'utf8')).claudeAiOauth?.accessToken;if(typeof token==='string'&&token)return token;}catch{}
 throw failure();
}

// CLI auth status can carry stale oauthAccount labels after a login changes.
// Verify the owner of the exact credential used for this profile instead.
// Cache only digests in memory, invalidating immediately on credential rotation.
export async function verifySubscriptionIdentity(profile,{signal}={}){
 signal?.throwIfAborted();
 await ensureClaudeOauth({credentialsPath:profile.credentialsPath,signal});
 signal?.throwIfAborted();
 const token=await tokenAt(profile.credentialsPath),credentialKey=hash(token),saved=cache.get(profile.credentialsPath);
 if(saved?.credentialKey===credentialKey&&Date.now()-saved.at<cacheMs)return {accountKey:saved.accountKey};
 cache.delete(profile.credentialsPath);
 let data;
 try{
  const response=await fetch(profileUrl,{method:'GET',redirect:'error',signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(10000)]),headers:{authorization:`Bearer ${token}`,'anthropic-beta':'oauth-2025-04-20',accept:'application/json'}});
  if(!response.ok){await response.body?.cancel();throw failure();}
  data=await response.json();
 }catch{signal?.throwIfAborted();throw failure();}
 signal?.throwIfAborted();
 if(!uuid(data?.account?.uuid)||!uuid(data?.organization?.uuid))throw failure();
 if(await tokenAt(profile.credentialsPath)!==token)throw Object.assign(new ChatError('Claude 登录状态在核验时发生变化，请重试。本次没有调用模型。'),{notBilled:true});
 const accountKey=hash(JSON.stringify(['claude-oauth-profile-v1',data.account.uuid.toLowerCase(),data.organization.uuid.toLowerCase()]));
 cache.set(profile.credentialsPath,{credentialKey,accountKey,at:Date.now()});
 return {accountKey};
}
