import {createHash,randomUUID} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
import {renderedSelectionForms} from './selection-rendered.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const fail=message=>{throw new ChatError(message);};
const check=(ok,message)=>{if(!ok)fail(message);};
const categories=['promise','mystery','relationship','programme','other'];
const normalized=value=>String(value).normalize('NFKC').replace(/[\u200B-\u200D\u2060\uFEFF]/gu,'').replace(/\p{Variation_Selector}/gu,'').replace(/\s+/gu,' ').trim();
const manualSelection=source=>source.id===sha(source.conversation+'|'+source.turn_id+'|'+source.role+'|'+source.fingerprint+'|manual-selection|'+sha(source.body));
const explicitUserSource=source=>source.role==='user'&&source.id===sha(source.conversation+'|'+source.turn_id+'|user|'+source.fingerprint+'|explicit');
const bounded=(value,max,label)=>{check(typeof value==='string'&&value.trim()&&value.length<=max,label+'需要完整且不超过'+max+'字。');return value.trim();};
function belongs(source,full){
 if(!source.body||sha(full)!==source.fingerprint)return false;
 if(full.includes(source.body))return true;
 if(!manualSelection(source))return false;
 const needle=normalized(source.body);
 return !!needle&&[normalized(full),...(source.role==='assistant'?renderedSelectionForms(full).map(normalized):[])].some(text=>text.includes(needle));
}

export function plotThreadSchema({referenced=false}={}){
 const evidence={type:'object',additionalProperties:false,required:['source',referenced?'quote_id':'quote'],properties:{source:{type:'string'},[referenced?'quote_id':'quote']:{type:'string'}}};
 return {type:'array',maxItems:6,items:{type:'object',additionalProperties:false,required:['key','title','body','category','timeline_mode','anchor_source','evidence'],properties:{key:{type:'string',maxLength:120},title:{type:'string',maxLength:120},body:{type:'string',maxLength:1800},category:{type:'string',enum:categories},timeline_mode:{type:'string',enum:['source_order','retrospective']},anchor_source:{type:'string'},evidence:{type:'array',minItems:1,maxItems:16,items:evidence}}}};
}

export const plotThreadInstructions=`
同一次整理可附 plot_threads 新坑候选，这是仅 User 可见的独立清单，不是记忆，也不指挥剧情。只从本批原文明示的、仍有具体后续可展开的伏笔提议：尚未兑现的节目或重要承诺、未揭开的信息/疑问、明确留下后续的关系议题。普通已完成经历、稳定人物身份、日常待办、泛泛愿望、假设或你自行构想的未来不是新坑。不要从示例、技术说明或导入待审材料提议。body 要详细且自足说明谁留下了什么、原场景/约定是什么、哪部分尚待展开；保留否定和不确定性，不能把假设写成发生。category 用 promise/mystery/relationship/programme/other。key 用围绕同一坑主题的简短稳定键，重述同一坑仍用同键。evidence 只用本批逐字原文/提供的片段引用。timeline_mode=source_order 时 anchor_source 用支持该伏笔最初留下的本批来源；回忆补述用 retrospective，实际发生点无可靠原文锚时 anchor_source 留空，不能用提取时间伪造剧情日期。每批最多6项，body最多1800字；没发现新坑则 plot_threads 空数组。只在现有这次响应中附带提议，不另起请求或为清单追加交付轮。没有提供清单内容或 User 的勾选状态，不能猜测或修改已有坑是否完成。`;

