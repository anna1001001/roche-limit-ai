// Shadow comparison only. All context anchor/coverage writes occur in a unique
// temporary SQLite online backup; the production database remains read-only.
import {DatabaseSync,backup} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,existsSync,realpathSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {openStore} from '../server/store.mjs';
import {rates} from '../server/budget.mjs';
import {isOpus55} from '../server/model-capabilities.mjs';
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const round=n=>Math.round(n*1e6)/1e6;
export function contextCostScenarios(beforeTokens,afterTokens,model,connection){
 const unit=rates(model,connection);if(!unit)return null;
 const added=Math.max(0,afterTokens-beforeTokens);
 return {basis:'existing-roche-configured-rates-and-local-text-estimate',currency:'USD',model,connection,
  perMillion:{input:unit.input,cacheRead:unit.read,cacheWrite1h:unit.input*2},
  additionalTextTokens:added,
  additionalUncachedInput:round(added*unit.input/1e6),
  additionalCacheRead:round(added*unit.read/1e6),
  expandedHistoryCacheWrite1h:round(afterTokens*unit.input*2/1e6),
  additionalCacheWrite1hVersusLegacyWrite:round(added*unit.input*2/1e6),
  expandedHistoryWriteVersusLegacyRead:round((afterTokens*unit.input*2-beforeTokens*unit.read)/1e6)};
}
export async function compareContextProfiles(dbPath){
 const directory=mkdtempSync(join(tmpdir(),'roche-window-shadow-')),path=join(directory,'replay.sqlite');let store;
 try{
  const source=new DatabaseSync(dbPath,{readOnly:true});let conversations,maxSeq;
  try{
   source.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500');await backup(source,path);
   // Read the clone for metadata too, ensuring the metadata and replay see the
   // exact same committed snapshot while the real application may be active.
  }finally{source.close();}
  const snapshot=new DatabaseSync(path,{readOnly:true});
  try{
   conversations=snapshot.prepare('SELECT id FROM conversations WHERE deleted=0 ORDER BY created_at,id').all();
   maxSeq=snapshot.prepare('SELECT coalesce(max(seq),0) n FROM turns').get().n;
  }finally{snapshot.close();}
  store=openStore(path);const settings=store.preferences(),stories=[];
  conversations.forEach((conversation,i)=>{
   const current={id:`offline-window-${i}`,seq:maxSeq+1,conversation_id:conversation.id,user_text:'（离线窗口测量占位，不调用模型。）',attachment_json:'',assistant_attachment_json:'',attached_image:'',user_deleted:0,assistant_deleted:0,proactive:0,continuation:0};
   const profiles=[];
   for(const profile of ['legacy','balanced','extended']){
    const localSettings={...settings,contextWindowApi:profile,contextWindowApipod:profile,contextWindowSubscription:profile};
    const messages=store.context(current,Boolean(settings.timestamps),{purpose:'chat',settings:localSettings}),metadata=store.contextInfo(current.id);
    const repeated=store.context(current,Boolean(settings.timestamps),{purpose:'chat',settings:localSettings}),repeat=store.contextInfo(current.id);
    profiles.push({profile,...metadata,unchangedRequestReusesAnchor:repeat.contextRebuilt===false&&hash(messages)===hash(repeated)});
   }
   const legacy=profiles[0];
   for(const profile of profiles){
    profile.additionalHistoryTurns=profile.contextHistoryTurns-legacy.contextHistoryTurns;
    profile.additionalCharacters=profile.contextCharacters-legacy.contextCharacters;
    profile.additionalEstimatedTextTokens=profile.contextTextTokens-legacy.contextTextTokens;
    if(isOpus55(settings.model))profile.costScenarios=[
     contextCostScenarios(legacy.contextTextTokens,profile.contextTextTokens,'claude-opus-5-5','api'),
     contextCostScenarios(legacy.contextTextTokens,profile.contextTextTokens,'claude-max/claude-opus-5-5','apipod')];
   }
   stories.push({story:`story-${String(i+1).padStart(3,'0')}`,profiles});
  });
  return {format:'roche-context-window-shadow-v1',createdAt:new Date().toISOString(),model:settings.model,selectedConnection:settings.connection,
   guard:{sourceReadOnly:true,sqliteOnlineBackup:true,openStoreOnlyOnTemporaryClone:true,modelWorkersStarted:false,paidCalls:0},stories,
   notes:['同一正式库快照的离线影子比较，不更改正式设置、窗口锚点、剧情、Persona、卡片或证据。',
    'legacy 为旧 24K 字符重建／36K 字符增长策略的一次重建；实际旧窗口可能已从上次锚点继续增长，不能和持久窗口概况混为一谈。',
    '使用下一轮占位文字，不生成或插入新剧情。每档测完再次读取相同请求以验证锚点与消息稳定，但这不是线上缓存命中验证。',
    'Token 为本地保守文本估算，不是 Anthropic tokenizer 或账单数；不含 Persona、工具、动态记忆、输出及图片/PDF Token；图片/PDF另有计数，原附件大小限制保持。',
    '费用情景引用当前 Roche 计费配置，不代表对服务商最新价格或缓存TTL兑现的独立核验。仅比较原文文本估算，真实花费需下一轮 usage 核对。',
    '扩窗在历史头部加入更旧原文，第一次可能重写扩大后的历史缓存；报告同时给出整段重写、相对旧档写入和继续旧档读取的差额。',
    'additionalCacheRead 是缓存仍可复用时每轮额外读取情景；additionalUncachedInput 是无缓存按普通输入收费情景。订阅消耗不能用 API 美元价格推断。']};
 }finally{
  store?.close();
  if(!resolve(directory).startsWith(resolve(tmpdir())+'\\')&&!resolve(directory).startsWith(resolve(tmpdir())+'/'))throw Error('Unexpected temporary shadow directory');
  rmSync(directory,{recursive:true,force:true});
 }
}
async function main(){
 let dbPath,out;
 for(let i=2;i<process.argv.length;i++){
  const arg=process.argv[i];if(arg==='--db')dbPath=process.argv[++i];else if(arg==='--out')out=process.argv[++i];else throw Error('Usage: node scripts/context-window-baseline.mjs --db DATABASE [--out REPORT.json]');
 }
 if(!dbPath)throw Error('Explicit --db required');
 if(out){const source=realpathSync(dbPath).toLowerCase(),target=(existsSync(out)?realpathSync(out):resolve(out)).toLowerCase();if([source,source+'-wal',source+'-shm',source+'-journal'].includes(target))throw Error('Report cannot overwrite database or sidecars');}
 const result=await compareContextProfiles(dbPath),text=JSON.stringify(result,null,2)+'\n';
 if(out){mkdirSync(dirname(resolve(out)),{recursive:true});writeFileSync(out,text);console.log(JSON.stringify({written:resolve(out),stories:result.stories.length,firstStory:result.stories[0]?.profiles.map(p=>({profile:p.profile,historyTurns:p.contextHistoryTurns,characters:p.contextCharacters,estimatedTextTokens:p.contextTextTokens,stableAnchor:p.unchangedRequestReusesAnchor}))},null,2));}else console.log(text);
 if(result.stories.some(s=>s.profiles.some(p=>!p.unchangedRequestReusesAnchor)))process.exitCode=1;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
