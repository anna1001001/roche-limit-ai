import {randomUUID} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
import {indexedCards} from './memory-index.mjs';
const now=()=>new Date().toISOString();
const relativePattern=/(?:明天|明早|明晚|次日|翌日|后天|昨天|前天|今晚|今天|今早|本周[一二三四五六日天]?|这周[一二三四五六日天]?|下周[一二三四五六日天]?|周[一二三四五六日天])/gu;
const planLabels={pending:'待进行',in_progress:'进行中',completed:'已完成',cancelled:'已取消',needs_review:'状态待核实'};
const fail=s=>{throw new ChatError(s);};
const timeless=card=>card.kind==='canon'||card.fact_key?.startsWith('character.identity.');
const cleanScene=(title,body='',fallback='剧情片段')=>{const clean=value=>String(value||'').replace(/^\s*(?:当前场景|剧情当前|当前剧情|当前状态|当前书签|最新场景)(?:\s*[:：·—-]\s*|\s*$)/u,'').replace(/\s+/gu,' ').trim();const value=clean(title)||clean(body).split(/[。！？\n]/u)[0]||fallback;return value.length>68?value.slice(0,67)+'…':value;};
export function createMemoryLifecycle(db){
 db.exec(`CREATE TABLE IF NOT EXISTS story_card_lifecycle(
 card_id TEXT PRIMARY KEY REFERENCES story_cards(id) ON DELETE CASCADE,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 activity TEXT NOT NULL DEFAULT 'normal',protected INTEGER NOT NULL DEFAULT 1,origin TEXT NOT NULL DEFAULT 'legacy',salience TEXT NOT NULL DEFAULT 'lasting',
 plan_status TEXT NOT NULL DEFAULT '',priority INTEGER NOT NULL DEFAULT 0,effective_text TEXT NOT NULL DEFAULT '',plan_evidence TEXT NOT NULL DEFAULT '[]',
 anchor_source TEXT,anchor_position INTEGER,time_json TEXT NOT NULL DEFAULT '{}',revision INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS story_lifecycle_scope ON story_card_lifecycle(conversation,activity,plan_status);
 CREATE TABLE IF NOT EXISTS story_lifecycle_versions(card_id TEXT NOT NULL REFERENCES story_cards(id) ON DELETE CASCADE,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,reason TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(card_id,revision));
 CREATE TABLE IF NOT EXISTS story_scene_marks(id TEXT PRIMARY KEY,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,source_id TEXT NOT NULL,position INTEGER NOT NULL,title TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS story_selection_jobs(id TEXT PRIMARY KEY,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,request_key TEXT NOT NULL,payload TEXT NOT NULL,state TEXT NOT NULL,card_id TEXT,error TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT,UNIQUE(conversation,request_key));
 UPDATE story_selection_jobs SET state='interrupted',error='服务重启中断了整理；选区已保留，请重试。',finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE state='running';`);
 if(!db.prepare('PRAGMA table_info(story_card_lifecycle)').all().some(r=>r.name==='agreement_status'))db.exec("ALTER TABLE story_card_lifecycle ADD COLUMN agreement_status TEXT NOT NULL DEFAULT ''");
 function source(c,id){return db.prepare('SELECT s.*,t.seq FROM story_sources s LEFT JOIN turns t ON t.id=s.turn_id WHERE s.id=? AND s.conversation=? AND s.valid=1').get(id,c);}
 function position(s){return s?.turn_id?(s.position||s.seq*10000000+(s.role==='assistant'?5000000:0)):null;}
 // A historical batch must not overwrite a state established by later evidence,
 // even when the original plan itself was created before that batch.
 function updateBoundary(c,m){
  const positions=[m.anchor_position];
  for(const e of JSON.parse(m.plan_evidence||'[]')){
   const s=typeof e?.source==='string'?source(c,e.source):null;
   if(s&&s.role!=='import')positions.push(position(s));
  }
  const valid=positions.filter(p=>Number.isSafeInteger(p)&&p>=0);
  return valid.length?Math.max(...valid):null;
 }
 function meta(id){return db.prepare('SELECT * FROM story_card_lifecycle WHERE card_id=?').get(id);}
 // Start from this card's few evidence links; the scope index otherwise makes SQLite rescan all story sources for every card.
 const reference=db.prepare('SELECT s.*,t.seq FROM story_evidence e CROSS JOIN story_sources s ON s.id=e.source_id CROSS JOIN turns t ON t.id=s.turn_id WHERE e.card_id=? AND s.conversation=? AND s.valid=1 ORDER BY s.position,s.id LIMIT 1');
 function change(id,patch,reason){const old=meta(id);if(!old)return;db.prepare('INSERT OR IGNORE INTO story_lifecycle_versions VALUES (?,?,?,?,?)').run(id,old.revision,JSON.stringify(old),reason,now());const keys=Object.keys(patch);if(!keys.every(k=>['activity','protected','origin','salience','agreement_status','plan_status','priority','effective_text','plan_evidence','anchor_source','anchor_position','time_json'].includes(k)))fail('记忆状态字段无效。');db.prepare(`UPDATE story_card_lifecycle SET ${keys.map(k=>k+'=?').join(',')},revision=revision+1,updated_at=? WHERE card_id=?`).run(...keys.map(k=>patch[k]),now(),id);}
 function register(card,input={},automatic=false){
  if(!card?.id||meta(card.id))return;
  const refs=db.prepare('SELECT s.*,t.seq FROM story_evidence e JOIN story_sources s ON s.id=e.source_id LEFT JOIN turns t ON t.id=s.turn_id WHERE e.card_id=? AND s.valid=1 ORDER BY s.position').all(card.id);
  const src=refs.find(s=>position(s)!==null),retrospective=input.retrospective===true;
  const time={relative:[...new Set((card.title+' '+card.body).match(relativePattern)||[])],mode:retrospective?'retrospective':src?'source_order':'unknown'};
  db.prepare(`INSERT INTO story_card_lifecycle(card_id,conversation,protected,origin,salience,plan_status,priority,anchor_source,anchor_position,time_json,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(card.id,card.conversation,0,input.origin||(automatic?'automatic':'manual'),['routine','core'].includes(input.salience)?input.salience:'lasting',card.kind==='plan'?'pending':'',card.kind==='plan'&&input.plan_priority!=='routine'?1:0,retrospective?null:src?.id||null,retrospective?null:position(src),JSON.stringify(time),now());
  if(input.salience==='core')db.prepare("UPDATE story_card_lifecycle SET activity='pinned' WHERE card_id=?").run(card.id);
  if(card.kind==='agreement')db.prepare("UPDATE story_card_lifecycle SET agreement_status='active' WHERE card_id=?").run(card.id);
 }
 const seededScenes=new Set();
 function seed(c){
  const missing=db.prepare('SELECT c.* FROM story_cards c LEFT JOIN story_card_lifecycle m ON m.card_id=c.id WHERE c.conversation=? AND m.card_id IS NULL').all(c);
  for(const card of missing)register(card,{origin:'legacy'},false);
  if(!seededScenes.has(c)){for(const row of db.prepare('SELECT snapshot FROM story_current_state_versions WHERE conversation=?').all(c)){try{scene(JSON.parse(row.snapshot));}catch{}}seededScenes.add(c);}
  const current=db.prepare('SELECT * FROM story_current_state WHERE conversation=?').get(c);if(current)scene(current);
 }
 function scene(state){if(!state?.valid||!state.source_id||!source(state.conversation,state.source_id))return;db.prepare('INSERT OR IGNORE INTO story_scene_marks VALUES (?,?,?,?,?)').run(state.source_id,state.conversation,state.source_id,state.source_position,state.title);}
 function reconcile(c){
  seed(c);
  for(const m of db.prepare('SELECT * FROM story_card_lifecycle WHERE conversation=? AND (anchor_source IS NOT NULL OR plan_evidence<>\'[]\')').all(c)){
   const patch={};if(m.anchor_source&&!source(c,m.anchor_source)){patch.anchor_source=null;patch.anchor_position=null;patch.time_json=JSON.stringify({...JSON.parse(m.time_json),mode:'unknown',notice:'时间参照的来源已失效'});}
   if(JSON.parse(m.plan_evidence).some(e=>!source(c,e.source))){patch.plan_status='needs_review';patch.effective_text='';patch.plan_evidence='[]';}
   if(Object.keys(patch).length)change(m.card_id,patch,'原文变化，撤回无法验证的时间或计划状态');
  }
 }
 function enrich(card){const m=meta(card.id);if(!m)return card;const time=JSON.parse(m.time_json),s=m.anchor_source?source(card.conversation,m.anchor_source):null,ref=reference.get(card.id,card.conversation),recorded=position(ref),isTimeless=timeless(card)&&!(time.position_confirmed===true&&m.anchor_position!==null),placement=isTimeless?'timeless':m.anchor_position!==null?'event':recorded!==null?'mention':'unplaced';return {...card,lifecycle:{...m,time,placement,source_position:recorded,source_id:ref?.id||null,display_position:isTimeless?null:m.anchor_position??recorded,plan_label:planLabels[m.plan_status]||'',anchor_label:time.phone?'电话记忆 · 保存时最新剧情位置':placement==='timeless'?'固定设定 / 身份 · 不按事件排序':s?`原文第 ${s.seq} 轮${s.role==='assistant'?'回复':'发言'}`:ref?`原文第 ${ref.seq} 轮提及 · 往事发生时点未定`:'尚未关联有效原文'}};}
 function plans(c,limit=12,{confirmedImportant=false}={}){return db.prepare("SELECT c.* FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id WHERE c.conversation=? AND c.status='active' AND c.kind='plan' AND m.plan_status IN ('pending','in_progress','needs_review')"+(confirmedImportant?" AND m.priority=1 AND m.plan_status<>'needs_review' AND m.activity<>'cold'":'')+" ORDER BY m.priority DESC,m.updated_at DESC LIMIT ?").all(c,limit).map(enrich);}
 function describe(card){const row=enrich(card),m=row.lifecycle;if(!m)return {};return {memoryActivity:m.activity,...(card.kind==='agreement'?{agreementStatus:m.agreement_status==='ended'?'已结束':'持续有效',agreementNotice:'这是相处约定或长期承诺，不是等待做完的一次性待办'}:{}),storyOrder:m.anchor_position,sourceOrder:m.source_position,timelineOrder:m.display_position,timeReference:m.anchor_label,relativeTime:m.time.relative||[],...(m.time.story_date?{storyDate:m.time.story_date}:{}),...(m.time.due_date?{dueDate:m.time.due_date}:{}),...(m.placement==='timeless'?{timeNotice:'固定设定或身份资料，不是一件需要发生日期的事件'}:m.placement==='mention'||m.time.mode==='retrospective'?{timeNotice:'时间线标记的是往事被讲述的位置，不代表往事当时发生；原文来源已知，实际发生时点不推算'}:{}),...(m.plan_status?{planStatus:m.plan_label,planNotice:m.plan_status==='needs_review'?'状态未核实，不得当作当前将要发生的安排':'',...(m.effective_text?{currentPlan:m.effective_text,originalTextNotice:'正文为最初安排；计划现状以 currentPlan 和 planStatus 为准'}:{})}:{})};}
 function applyTime(c,id,input,{allowed=null,optionalDates=false,manualPosition=false}={}){
  const card=db.prepare('SELECT * FROM story_cards WHERE id=? AND conversation=?').get(id,c);if(!card)fail('记忆不存在。');
  const m=meta(id),old=JSON.parse(m.time_json),mode=input.mode||old.mode;if(!['source_order','retrospective','unknown'].includes(mode))fail('时间定位方式无效。');
  let src=input.anchor_source?source(c,input.anchor_source):null;if(input.anchor_source&&(!src||(allowed&&!allowed.includes(src.id))))fail('时间锚点必须来自本故事的有效材料。');
  const time={...old,mode,notice:''};
  for(const field of ['story_date','due_date'])if(field in input){const date=input[field]||'';
   const format=typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date),valid=format&&!Number.isNaN(Date.parse(date+'T00:00:00Z'))&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date;
   const supported=!allowed||(src?.body||'').includes(date)||(typeof date==='string'&&(src?.body||'').includes(date.replace(/^(\d{4})-(\d{2})-(\d{2})$/,(_,y,m,d)=>y+'年'+Number(m)+'月'+Number(d)+'日')));
   if(date&&(!valid||!supported)){if(optionalDates){time[field]='';time.notice='未写入缺少明确依据的具体日期；原文时间表达与剧情顺序保留';continue;}fail(!format?'剧情日期格式无效。':!valid?'剧情日期无效。':'具体日期缺少明确原文依据。');}time[field]=date;
  }
  // Only next-day arithmetic from a verified narrative date; weekdays remain relative.
  if(time.story_date&&!time.due_date&&time.relative.length===1&&['明天','次日','翌日','后天'].includes(time.relative[0])){const date=new Date(time.story_date+'T00:00:00Z');date.setUTCDate(date.getUTCDate()+(time.relative[0]==='后天'?2:1));time.due_date=date.toISOString().slice(0,10);}
  const anchorSource=src?.id||(mode==='source_order'?m.anchor_source:null),anchorPosition=src?position(src):(mode==='source_order'?m.anchor_position:null);
  if(manualPosition)time.position_confirmed=mode!=='unknown'&&anchorPosition!==null;
  change(id,{time_json:JSON.stringify(time),anchor_source:anchorSource,anchor_position:anchorPosition},'校准剧情时间；未使用记录日期推算');
 }
 function transition(c,input,{automatic=false,allowed=[]}={}){
  const card=db.prepare("SELECT * FROM story_cards WHERE id=? AND conversation=? AND status='active' AND kind='plan'").get(input.id,c);if(!card)fail('计划已失效。');const m=meta(card.id);
  if(input.revision!==undefined&&input.revision!==m.revision)fail('计划状态已变化，请刷新后重试。');
  if(!['pending','in_progress','completed','cancelled','needs_review'].includes(input.status))fail('计划状态无效。');
  const summary=String(input.summary||'').trim();if(summary.length>1800)fail('计划说明过长。');
  const evidence=Array.isArray(input.evidence)?input.evidence:[];
  if(automatic){if(!evidence.length||input.uncertain||!summary)fail('自动更新计划需要明确的完成、取消或改期证据。');const boundary=updateBoundary(c,m);for(const e of evidence){const s=source(c,e.source),at=position(s);if(!s||!allowed.includes(s.id)||s.role==='import'||typeof e.quote!=='string'||!e.quote.trim()||!s.body.includes(e.quote)||!Number.isSafeInteger(at)||(boundary!==null&&at<boundary))fail('计划更新证据无效或早于原计划、最近状态依据。');}}
  const timePatch={};if(input.status==='pending'){const latest=evidence.map(e=>source(c,e.source)).filter(Boolean).sort((a,b)=>(position(b)||0)-(position(a)||0))[0];timePatch.time_json=JSON.stringify({mode:latest?'source_order':'unknown',relative:[...new Set(summary.match(relativePattern)||[])],notice:'现行安排已更新；旧日期不再沿用'});if(latest){timePatch.anchor_source=latest.id;timePatch.anchor_position=position(latest);}}
  change(card.id,{plan_status:input.status,effective_text:summary,plan_evidence:JSON.stringify(evidence),...timePatch,...(input.status==='pending'&&m.activity==='cold'&&!m.protected?{activity:'normal'}:{})},automatic?'新剧情明确更新计划':'用户确认计划状态');return enrich(card);
 }
 function cool(c){
  const marks=db.prepare('SELECT position FROM story_scene_marks m WHERE conversation=? AND EXISTS(SELECT 1 FROM story_sources s WHERE s.id=m.source_id AND s.valid=1) ORDER BY position').all(c);
  if(marks.length<4)return 0;const boundary=marks.at(-4).position,latest=marks.at(-1).position;let count=0;
  for(const m of db.prepare("SELECT m.* FROM story_card_lifecycle m JOIN story_cards c ON c.id=m.card_id WHERE m.conversation=? AND c.status='active' AND c.kind IN ('detail','event') AND c.fact_key NOT LIKE 'character.identity.%' AND m.activity='normal' AND m.protected=0 AND m.salience='routine' AND m.anchor_position IS NOT NULL AND m.anchor_position<?").all(c,boundary)){
   const elapsed=db.prepare("SELECT count(*) n FROM turns WHERE conversation_id=? AND seq>? AND seq<=? AND status='complete' AND (user_deleted=0 OR assistant_deleted=0)").get(c,Math.floor(m.anchor_position/10000000),Math.floor(latest/10000000)).n;if(elapsed<80)continue;
   change(m.card_id,{activity:'cold'},'普通片段已跨过至少三处剧情书签及八十轮；退出日常注入，保留回忆与原文');count++;
  }return count;
 }
 function sceneRows(c){
  const snapshots=new Map();for(const row of db.prepare('SELECT snapshot FROM story_current_state_versions WHERE conversation=? ORDER BY revision').all(c)){try{const state=JSON.parse(row.snapshot);snapshots.set(state.source_id,state);}catch{}}
  const current=db.prepare('SELECT * FROM story_current_state WHERE conversation=? AND valid=1').get(c);if(current)snapshots.set(current.source_id,current);
  const rows=db.prepare('SELECT m.*,s.turn_id,s.role,t.seq FROM story_scene_marks m JOIN story_sources s ON s.id=m.source_id JOIN turns t ON t.id=s.turn_id WHERE m.conversation=? AND s.valid=1 ORDER BY m.position,m.id').all(c),clean=[];
  for(const row of rows){const state=snapshots.get(row.source_id),title=cleanScene(state?.title||row.title,state?.body,`原文第 ${row.seq} 轮附近`);if(clean.at(-1)?.title===title)continue;clean.push({...row,title});}return clean;
 }
 // cut (story position, docs/memory-runner-contract.md §8.8): only scene marks and placements
 // before it, so a directory read at a cut never shows later scene titles.
 function timeline(c,cards,{cut=null}={}){
  const marks=sceneRows(c).filter(x=>cut==null||x.position<cut),groups=new Map(),unplacedIds=[],timelessIds=[],mentionedIds=[];
  for(const card of cards.filter(x=>['active','review'].includes(x.status)).map(x=>x.lifecycle?x:enrich(x)).sort((a,b)=>(a.lifecycle?.display_position??Infinity)-(b.lifecycle?.display_position??Infinity))){const m=card.lifecycle,p=m?.display_position;if(m?.placement==='timeless'){timelessIds.push(card.id);continue;}if(p===null||p===undefined){unplacedIds.push(card.id);continue;}if(cut!=null&&p>=cut)continue;if(m.placement==='mention')mentionedIds.push(card.id);
   const mark=marks.findLast(x=>x.position<=p),fallback=Math.floor(p/200000000),key=mark?mark.id:'range:'+fallback,src=source(c,m.anchor_source||m.source_id);
   if(!groups.has(key))groups.set(key,{id:key,position:mark?.position||p,title:mark?.title||cleanScene(card.title),anchor_source:mark?.source_id||src?.id,card_ids:[],mention_ids:[],turn_id:mark?.turn_id||src?.turn_id,role:mark?.role||src?.role});const group=groups.get(key);group.card_ids.push(card.id);if(m.placement==='mention')group.mention_ids.push(card.id);
  }
  return {groups:[...groups.values()].sort((a,b)=>a.position-b.position),unplaced:unplacedIds.length,unplaced_ids:unplacedIds,timeless_ids:timelessIds,mentioned_ids:mentionedIds,currentPosition:(p=>cut==null?p:Math.min(p,cut))(db.prepare('SELECT source_position FROM story_current_state WHERE conversation=? AND valid=1').get(c)?.source_position||0)};
 }
 return {register,seed,scene,reconcile,enrich,plans,describe,applyTime,transition,cool,timeline,
  placePhone(c,id){const m=meta(id);if(!m||m.conversation!==c)fail('记忆不存在。');const latest=db.prepare("SELECT max(seq) seq FROM turns WHERE conversation_id=? AND status='complete'").get(c)?.seq||0;change(id,{anchor_source:null,anchor_position:latest*10000000+9999999,time_json:JSON.stringify({mode:'source_order',relative:[],phone:true,notice:'用户确认的电话记忆，按保存时最新剧情位置归档；不代表电话内容发生的具体日期'})},'电话记忆默认归入保存时最新剧情位置');},
  reclassify(c,id,kind){const m=meta(id);if(!m||m.conversation!==c)fail('记忆不存在。');change(id,{plan_status:kind==='plan'?'needs_review':'',priority:kind==='plan'?1:0,agreement_status:kind==='agreement'?'active':'',effective_text:'',plan_evidence:'[]'},'分开一次性计划和持续约定，保留原卡与来源');},
  tagOrigin(c,id,origin){const row=meta(id);if(!row||row.conversation!==c||!['selection','manual','automatic','legacy'].includes(origin))fail('来源归类无效。');change(id,{origin},'按可验证的原文选区标识恢复手工保存来源');},
  migrate(id,fn){db.exec('CREATE TABLE IF NOT EXISTS memory_migrations(id TEXT PRIMARY KEY,applied_at TEXT NOT NULL,result TEXT NOT NULL)');const old=db.prepare('SELECT result FROM memory_migrations WHERE id=?').get(id);if(old)return JSON.parse(old.result);db.exec('BEGIN IMMEDIATE');try{const result=fn(db);db.prepare('INSERT INTO memory_migrations VALUES (?,?,?)').run(id,now(),JSON.stringify(result));db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}},
  version(c){return db.prepare('SELECT count(*) n,coalesce(sum(revision),0) revisions FROM story_card_lifecycle WHERE conversation=?').get(c);},
  contextPlans(c,query=''){const relevant=query?indexedCards(db,c,query,20,{plansOnly:true}).map(enrich):[];return [...new Map([...relevant,...plans(c,20,{confirmedImportant:true}),...plans(c,20)].map(r=>[r.id,r])).values()].map(r=>({id:r.id,revision:r.lifecycle.revision,title:r.title,body:r.lifecycle.effective_text||r.body,status:r.lifecycle.plan_status,updateBoundary:updateBoundary(c,r.lifecycle),...describe(r)}));},
  progress(c){return sceneRows(c).slice(-4).map(r=>({title:r.title.slice(0,44),position:r.position}));},
  edit(c,input){const card=db.prepare('SELECT * FROM story_cards WHERE id=? AND conversation=?').get(input.id,c);if(!card)fail('记忆不存在。');const m=meta(card.id);if(input.lifecycleRevision!==m.revision)fail('记忆状态已更新，请刷新。');if(input.action==='lifecycle-time')applyTime(c,card.id,input,{manualPosition:true});else if(input.action==='lifecycle-plan')transition(c,{...input,revision:m.revision});else if(input.action==='lifecycle-priority'){if(card.kind!=='plan'||typeof input.important!=='boolean')fail('计划优先级无效。');change(card.id,{priority:input.important?1:0},'用户调整计划优先级');}else if(input.action==='lifecycle-agreement'){if(card.kind!=='agreement'||!['active','ended'].includes(input.status))fail('约定状态无效。');change(card.id,{agreement_status:input.status},'用户更新约定是否继续有效');}else if(input.action==='lifecycle-activity'){if(!['normal','cold','pinned'].includes(input.activity))fail('记忆活跃程度无效。');change(card.id,{activity:input.activity,protected:1},'用户调整记忆活跃程度');}else fail('未知记忆状态操作。');},
  history(c,id){if(!db.prepare('SELECT id FROM story_cards WHERE id=? AND conversation=?').get(id,c))fail('记忆不存在。');return db.prepare('SELECT * FROM story_lifecycle_versions WHERE card_id=? ORDER BY revision DESC').all(id);},
  recent(c){const jobs=db.prepare('SELECT id,state,card_id,error,created_at,started_at,finished_at,payload FROM story_selection_jobs WHERE conversation=? ORDER BY created_at DESC,rowid DESC LIMIT 40').all(c).map(j=>({...j,preview:JSON.parse(j.payload).selections.map(s=>s.text).join(' / ').slice(0,140),payload:undefined}));const cards=db.prepare("SELECT c.* FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id WHERE c.conversation=? AND m.origin IN ('manual','selection') ORDER BY c.created_at DESC,c.rowid DESC LIMIT 40").all(c).map(enrich);return {jobs,cards};},
  enqueue(c,input,stage){
   if(typeof input.requestKey==='string'){const old=db.prepare('SELECT id,state FROM story_selection_jobs WHERE conversation=? AND request_key=?').get(c,input.requestKey);if(old)return old;}
   const selections=input.selections||[input];if(!Array.isArray(selections)||!selections.length||selections.length>8)fail('一次整理请选择 1–8 个片段。');if(selections.reduce((n,s)=>n+String(s.text||'').length,0)>10000)fail('一次整理最多 10,000 字，请分为多个事件。');
   const staged=selections.map(s=>stage(c,s));const payload={selections:selections.map((s,i)=>({turnId:s.turnId,role:s.role,text:s.text,sourceId:staged[i].source.id})),context:input.context!==false};
   const requestKey=typeof input.requestKey==='string'&&input.requestKey.length<=100?input.requestKey:randomUUID();const existing=db.prepare('SELECT id,state FROM story_selection_jobs WHERE conversation=? AND request_key=?').get(c,requestKey);if(existing)return existing;
   const id=randomUUID();db.prepare('INSERT INTO story_selection_jobs(id,conversation,request_key,payload,state,created_at) VALUES (?,?,?,?,?,?)').run(id,c,requestKey,JSON.stringify(payload),'queued',now());return {id,state:'queued'};
  },
  nextJob(){return db.prepare("SELECT j.* FROM story_selection_jobs j JOIN conversations c ON c.id=j.conversation WHERE j.state='queued' AND c.deleted=0 ORDER BY j.created_at,j.rowid LIMIT 1").get();},
  jobStart(id){db.prepare("UPDATE story_selection_jobs SET state='running',started_at=?,finished_at=NULL,error='' WHERE id=? AND state='queued'").run(now(),id);},
  jobFinish(id,card,error){db.prepare('UPDATE story_selection_jobs SET state=?,card_id=?,error=?,finished_at=? WHERE id=?').run(error?'failed':'complete',card?.id||null,error?String(error).slice(0,250):'',now(),id);},
  retry(c,id){const job=db.prepare('SELECT * FROM story_selection_jobs WHERE id=? AND conversation=?').get(id,c);if(!job||!['failed','interrupted'].includes(job.state))fail('此任务无需重试。');if(JSON.parse(job.payload).selections.some(s=>!source(c,s.sourceId)))fail('原文已被修改，请重新选取。');db.prepare("UPDATE story_selection_jobs SET state='queued',error='',started_at=NULL,finished_at=NULL WHERE id=?").run(id);return {id,state:'queued'};},
  verifySelections(c,selections){for(const s of selections)if(!source(c,s.sourceId))fail('选区来源已经修改，请重新选择。');},
  export(){const live='conversation IN (SELECT id FROM conversations WHERE deleted=0)';return {lifecycle:db.prepare('SELECT * FROM story_card_lifecycle WHERE '+live).all(),lifecycleVersions:db.prepare('SELECT v.* FROM story_lifecycle_versions v JOIN story_cards c ON c.id=v.card_id WHERE c.'+live).all(),sceneMarks:db.prepare('SELECT * FROM story_scene_marks WHERE '+live).all(),selectionJobs:db.prepare('SELECT * FROM story_selection_jobs WHERE '+live).all()};}
 };
}
