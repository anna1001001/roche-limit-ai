import {createHash,randomUUID} from 'node:crypto';
import {readFile,mkdir,writeFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {ChatError} from './anthropic.mjs';
const model='local-opus-mt';
const refusal=/I (?:cannot|can't|am unable to) (?:complete|translate|help)|我(?:无法|不能)(?:完成|翻译|帮助)/i;
function translatedText(text,original,target){
 if(typeof text!=='string'||!text.trim())return false;
 if(refusal.test(text)&&!refusal.test(original))return false;
 const han=(text.match(/\p{Script=Han}/gu)||[]).length,letters=(text.match(/[a-z]/gi)||[]).length;
 if(target==='zh'&&/[a-z]{3}/i.test(original)&&original.length>8&&han===0)return false;
 if(target==='en'&&/\p{Script=Han}/u.test(original)&&(!letters||han>Math.max(3,letters*.1)))return false;
 return true;
}
export function createSummaryTranslator({store,translateBlocks,cacheDirectory=null}){
 const cache=new Map(),pending=new Map();
 function source(input){
  if(!['zh','en'].includes(input.target))throw new ChatError('请选择中文或英文。');
  const turn=typeof input.id==='string'?store.get(input.id):null;
  if(!turn||turn.conversation_id!==input.conversation||!store.hasConversation(input.conversation)||turn.assistant_deleted||turn.revision!==input.revision)throw new ChatError('消息已修改或不存在，请重新打开摘要。');
  if(turn.status==='pending')throw new ChatError('请等本轮摘要生成结束后再翻译。');
  let data;try{data=JSON.parse(turn.thinking_json||'null');}catch{}
  const blocks=data?.blocks?.filter(b=>typeof b.text==='string'&&b.text.trim()).map(b=>b.text)||[];
  if(!blocks.length)throw new ChatError('本轮没有可翻译的思考摘要。');
  if(blocks.join('').length>60000)throw new ChatError('这条摘要过长，暂不支持一次翻译。');
  const key=createHash('sha256').update(JSON.stringify(['summary-local-opus-v1',turn.id,turn.conversation_id,turn.revision,data.revision,blocks,input.target])).digest('hex');return{key,blocks,target:input.target};
 }
 function valid(value,s){return value?.sourceKey===s.key&&value.target===s.target&&value.model===model&&Array.isArray(value.blocks)&&value.blocks.length===s.blocks.length&&value.blocks.every((b,i)=>translatedText(b?.text,s.blocks[i],s.target))&&JSON.stringify(value).length<500000;}
 async function read(s){if(cache.has(s.key))return cache.get(s.key);if(cacheDirectory){try{const value=JSON.parse(await readFile(join(cacheDirectory,s.key+'.json'),'utf8'));if(valid(value,s)){remember(s.key,value);return value;}}catch(e){if(e.code&&e.code!=='ENOENT')throw new ChatError('无法读取翻译缓存，请稍后重试。');}}return null;}
 function remember(key,value){cache.set(key,value);if(cache.size>64)cache.delete(cache.keys().next().value);}
 async function save(s,value){if(cacheDirectory){await mkdir(cacheDirectory,{recursive:true});const file=join(cacheDirectory,s.key+'.json'),tmp=file+'.'+randomUUID()+'.tmp';try{await writeFile(tmp,JSON.stringify(value),'utf8');await rename(tmp,file);}finally{await unlink(tmp).catch(()=>{});}}remember(s.key,value);}
 return {get running(){return pending.size>0;},async cached(input){const s=source(input),translation=await read(s);if(source(input).key!==s.key)throw new ChatError('摘要已更新，请重新打开。');return{sourceKey:s.key,translation};},async translate(input){
  const s=source(input);if(pending.has(s.key))return pending.get(s.key);
  // Register before asynchronous disk I/O so two simultaneous clicks share one request.
  const job=(async()=>{const saved=await read(s);if(saved){if(source(input).key!==s.key)throw new ChatError('摘要已更新，请重新打开。');return saved;}
   if(!translateBlocks)throw new ChatError('本地翻译尚未就绪，原文保留。');
   let blocks;try{blocks=await translateBlocks({blocks:s.blocks,target:input.target});}catch{throw new ChatError('本地翻译暂时未完成，原文保留，请稍后重试。');}
   const value={sourceKey:s.key,target:input.target,blocks,model};
   if(!valid(value,s))throw new ChatError('译文未通过完整性或语言检查，原文保留，请重试。');
   if(source(input).key!==s.key)throw new ChatError('摘要已更新，请重新打开后翻译。');await save(s,value);return value;
  })();pending.set(s.key,job);try{return await job;}finally{pending.delete(s.key);}
 }};
}