export function createPlotThreads(db){
 db.exec(`CREATE TABLE IF NOT EXISTS plot_threads (
  id TEXT PRIMARY KEY,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  thread_key TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,category TEXT NOT NULL,
  anchor_source TEXT,source_position INTEGER,mention_position INTEGER NOT NULL,timeline_mode TEXT NOT NULL,
  evidence_json TEXT NOT NULL,evidence_fingerprint TEXT NOT NULL,origin TEXT NOT NULL,
  checked INTEGER NOT NULL DEFAULT 0 CHECK(checked IN (0,1)),checked_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
  UNIQUE(conversation,thread_key),UNIQUE(conversation,evidence_fingerprint)
 ); CREATE INDEX IF NOT EXISTS plot_threads_scope_order ON plot_threads(conversation,source_position,mention_position,id);`);
 const scope=c=>{check(typeof c==='string'&&db.prepare('SELECT id FROM conversations WHERE id=? AND deleted=0').get(c),'请选择有效的故事对话。');return c;};
 function validSource(source,c,boundary){
  if(!source||source.valid!==1||source.conversation!==c||!source.turn_id||!['user','assistant'].includes(source.role))return false;
  const turn=db.prepare('SELECT * FROM turns WHERE id=?').get(source.turn_id);
  return !!turn&&turn.conversation_id===c&&turn.status==='complete'&&!turn.user_deleted&&!turn[source.role+'_deleted']&&turn.seq>=boundary&&Number.isSafeInteger(source.position)&&(Math.floor(source.position/10000000)===turn.seq||(source.position===0&&(manualSelection(source)||(explicitUserSource(source)&&source.body===turn.user_text))))&&belongs(source,turn[source.role+'_text']||'');
 }
 function sourceOrder(source){if(source.position===0&&(manualSelection(source)||explicitUserSource(source))){const turn=db.prepare('SELECT seq FROM turns WHERE id=?').get(source.turn_id);return turn.seq*10000000+(source.role==='assistant'?5000000:0);}return source.position;}
 const boundary=c=>JSON.parse(db.prepare('SELECT persona_json FROM conversations WHERE id=?').get(c).persona_json||'{}').startSeq||0;
 function view(row,sourceCache=new Map()){
  const start=boundary(row.conversation);
  const evidence=JSON.parse(row.evidence_json).map(e=>{
   if(!sourceCache.has(e.source_id)){
    const source=db.prepare('SELECT * FROM story_sources WHERE id=?').get(e.source_id);
    sourceCache.set(e.source_id,{source,valid:validSource(source,row.conversation,start)});
   }
   const cached=sourceCache.get(e.source_id);
   return {...e,valid:cached.valid&&cached.source.body.includes(e.quote)};
  });
  return {id:row.id,title:row.title,body:row.body,category:row.category,key:row.thread_key,anchor_source:row.anchor_source,source_position:row.source_position,mention_position:row.mention_position,sort_position:row.source_position??row.mention_position,timeline_mode:row.timeline_mode,placement:row.source_position===null?'mention':'event',checked:Boolean(row.checked),checked_at:row.checked_at,revision:row.revision,created_at:row.created_at,updated_at:row.updated_at,evidence};
 }
 const rows=c=>db.prepare('SELECT * FROM plot_threads WHERE conversation=? ORDER BY COALESCE(source_position,mention_position),created_at,id').all(c);
 function list(c){scope(c);const cache=new Map(),items=rows(c).map(r=>view(r,cache));return {conversation_id:c,items,version:sha(JSON.stringify(items))};}
 return {
  list,
  setChecked(c,id,input){
   scope(c);check(typeof id==='string'&&id,'请选择有效的待填坑条目。');
   check(input&&Object.keys(input).every(k=>['checked','revision'].includes(k))&&typeof input.checked==='boolean','勾选状态需要明确的布尔值。');
   check(input.revision===undefined||(Number.isSafeInteger(input.revision)&&input.revision>=1),'清单版本无效。');
   const row=db.prepare('SELECT * FROM plot_threads WHERE conversation=? AND id=?').get(c,id);check(row,'这个故事中没有该待填坑条目。');
   if(input.revision!==undefined&&input.revision!==row.revision)throw Error('REVISION_CONFLICT');
   if(Boolean(row.checked)!==input.checked){
    const at=new Date().toISOString(),result=db.prepare('UPDATE plot_threads SET checked=?,checked_at=?,updated_at=?,revision=revision+1 WHERE conversation=? AND id=? AND revision=?').run(Number(input.checked),input.checked?at:null,at,c,id,row.revision);
    if(!result.changes)throw Error('REVISION_CONFLICT');
   }
   const item=view(db.prepare('SELECT * FROM plot_threads WHERE conversation=? AND id=?').get(c,id));
   return {item,version:list(c).version};
  },
  appendProposals(c,proposals,{allowedSources,origin='curation'}={}){
   scope(c);check(['seed','curation','selection'].includes(origin),'清单来源类型无效。');
   check(Array.isArray(proposals)&&proposals.length<=(origin==='seed'?1000:6),'待填坑候选数量无效。');
   check(Array.isArray(allowedSources)&&allowedSources.every(id=>typeof id==='string'),'待填坑必须限定为本次审核提供的原文来源。');
   const allowed=new Set(allowedSources),at=new Date().toISOString(),sourceCache=new Map(),prepared=[],rejected=[],added=[],duplicates=[];
   db.exec('SAVEPOINT plot_threads_append');
   try{
   // Reserve the write lock before validating evidence. This also works when
   // a reviewed seed supplies its own outer transaction on this connection.
   db.exec('UPDATE plot_threads SET revision=revision WHERE 0');
   scope(c);const start=boundary(c);
   for(const [index,p] of proposals.entries())try{
    check(p&&typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).every(k=>['key','title','body','category','timeline_mode','anchor_source','evidence'].includes(k)),'待填坑候选包含未允许的字段。');
    const key=normalized(bounded(p.key,120,'稳定键')).toLowerCase(),title=bounded(p.title,120,'标题'),body=bounded(p.body,origin==='seed'?6000:1800,'正文');
    check(categories.includes(p.category)&&['source_order','retrospective'].includes(p.timeline_mode),'待填坑类别或时间提示无效。');
    check(typeof p.anchor_source==='string'&&Array.isArray(p.evidence)&&p.evidence.length&&p.evidence.length<=16,'待填坑必须有有效原文证据。');
    const evidence=[];
    for(const e of p.evidence){
     check(e&&Object.keys(e).every(k=>['source','source_id','quote'].includes(k)),'待填坑证据字段无效。');
     check(!e.source||!e.source_id||e.source===e.source_id,'待填坑来源编号不一致。');
     const id=e.source||e.source_id;check(typeof id==='string'&&allowed.has(id),'待填坑引用不属于本次原文。');
     bounded(e.quote,1800,'逐字引文');
     if(!sourceCache.has(id))sourceCache.set(id,db.prepare('SELECT * FROM story_sources WHERE id=?').get(id));
     const source=sourceCache.get(id);check(validSource(source,c,start)&&source.body.includes(e.quote),'待填坑原文已失效或引文不符。');
     if(!evidence.some(v=>v.source_id===id&&v.quote===e.quote))evidence.push({source_id:id,turn_id:source.turn_id,position:sourceOrder(source),quote:e.quote,role:source.role});
    }
    const first=Math.min(...evidence.map(e=>e.position));let anchor=p.anchor_source?evidence.find(e=>e.source_id===p.anchor_source):null;
    if(p.anchor_source&&!anchor&&origin==='seed'&&allowed.has(p.anchor_source)){
     if(!sourceCache.has(p.anchor_source))sourceCache.set(p.anchor_source,db.prepare('SELECT * FROM story_sources WHERE id=?').get(p.anchor_source));
     const source=sourceCache.get(p.anchor_source);if(validSource(source,c,start))anchor={source_id:source.id,position:sourceOrder(source)};
    }
    check(!p.anchor_source||anchor,'待填坑锚点必须属于有效证据，或人工种子批准的同故事场景来源。');
    const position=anchor?.position??(p.timeline_mode==='source_order'?first:null);
    const fingerprint=sha(JSON.stringify([p.category,anchor?.source_id??(p.timeline_mode==='source_order'?evidence.find(e=>e.position===first).source_id:null),position,evidence.map(e=>[e.source_id,e.quote]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))]));
    prepared.push({key,title,body,category:p.category,anchor:anchor?.source_id??(p.timeline_mode==='source_order'?evidence.find(e=>e.position===first).source_id:null),position,first,mode:p.timeline_mode,evidence,fingerprint});
   }catch(error){if(!(error instanceof ChatError))throw error;rejected.push({index,reason:error.message});}
    for(const p of prepared){
     const old=db.prepare('SELECT id FROM plot_threads WHERE conversation=? AND (thread_key=? OR evidence_fingerprint=?)').get(c,p.key,p.fingerprint);
     if(old){duplicates.push(old.id);continue;}
     const id=randomUUID();db.prepare('INSERT INTO plot_threads(id,conversation,thread_key,title,body,category,anchor_source,source_position,mention_position,timeline_mode,evidence_json,evidence_fingerprint,origin,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,c,p.key,p.title,p.body,p.category,p.anchor,p.position,p.first,p.mode,JSON.stringify(p.evidence),p.fingerprint,origin,at,at);added.push(id);
    }
    db.exec('RELEASE SAVEPOINT plot_threads_append');
   }catch(error){db.exec('ROLLBACK TO SAVEPOINT plot_threads_append; RELEASE SAVEPOINT plot_threads_append');throw error;}
   return {added,duplicates,rejected};
  },
  export(){return {format:'roche-plot-threads-v1',items:db.prepare('SELECT p.* FROM plot_threads p JOIN conversations c ON c.id=p.conversation WHERE c.deleted=0 ORDER BY p.conversation,COALESCE(p.source_position,p.mention_position),p.created_at,p.id').all().map(r=>({...r,evidence:JSON.parse(r.evidence_json),evidence_json:undefined}))};}
 };
}
