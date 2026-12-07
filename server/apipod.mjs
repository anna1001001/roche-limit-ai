import {readFileSync,writeFileSync,renameSync,existsSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import {randomBytes} from 'node:crypto';
import {ChatError} from './anthropic.mjs';

export const apipodModels=[
  {id:'claude-max/claude-opus-4-6',name:'Opus 4.6 · Claude Max · $1.50 / $7.50'},
  {id:'claude-max/claude-opus-5-5',name:'Opus 5.5 · Claude Max · $1.20 / $6'},
  {id:'claude-lite/claude-opus-4-8',name:'Opus 4.8 · Claude Lite · $0.50 / $2.50'},
  {id:'claude-max/claude-opus-4-8',name:'Opus 4.8 · Claude Max · $1.50 / $7.50'},
  {id:'claude-lite/claude-fable-5',name:'Fable 5 · Claude Lite · $1 / $5'},
  {id:'claude-max/claude-fable-5',name:'Fable 5 · Claude Max · $3 / $15'},
];
export const apipodEndpoint='https://api.apipod.ai/v1/messages';
const keyPath=fileURLToPath(new URL('../data/apipod-key.txt',import.meta.url));
function validKey(value){return typeof value==='string'&&value.length>=12&&value.length<=512&&!/[\r\n\0\x00-\x1f\x7f]/.test(value)&&value.trim()===value;}

export function createApipodCredentials({initial=process.env.APIPOD_API_KEY?.trim()||'',path=keyPath}={}){
  let key=initial;
  if(!key&&existsSync(path))key=readFileSync(path,'utf8').trim();
  return {
    has:()=>Boolean(key),
    get:()=>key,
    set(value){
      if(!validKey(value))throw new ChatError('APIPod Key 格式无效。');
      mkdirSync(dirname(path),{recursive:true});
      const temp=path+'.'+randomBytes(6).toString('hex')+'.tmp';
      writeFileSync(temp,value,{mode:0o600,flag:'wx'});
      renameSync(temp,path);
      key=value;
    },
  };
}

export async function checkApipodKey(key,{request=fetch,signal}={}){
  if(!validKey(key))throw new ChatError('APIPod Key 格式无效。');
  let response;
  try{response=await request(apipodEndpoint,{method:'POST',redirect:'error',signal:signal||AbortSignal.timeout(20000),headers:{'content-type':'application/json','x-api-key':key,'anthropic-version':'2023-06-01'},body:JSON.stringify({model:apipodModels[0].id,max_tokens:16,messages:[{role:'user',content:'Reply OK.'}]})});}
  catch{throw new ChatError('无法连接 APIPod，密钥尚未保存。请检查网络后重试。');}
  if(!response.ok){await response.body?.cancel();throw new ChatError(response.status===401||response.status===403?'APIPod 拒绝了这个 Key，密钥尚未保存。':response.status===402?'APIPod 余额或账户状态不足，密钥尚未保存。':response.status===503?'APIPod Opus 4.6 Claude Max 通道目前没有可用上游，请稍后重试；不会改走其他渠道。':`APIPod 测试未通过（HTTP ${response.status}），密钥尚未保存。`);}
  let data;try{data=await response.json();}catch{throw new ChatError('APIPod 返回了无法识别的响应，密钥尚未保存。');}
  if(data?.type!=='message'||!Array.isArray(data.content))throw new ChatError('APIPod 返回的消息格式不符合 Anthropic Messages，密钥尚未保存。');
  return {model:data.model||apipodModels[0].id,usage:data.usage||null};
}
