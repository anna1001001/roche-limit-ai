import {uploadLimits} from '../public/upload-limits.js';
import {semanticQueryHash} from './memory-semantic.mjs';
import {embeddingFingerprint,rankFusion} from './memory-shadow.mjs';
import {createMemoryDiagnostics,sourceCoverage,coverageExcerpt,installRetrievalTraces,persistTrace,listTraces} from './memory-diagnostics.mjs';
import {renderedSelectionForms} from './selection-rendered.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
import {installMemoryIndex,indexedCards,identityKey,linkEntity,hasRetrievalQuery,mentionedEntities} from './memory-index.mjs';
// Recent turns scanned for people present or mentioned (spec 6.2 leaves the
// number to evaluation; stage1 default).
const entityTurns=2;
import {sceneRetrievalQuery} from './scene-retrieval.mjs';
import {memoryWords} from './memory-ranking.mjs';
import {createMemoryLifecycle} from './memory-lifecycle.mjs';
import {activeCommitments,commitmentHint} from './memory-commitments.mjs';
import {createMemoryAliases} from './memory-aliases.mjs';
import {createMemoryFeedback} from './memory-feedback.mjs';
import {resolvePolicy,memoryPolicies,livePolicy} from './memory-policy.mjs';
import {createMemoryKnowledge,secretNotice} from './memory-knowledge.mjs';
import {createMemoryMerge} from './memory-merge.mjs';
import {createPersonDossier} from './memory-person.mjs';
import {createEventGroups} from './memory-groups.mjs';
import {createMemoryConflicts} from './memory-conflicts.mjs';
import {createMemoryBurden} from './memory-burden.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const now=()=>new Date().toISOString();
const kinds=['canon','event','state','detail','plan','agreement','feeling'];
const fail=s=>{throw new ChatError(s);};
const text=(v,n)=>typeof v==='string'&&v.trim()&&v.length<=n?v.trim():fail('文字为空或超过长度限制。');
export function createStoryMemory(db){
 db.exec(`CREATE TABLE IF NOT EXISTS story_suppressed(conversation TEXT,body TEXT,PRIMARY KEY(conversation,body));
 CREATE TABLE IF NOT EXISTS story_settings(conversation TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 1);
 CREATE TABLE IF NOT EXISTS story_sources(id TEXT PRIMARY KEY,conversation TEXT NOT NULL,turn_id TEXT,role TEXT,body TEXT NOT NULL,fingerprint TEXT NOT NULL,valid INTEGER NOT NULL DEFAULT 1,processed INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,import_id TEXT,position INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS story_sources_scope ON story_sources(conversation,valid,processed);
 CREATE TABLE IF NOT EXISTS story_cards(id TEXT PRIMARY KEY,conversation TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,fact_key TEXT NOT NULL,status TEXT NOT NULL,locked INTEGER NOT NULL DEFAULT 0,reason TEXT NOT NULL DEFAULT '',revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,trashed_at TEXT);
 CREATE TABLE IF NOT EXISTS story_evidence(card_id TEXT NOT NULL REFERENCES story_cards(id) ON DELETE CASCADE,source_id TEXT NOT NULL REFERENCES story_sources(id),quote TEXT NOT NULL,PRIMARY KEY(card_id,source_id));
 CREATE TABLE IF NOT EXISTS story_versions(card_id TEXT NOT NULL REFERENCES story_cards(id) ON DELETE CASCADE,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,PRIMARY KEY(card_id,revision));
 CREATE TABLE IF NOT EXISTS story_imports(id TEXT PRIMARY KEY,conversation TEXT NOT NULL,name TEXT NOT NULL,body TEXT NOT NULL,fingerprint TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(conversation,fingerprint));
 CREATE TABLE IF NOT EXISTS story_runs(id TEXT PRIMARY KEY,conversation TEXT NOT NULL,state TEXT NOT NULL,source_ids TEXT NOT NULL,error TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS story_current_state(conversation TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL,source_id TEXT,quote TEXT NOT NULL DEFAULT '',source_position INTEGER NOT NULL DEFAULT 0,valid INTEGER NOT NULL DEFAULT 1,revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS story_current_state_versions(conversation TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,saved_at TEXT NOT NULL,PRIMARY KEY(conversation,revision));
 UPDATE story_runs SET state='interrupted',error='上次整理被中断，来源仍待处理' WHERE state='running';`);
 if(!db.prepare('PRAGMA table_info(story_sources)').all().some(c=>c.name==='position'))db.exec('ALTER TABLE story_sources ADD COLUMN position INTEGER NOT NULL DEFAULT 0');
 if(!db.prepare('PRAGMA table_info(story_cards)').all().some(c=>c.name==='trashed_at'))db.exec('ALTER TABLE story_cards ADD COLUMN trashed_at TEXT');
 installMemoryIndex(db);
 installRetrievalTraces(db);
 db.exec('CREATE TABLE IF NOT EXISTS story_source_retries(source_id TEXT PRIMARY KEY REFERENCES story_sources(id),failures INTEGER NOT NULL DEFAULT 0);');
 const lifecycle=createMemoryLifecycle(db),diagnostics=createMemoryDiagnostics(),aliases=createMemoryAliases(db),feedback=createMemoryFeedback(db);
 // Stage two (docs/memory-stage2-design.md). The two leads count as present in
 // every scene when they are registered people: the companion and the user.
 const protagonists=()=>{try{const p=JSON.parse(db.prepare('SELECT value FROM preferences WHERE id=1').get()?.value||'{}');return [p.companionName||'Claude',p.userName].filter(n=>typeof n==='string'&&n.trim()&&n!=='我');}catch{return [];}};
 const knowledge=createMemoryKnowledge(db,{protagonists,reconcile:c=>reconcile(c)});
 // Stage three, round one (docs/memory-stage3-design.md): duplicate merges and split-back.
 const merges=createMemoryMerge(db);
 // Stage three, round two: person dossiers (derived, read-only; ASTRA D35).
 const dossiers=createPersonDossier(db,{aliases,knowledge});
 // Stage three, round three: event groups (User confirms; neutral read hint, ASTRA D36).
 const groups=createEventGroups(db,{dossiers,knowledge,protagonists});
 // Stage three, round four: same-fact conflicts, User decides (docs/memory-stage3-design.md §5).
 const conflicts=createMemoryConflicts(db);
 // What the queues ask of User each week (decisions and time), local bookkeeping only.
 const burden=createMemoryBurden(db);
 // Weekly digest (docs/memory-stage3-design.md §6): local suggestions are refreshed for a
 // story whose cards changed, at most every twelve hours; the time of the last run lives in
 // memory only, so a restart refreshes each story once.
 const scanned=new Map(),cardToken=c=>JSON.stringify(db.prepare("SELECT coalesce(max(updated_at),'') at,count(*) n,coalesce(sum(revision),0) r FROM story_cards WHERE conversation=? AND status IN ('active','review')").get(c));
 const storiesWithMemory=()=>db.prepare("SELECT id,title FROM conversations WHERE deleted=0 AND EXISTS (SELECT 1 FROM story_cards c WHERE c.conversation=conversations.id AND c.status='active')").all();
 const scope=c=>{if(typeof c!=='string'||!db.prepare('SELECT id FROM conversations WHERE id=? AND deleted=0').get(c))fail('请选择有效的故事对话。');return c;};
 const card=(c,id)=>db.prepare('SELECT * FROM story_cards WHERE conversation=? AND id=?').get(scope(c),id);
 // Browser selections come from rendered text. Normalize compatibility forms and
 // invisible presentation characters before comparing them with stored Markdown,
 // while still requiring the selection to belong to one exact message revision.
 function normalizedSelectionText(value){
  return String(value).normalize('NFKC').replace(/[\u200B-\u200D\u2060\uFEFF]/gu,'').replace(/\p{Variation_Selector}/gu,'').replace(/\s+/gu,' ').trim();
 }
 const version=r=>db.prepare('INSERT OR IGNORE INTO story_versions VALUES (?,?,?)').run(r.id,r.revision,JSON.stringify(r));
 function change(r,patch){version(r);db.prepare('UPDATE story_cards SET kind=?,title=?,body=?,fact_key=?,status=?,locked=?,reason=?,trashed_at=?,revision=revision+1,updated_at=? WHERE id=?').run(patch.kind??r.kind,patch.title??r.title,patch.body??r.body,patch.fact_key??r.fact_key,patch.status??r.status,patch.locked??r.locked,patch.reason??r.reason,Object.hasOwn(patch,'trashed_at')?patch.trashed_at:r.trashed_at,now(),r.id);}
 function migrateCurrentState(c){
  if(!db.prepare('SELECT conversation FROM story_current_state WHERE conversation=?').get(c)){
   const latest=db.prepare("SELECT * FROM story_cards WHERE conversation=? AND fact_key='story.current_scene' AND status='active' ORDER BY updated_at DESC LIMIT 1").get(c);
   if(latest){const evidence=db.prepare('SELECT e.source_id,e.quote,s.position FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=? AND s.valid=1 ORDER BY s.position DESC LIMIT 1').get(latest.id);db.prepare('INSERT INTO story_current_state VALUES (?,?,?,?,?,?,?,?,?,?)').run(c,latest.title,latest.body,evidence?.source_id||null,evidence?.quote||'',evidence?.position||0,1,1,latest.created_at,latest.updated_at);}
  }
  for(const old of db.prepare("SELECT * FROM story_cards WHERE conversation=? AND fact_key='story.current_scene' AND status IN ('active','review')").all(c))change(old,{status:'superseded',reason:'已迁移到独立的当前剧情状态'});
 }
 function reconcile(c){
  scope(c);
  const initial=!db.prepare('SELECT conversation FROM story_settings WHERE conversation=?').get(c);
  const boundary=JSON.parse(db.prepare('SELECT persona_json FROM conversations WHERE id=?').get(c).persona_json||'{}').startSeq||0;
  const sync=db.prepare('SELECT boundary FROM story_sync WHERE conversation=?').get(c);
  if(!sync||sync.boundary!==boundary){
   db.prepare('INSERT OR IGNORE INTO story_dirty SELECT conversation_id,id FROM turns WHERE conversation_id=?').run(c);
   db.prepare('INSERT OR IGNORE INTO story_dirty SELECT conversation,turn_id FROM story_sources WHERE conversation=? AND turn_id IS NOT NULL').run(c);
  }
  const allTurns=db.prepare('SELECT t.* FROM turns t JOIN story_dirty d ON d.turn_id=t.id AND d.conversation=t.conversation_id WHERE d.conversation=?').all(c),byId=new Map(allTurns.map(t=>[t.id,t]));
  db.exec('SAVEPOINT memory_sync');try{
  for(const s of db.prepare('SELECT s.id,s.turn_id,s.role,s.fingerprint FROM story_sources s JOIN story_dirty d ON d.turn_id=s.turn_id AND d.conversation=s.conversation WHERE s.conversation=? AND s.valid=1').all(c)){
   const t=byId.get(s.turn_id);
   if(!t||t.seq<boundary||t.user_deleted||t[s.role+'_deleted']||hash(t[s.role+'_text']||'')!==s.fingerprint){
    db.prepare('UPDATE story_sources SET valid=0 WHERE id=?').run(s.id);
    for(const r of db.prepare("SELECT c.* FROM story_cards c JOIN story_evidence e ON e.card_id=c.id WHERE e.source_id=? AND c.status IN ('active','review')").all(s.id))change(r,{status:'invalid',reason:'来源消息已编辑、删除或重新生成'});
   }
  }
  const current=db.prepare('SELECT source_id FROM story_current_state WHERE conversation=? AND valid=1').get(c);if(current?.source_id&&!db.prepare('SELECT id FROM story_sources WHERE id=? AND valid=1').get(current.source_id))db.prepare('UPDATE story_current_state SET valid=0,updated_at=? WHERE conversation=?').run(now(),c);
  const turns=allTurns.filter(t=>t.seq>=boundary&&t.status==='complete');
  for(const t of turns)for(const role of ['user','assistant']){const full=t[role+'_text'];if(!full||t.user_deleted||t[role+'_deleted'])continue;const fp=hash(full);for(let offset=0;offset<full.length;offset+=6000){const body=full.slice(offset,offset+6500),id=hash(c+'|'+t.id+'|'+role+'|'+fp+'|'+offset);db.prepare('INSERT OR IGNORE INTO story_sources(id,conversation,turn_id,role,body,fingerprint,created_at,processed,position) VALUES (?,?,?,?,?,?,?,?,?)').run(id,c,t.id,role,body,fp,t.created_at,initial?1:0,t.seq*10000000+(role==='assistant'?5000000:0)+offset);}}
  if(initial)db.prepare('INSERT OR IGNORE INTO story_settings VALUES (?,1)').run(c);
  migrateCurrentState(c);
  db.prepare('INSERT INTO story_sync VALUES (?,?) ON CONFLICT(conversation) DO UPDATE SET boundary=excluded.boundary').run(c,boundary);
  db.prepare('DELETE FROM story_dirty WHERE conversation=?').run(c);
  db.exec('RELEASE memory_sync');
  }catch(e){db.exec('ROLLBACK TO memory_sync; RELEASE memory_sync');throw e;}
  lifecycle.reconcile(c);
  // A merged card that just lost a source is split back (stage three, D32).
  merges.sweep(c);
 }
 function list(c){reconcile(c);return db.prepare('SELECT * FROM story_cards WHERE conversation=? ORDER BY updated_at DESC,id').all(c).map(lifecycle.enrich);}
 function put(c,input,{automatic=false,allowed=[]}={}){
  scope(c);const kind=kinds.includes(input.kind)?input.kind:fail('记忆类型无效。'),title=text(input.title,100),body=text(input.body,1800);let key=text(input.key||title,120);
  if(key.startsWith('character.identity.'))key=identityKey(title);
  if(kind==='state'&&key==='story.current_scene')return setCurrentState(c,{...input,title,body},{automatic,allowed});
  if(automatic&&db.prepare('SELECT body FROM story_suppressed WHERE conversation=? AND body=?').get(c,body))return {skipped:true};
  if(automatic&&(['uncertain','retrospective'].some(k=>input[k]!==undefined&&typeof input[k]!=='boolean')))fail('记忆判断字段格式无效。');
  const evidence=Array.isArray(input.evidence)?input.evidence:[];if(evidence.length>16)fail('引用来源过多。');if(automatic&&!evidence.length)fail('自动记忆必须附上来源。');
  const checked=evidence.map(e=>{const s=db.prepare('SELECT * FROM story_sources WHERE id=? AND conversation=? AND valid=1').get(e.source,c);if(!s||(automatic&&!allowed.includes(s.id))||typeof e.quote!=='string'||!e.quote.trim()||e.quote.length>1800||!s.body.includes(e.quote))fail('记忆引用不属于本故事有效原文。');return {source:s.id,quote:e.quote};});
  reconcile(c);const same=db.prepare("SELECT * FROM story_cards WHERE conversation=? AND fact_key=? AND body=? AND status IN ('active','review') LIMIT 1").get(c,key,body);if(same)return {...same,duplicate:true};
  const conflict=Boolean(db.prepare("SELECT id FROM story_cards WHERE conversation=? AND status='active' AND fact_key=? LIMIT 1").get(c,key))||Boolean(key.startsWith('character.identity.')&&db.prepare("SELECT id FROM story_cards WHERE conversation=? AND status='active' AND fact_key LIKE ? LIMIT 1").get(c,key+'-%'));
  // An LLM's confidence is never permission to rewrite canon or existing facts.
  const identity=key.startsWith('character.identity.');
  const status=automatic&&(checked.some(e=>db.prepare('SELECT role FROM story_sources WHERE id=?').get(e.source)?.role==='import')||kind==='canon'||identity||conflict||input.uncertain===true||input.retrospective===true)?'review':automatic?'active':input.status==='review'?'review':'active';
  db.exec('SAVEPOINT memory_put');try{const id=randomUUID(),at=now();db.prepare('INSERT INTO story_cards(id,conversation,kind,title,body,fact_key,status,locked,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id,c,kind,title,body,key,status,!automatic&&kind==='canon'?1:0,status==='review'?(conflict?'与当前同类记忆冲突':'设定、推测或补述旧事待确认'):'',at,at);
  if(identity)linkEntity(db,c,id,title);
  for(const e of checked)db.prepare('INSERT OR IGNORE INTO story_evidence VALUES (?,?,?)').run(id,e.source,e.quote);
  lifecycle.register(card(c,id),input,automatic);
  if(input.timeline)lifecycle.applyTime(c,id,input.timeline,{allowed:automatic?allowed:null});
  const result=card(c,id);db.exec('RELEASE memory_put');return result;}catch(error){db.exec('ROLLBACK TO memory_put; RELEASE memory_put');throw error;}
 }
 function setCurrentState(c,input,{automatic=false,allowed=[]}={}){
  scope(c);const title=text(input.title,100),body=text(input.body,1800),evidence=Array.isArray(input.evidence)?input.evidence:[];
  if(automatic&&!evidence.length)fail('自动更新当前剧情必须附上来源。');
  const checked=evidence.map(e=>{const s=db.prepare('SELECT * FROM story_sources WHERE id=? AND conversation=? AND valid=1').get(e.source,c);if(!s||(automatic&&!allowed.includes(s.id))||typeof e.quote!=='string'||!e.quote.trim()||e.quote.length>1800||!s.body.includes(e.quote))fail('当前剧情引用不属于本故事有效原文。');return {source:s.id,quote:e.quote,position:s.position,role:s.role};});
  if(automatic&&(input.uncertain===true||input.retrospective===true||checked.some(e=>e.role==='import')))return {skipped:true};
  const previous=db.prepare('SELECT * FROM story_current_state WHERE conversation=?').get(c),latest=checked.sort((a,b)=>b.position-a.position)[0];
  if(previous&&latest&&latest.position<previous.source_position)return {...previous,skipped:true,stale:true};
  if(previous&&previous.body===body&&previous.title===title)return {...previous,duplicate:true};
  if(previous)db.prepare('INSERT OR REPLACE INTO story_current_state_versions VALUES (?,?,?,?)').run(c,previous.revision,JSON.stringify(previous),now());
  const at=now(),revision=(previous?.revision||0)+1;
  db.prepare(`INSERT INTO story_current_state(conversation,title,body,source_id,quote,source_position,valid,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(conversation) DO UPDATE SET title=excluded.title,body=excluded.body,source_id=excluded.source_id,quote=excluded.quote,source_position=excluded.source_position,valid=1,revision=excluded.revision,updated_at=excluded.updated_at`).run(c,title,body,latest?.source||null,latest?.quote||'',latest?.position||0,1,revision,previous?.created_at||at,at);
  const state=db.prepare('SELECT * FROM story_current_state WHERE conversation=?').get(c);lifecycle.scene(state);return state;
 }
 return {reconcile,list,put,lifecycle,aliases,feedback,knowledge,merges,dossiers,groups,conflicts,burden,
  cardStatus(c,id){return card(c,id)?.status??null;},
  diagnostics(c){scope(c);const boundary=JSON.parse(db.prepare('SELECT persona_json FROM conversations WHERE id=?').get(c).persona_json||'{}').startSeq||0;return {traces:listTraces(db,c,10),coverage:sourceCoverage(db,c,{boundary}),note:'候选或注入成功不证明模型正确使用；已整理不等于每个事实都有卡片。记录只含编号与版本，保留最近 1000 条或 60 天，随消息或故事删除一并清除。'};},
  checkpoint(c,ids){
   reconcile(c);if(!Array.isArray(ids)||!ids.length||ids.length>2000||new Set(ids).size!==ids.length)fail('整理检查点无效。');
   const sources=ids.map(id=>db.prepare('SELECT * FROM story_sources WHERE id=? AND conversation=? AND valid=1').get(id,c));
   if(sources.some(s=>!s))fail('整理期间原文已被修改，不能确认检查点。');
   db.exec('BEGIN IMMEDIATE');try{const id=this.begin(c,sources);for(const s of sources)db.prepare('UPDATE story_sources SET processed=1 WHERE id=?').run(s.id);db.prepare("UPDATE story_runs SET state='complete',updated_at=? WHERE id=?").run(now(),id);db.exec('COMMIT');return {processed:sources.length};}catch(e){db.exec('ROLLBACK');throw e;}
  },
  backfill(c){reconcile(c);db.prepare('UPDATE story_sources SET processed=0 WHERE conversation=? AND valid=1').run(c);},
  captureUser(c,id){reconcile(c);const t=db.prepare('SELECT * FROM turns WHERE id=? AND conversation_id=? AND user_deleted=0').get(id,scope(c));if(!t?.user_text)fail('当前消息不可作为来源。');const fp=hash(t.user_text),sid=hash(c+'|'+id+'|user|'+fp+'|explicit');db.prepare('INSERT OR IGNORE INTO story_sources(id,conversation,turn_id,role,body,fingerprint,created_at,processed) VALUES (?,?,?,?,?,?,?,1)').run(sid,c,id,'user',t.user_text,fp,t.created_at);return sid;},
  stageSelection(c,input){
   reconcile(c);const role=input?.role,turn=db.prepare('SELECT * FROM turns WHERE id=? AND conversation_id=?').get(input?.turnId,scope(c));
   if(!turn||!['user','assistant'].includes(role)||turn[role+'_deleted'])fail('选中的消息已经失效。');
   if(input.revision!==undefined&&input.revision!==turn.revision)fail('消息已修改，请重新选择。');
   const selected=text(input.text,1800),full=turn[role+'_text']||'';
   if(!full.includes(selected)){
    const needle=normalizedSelectionText(selected),haystack=normalizedSelectionText(full);
    if(!needle||![haystack,...(role==='assistant'?renderedSelectionForms(full).map(normalizedSelectionText):[])].some(h=>h.includes(needle)))fail('选中文字与当前消息不一致，请刷新后重新选择。');
    // Rendering can change whitespace, compatibility characters and emoji
    // presentation. The explicit source still stores the user's exact rendered
    // selection and remains revision-bound by the complete-message fingerprint.
   }
   const fp=hash(full),sid=hash(c+'|'+turn.id+'|'+role+'|'+fp+'|manual-selection|'+hash(selected));
   db.prepare('INSERT OR IGNORE INTO story_sources(id,conversation,turn_id,role,body,fingerprint,created_at,processed,position) VALUES (?,?,?,?,?,?,?,1,?)').run(sid,c,turn.id,role,selected,fp,turn.created_at,turn.seq*10000000+(role==='assistant'?5000000:0)+Math.max(0,full.indexOf(selected)));
   return {source:db.prepare('SELECT * FROM story_sources WHERE id=?').get(sid),turn};
  },
  enqueueSelection(c,input){scope(c);return lifecycle.enqueue(c,input,this.stageSelection);},
  finishSelection(c,input,jobId){reconcile(c);db.exec('SAVEPOINT result_memory');try{const {timeline,...candidate}=input;const result=put(c,candidate);if(timeline)lifecycle.applyTime(c,result.id,timeline,{allowed:candidate.evidence.map(e=>e.source),optionalDates:true});lifecycle.cool(c);if(jobId)lifecycle.jobFinish(jobId,result);db.exec('RELEASE result_memory');return result;}catch(e){db.exec('ROLLBACK TO result_memory; RELEASE result_memory');throw e;}},
  selectionContext(c,turnId){scope(c);const t=db.prepare('SELECT seq FROM turns WHERE id=? AND conversation_id=?').get(turnId,c);if(!t)fail('消息不存在。');const boundary=JSON.parse(db.prepare('SELECT persona_json FROM conversations WHERE id=?').get(c).persona_json||'{}').startSeq||0;return db.prepare('SELECT id,revision,seq,user_text,assistant_text,user_deleted,assistant_deleted FROM turns WHERE conversation_id=? AND seq>=? AND seq BETWEEN ? AND ? ORDER BY seq LIMIT 5').all(c,boundary,t.seq-2,t.seq+2).map(t=>({...t,user_text:t.user_deleted?'':t.user_text.slice(0,3600),assistant_text:t.assistant_deleted?'':t.assistant_text.slice(0,3600)}));},
  export(){for(const c of db.prepare('SELECT id FROM conversations WHERE deleted=0').all())reconcile(c.id);return {...lifecycle.export(),entities:db.prepare('SELECT * FROM story_entities WHERE conversation IN (SELECT id FROM conversations WHERE deleted=0)').all(),entityAliases:db.prepare('SELECT * FROM story_entity_aliases WHERE conversation IN (SELECT id FROM conversations WHERE deleted=0)').all(),cardEntities:db.prepare('SELECT e.* FROM story_card_entities e JOIN story_cards c ON c.id=e.card_id JOIN conversations v ON v.id=c.conversation WHERE v.deleted=0').all(),cards:db.prepare('SELECT * FROM story_cards WHERE conversation IN (SELECT id FROM conversations WHERE deleted=0)').all(),currentStates:db.prepare('SELECT * FROM story_current_state WHERE conversation IN (SELECT id FROM conversations WHERE deleted=0)').all(),currentStateVersions:db.prepare('SELECT * FROM story_current_state_versions WHERE conversation IN (SELECT id FROM conversations WHERE deleted=0)').all(),sources:db.prepare('SELECT * FROM story_sources WHERE valid=1 AND conversation IN (SELECT id FROM conversations WHERE deleted=0)').all(),evidence:db.prepare('SELECT e.* FROM story_evidence e JOIN story_cards c ON c.id=e.card_id JOIN conversations v ON v.id=c.conversation WHERE v.deleted=0').all(),versions:db.prepare('SELECT e.* FROM story_versions e JOIN story_cards c ON c.id=e.card_id JOIN conversations v ON v.id=c.conversation WHERE v.deleted=0').all(),imports:db.prepare('SELECT * FROM story_imports WHERE conversation IN (SELECT id FROM conversations WHERE deleted=0)').all(),knowledge:knowledge.export()};},
  updateToken(){const cards=db.prepare("SELECT coalesce(max(updated_at),'') at,count(*) n FROM story_cards WHERE status IN ('active','review')").get(),state=db.prepare("SELECT coalesce(max(updated_at),'') at,count(*) n FROM story_current_state WHERE valid=1").get();return {at:[cards.at,state.at].sort().at(-1),n:cards.n+state.n};},
  placePhone(c,id){lifecycle.placePhone(c,id);},
  version(c){reconcile(c);const cards=db.prepare("SELECT coalesce(max(updated_at),'') at,count(*) n,sum(revision) revisions FROM story_cards WHERE conversation=? AND status IN ('active','review')").get(c),state=db.prepare("SELECT coalesce(updated_at,'') at,coalesce(revision,0) revision FROM story_current_state WHERE conversation=? AND valid=1").get(c)||{at:'',revision:0};return JSON.stringify({at:[cards.at,state.at].sort().at(-1),n:cards.n||0,revisions:cards.revisions||0,state:state.revision,lifecycle:lifecycle.version(c)});},
  currentState(c){reconcile(c);return db.prepare('SELECT * FROM story_current_state WHERE conversation=?').get(c)||null;},
  editCurrentState(c,input){scope(c);const state=db.prepare('SELECT * FROM story_current_state WHERE conversation=?').get(c);if(!state||state.revision!==input.revision)fail('当前剧情已变化，请刷新后重试。');if(input.action==='state-edit')return setCurrentState(c,{title:input.title,body:input.body});if(input.action==='state-restore'){const saved=db.prepare('SELECT snapshot FROM story_current_state_versions WHERE conversation=? AND revision=?').get(c,input.version);if(!saved)fail('这个当前剧情版本不存在。');const old=JSON.parse(saved.snapshot);if(old.source_id&&!db.prepare('SELECT id FROM story_sources WHERE id=? AND valid=1').get(old.source_id))fail('这个版本的原始消息已经失效。');return setCurrentState(c,{title:old.title,body:old.body,evidence:old.source_id?[{source:old.source_id,quote:old.quote}]:[]});}fail('未知当前剧情操作。');},
  status(c){const cards=list(c),pending=db.prepare('SELECT COUNT(*) n,max(created_at) newest FROM story_sources WHERE conversation=? AND valid=1 AND processed=0').get(c),currentState=db.prepare('SELECT * FROM story_current_state WHERE conversation=?').get(c)||null,stateVersions=db.prepare('SELECT revision,snapshot,saved_at FROM story_current_state_versions WHERE conversation=? ORDER BY revision DESC LIMIT 20').all(c).map(v=>({...v,snapshot:JSON.parse(v.snapshot)}));return {cards,currentState,stateVersions,timeline:lifecycle.timeline(c,cards),recent:lifecycle.recent(c),plans:lifecycle.plans(c,100),pausedSources:db.prepare('SELECT count(*) n FROM story_sources s JOIN story_source_retries r ON r.source_id=s.id WHERE s.conversation=? AND s.valid=1 AND s.processed=0 AND r.failures>=3').get(c).n,enabled:db.prepare('SELECT enabled FROM story_settings WHERE conversation=?').get(c)?.enabled!==0,pending:pending.n,pendingNewestAt:pending.newest,runs:db.prepare('SELECT * FROM story_runs WHERE conversation=? ORDER BY created_at DESC LIMIT 8').all(c),imports:db.prepare('SELECT id,name,status,created_at,length(body) characters FROM story_imports WHERE conversation=? ORDER BY created_at DESC').all(c),
   aliases:aliases.list(c).map(s=>({id:s.id,canonical:s.canonical,state:s.state,revision:s.revision,valid:s.valid,effective:s.effective,terms:s.terms,quotes:s.evidence.map(e=>e.quote),createdAt:s.created_at,updatedAt:s.updated_at})),
   feedback:feedback.list(c),
   // Shown on the Memory page once live reads use it or this story has stage-two data.
   merges:merges.overview(c),persons:dossiers.people(c),groups:groups.overview(c),conflicts:conflicts.groups(c),burden:burden.weeks(8),knowledge:knowledge.overview(c,{synced:true,show:memoryPolicies[livePolicy].knowledge||memoryPolicies[livePolicy].knowledgeProposals})};},
  // What waits for User, per story: possible duplicates, conflicts and event group
  // suggestions. Local counts only; nothing here calls a model.
  digest(){
   const stories=storiesWithMemory().map(s=>{const counts={duplicates:merges.overview(s.id).candidates.filter(x=>x.state==='open').length,conflicts:conflicts.open(s.id),groupSuggestions:groups.overview(s.id).suggestions.length};
    return {conversation:s.id,title:s.title,...counts,total:counts.duplicates+counts.conflicts+counts.groupSuggestions};}).filter(s=>s.total).sort((a,b)=>b.total-a.total);
   return {stories,total:stories.reduce((t,s)=>t+s.total,0),burden:burden.weeks(1)[0]};
  },
  staleSuggestions(){return storiesWithMemory().map(s=>s.id).filter(c=>{const last=scanned.get(c);return !last||(last.token!==cardToken(c)&&Date.now()-last.at>=12*3600000);});},
  // In two parts so the server is never held for both at once; the story counts as refreshed after the second.
  refreshSuggestions(c,part='all'){scope(c);reconcile(c);if(part!=='groups')merges.detect(c);if(part!=='merges'){groups.suggest(c);scanned.set(c,{token:cardToken(c),at:Date.now()});}},
  enable(c,value){scope(c);if(typeof value!=='boolean')fail('开关无效。');db.prepare('INSERT INTO story_settings VALUES (?,?) ON CONFLICT(conversation) DO UPDATE SET enabled=excluded.enabled').run(c,value?1:0);},
  reclassify(c,input){reconcile(c);const r=card(c,input.id);if(!r||r.revision!==input.revision)fail('记忆已变化，请刷新后重试。');if(!['plan','agreement'].includes(r.kind)||!['plan','agreement'].includes(input.kind))fail('只能在计划与约定之间更正分类。');if(r.kind===input.kind)return r;db.exec('SAVEPOINT memory_reclassify');try{change(r,{kind:input.kind});lifecycle.reclassify(c,r.id,input.kind);db.exec('RELEASE memory_reclassify');return lifecycle.enrich(card(c,r.id));}catch(e){db.exec('ROLLBACK TO memory_reclassify; RELEASE memory_reclassify');throw e;}},
  edit(c,input){reconcile(c);const r=card(c,input.id);if(!r||r.revision!==input.revision)fail('记忆已变化，请刷新后重试。');if(input.action==='delete'){if(r.status==='trashed')fail('记忆已在回收站。');db.prepare('INSERT OR IGNORE INTO story_suppressed VALUES (?,?)').run(c,r.body);change(r,{status:'trashed',reason:'已移入回收站',trashed_at:now()});return;}
   if(input.action==='purge'){if(r.status!=='trashed')fail('请先将记忆移入回收站。');db.prepare('INSERT OR IGNORE INTO story_suppressed VALUES (?,?)').run(c,r.body);db.prepare('DELETE FROM story_cards WHERE id=?').run(r.id);return;}
   if(input.action==='restore'){if(r.status!=='trashed')fail('记忆不在回收站。');const saved=db.prepare('SELECT snapshot FROM story_versions WHERE card_id=? ORDER BY revision DESC LIMIT 1').get(r.id);const previous=saved?JSON.parse(saved.snapshot):null;let status=previous?.status||'archived',reason=previous?.reason||'';const invalid=db.prepare('SELECT 1 FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=? AND s.valid=0').get(r.id);if(invalid){status='invalid';reason='来源消息已编辑、删除或重新生成';}if(['active','review'].includes(status))db.prepare('DELETE FROM story_suppressed WHERE conversation=? AND body=?').run(c,r.body);change(r,{status,reason,locked:previous?.locked??r.locked,trashed_at:null});return;}
   if(r.status==='trashed')fail('请先从回收站恢复这张记忆。');
   if(input.action==='approve'){if(r.status==='invalid'||db.prepare('SELECT 1 FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=? AND s.valid=0').get(r.id))fail('来源已失效，请独立新建你确认的设定。');db.exec('BEGIN IMMEDIATE');try{for(const old of list(c).filter(x=>x.id!==r.id&&x.status==='active'&&(x.fact_key===r.fact_key||(r.fact_key.startsWith('character.identity.')&&db.prepare('SELECT 1 FROM story_card_entities a JOIN story_card_entities b ON a.entity_id=b.entity_id WHERE a.card_id=? AND b.card_id=?').get(r.id,x.id)))))change(old,{status:'superseded',reason:'由用户确认的新版本替代'});change(r,{status:'active',locked:r.kind==='canon'?1:r.locked,reason:''});db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return;}
   if(['complete-plan','cancel-plan'].includes(input.action)){lifecycle.transition(c,{id:r.id,status:input.action==='complete-plan'?'completed':'cancelled',summary:input.action==='complete-plan'?'用户已确认此计划完成。':'用户已确认此计划取消，不能当作已完成。'});return;}
   if(input.action==='archive'){db.prepare('INSERT OR IGNORE INTO story_suppressed VALUES (?,?)').run(c,r.body);change(r,{status:'archived',reason:'用户撤销，不再提供给模型'});return;}
   if(input.action==='edit'){const body=text(input.body,1800),title=text(input.title,100);db.exec('SAVEPOINT memory_edit');try{if(r.fact_key.startsWith('character.identity.'))linkEntity(db,c,r.id,title);change(r,{body,title});db.exec('RELEASE memory_edit');}catch(e){db.exec('ROLLBACK TO memory_edit; RELEASE memory_edit');throw e;}return;}fail('未知操作。');},
  evidence(c,id){const r=card(c,id);if(!r)fail('记忆不存在。');return {card:lifecycle.enrich(r),lifecycleVersions:lifecycle.history(c,id),sources:db.prepare('SELECT s.*,e.quote FROM story_sources s JOIN story_evidence e ON s.id=e.source_id WHERE e.card_id=? AND s.conversation=?').all(id,c),versions:db.prepare('SELECT * FROM story_versions WHERE card_id=? ORDER BY revision DESC').all(id)};},
  recallGroup(c,id,{offset=0,cut=null}={}){
   reconcile(c);if(!Number.isInteger(offset)||offset<0)fail('事件组页码无效。');
   const g=groups.readable(c,id,{cut}),rows=g.members.slice(offset),records=[];
   const result={groupId:g.id,title:g.title,records,total:g.members.length,nextOffset:null,note:'这些是独立记录；同组不代表同一次事件、发生次数或角色知情。按记录和原文核对，场外内容仍遵守角色视角边界。'};
   for(const m of rows){const r=card(c,m.id),record={id:r.id,kind:r.kind,title:r.title,body:r.body,...lifecycle.describe(r)};
    if(records.length>=8||JSON.stringify({...result,records:[...records,record]}).length>8800)break;
    records.push(record);
   }
   result.nextOffset=offset+records.length<g.members.length?offset+records.length:null;return result;
  },
  recall(c,q='',limit=8,{includeCold=true,onCandidates,policy}={}){reconcile(c);const secrets=policy&&resolvePolicy(policy).knowledge?knowledge.secretCards(c):null;return (q?indexedCards(db,c,q,80,{includeCold,onCandidates}):db.prepare("SELECT * FROM story_cards WHERE conversation=? AND status='active' ORDER BY updated_at DESC LIMIT 12").all(c)).filter(r=>includeCold||lifecycle.enrich(r).lifecycle?.activity!=='cold').slice(0,Math.min(limit,12)).map(r=>({...r,...lifecycle.describe(r),...(secrets?.has(r.id)?{secret:secretNotice}:{})}));},
  // directory switch (stage four, S4-4): a query also finds scenes by the titles of the
  // memories in them; titles only, to locate, never to answer. Under a secret-aware policy
  // (directory or knowledge on) secret cards are left out before grouping, so search,
  // scene expansion, counts and fallback scene titles all see the same cards (ASTRA D01).
  // cut: the evaluation runner's story cut (only cards written and scenes marked before it);
  // ids: the runner also wants every match with card IDs, never titles.
  timeline(c,{page,query='',scene_id}={},{directory=false,hideSecrets=directory,cut=null,ids=false}={}){const hidden=hideSecrets?knowledge.secretCards(c):null,cards=list(c).filter(r=>r.status==='active'&&!hidden?.has(r.id)&&(cut==null||knowledge.cardWrittenBefore(r.id,cut))),data=lifecycle.timeline(c,cards,{cut}),groups=data.groups;if(typeof query!=='string'||query.length>80)fail('时间线关键词无效。');if(page!==undefined&&(!Number.isInteger(page)||page<0))fail('时间线页码无效。');const lower=x=>String(x??'').normalize('NFKC').toLowerCase(),wanted=lower(query),titleOf=new Map(cards.map(r=>[r.id,r.title]));
   const insideIds=g=>directory&&wanted?g.card_ids.filter(id=>titleOf.has(id)&&lower(titleOf.get(id)).includes(wanted)):[];
   const matches=groups.map((g,i)=>{const hit=insideIds(g);return {...g,sequence:i+1,matchedIds:hit,matchedMemories:hit.map(id=>titleOf.get(id))};}).filter(g=>!query||lower(g.title).includes(wanted)||g.matchedMemories.length),totalPages=Math.max(1,Math.ceil(matches.length/20)),selectedPage=Math.min(page??totalPages-1,totalPages-1);if(scene_id){const group=groups.find(g=>g.id===scene_id);if(!group)fail('本故事没有这个有效时间线片段。');return {scene:{id:group.id,title:group.title,startOrder:group.position},memories:cards.filter(r=>group.card_ids.includes(r.id)).slice(0,12).map(r=>({id:r.id,title:r.title,activity:r.lifecycle.activity,...lifecycle.describe(r)})),hasMore:group.card_ids.length>12,note:'这是记忆目录；要核对完整内容请用 recall_memory 按标题检索。往事提及位置不等于事件发生时间。'};}return {order:'按原文与已确认的剧情位置，从早到晚；顺序数字不是日期，也不是经过的天数',page:selectedPage,totalPages,totalStages:groups.length,matchedStages:matches.length,currentPosition:data.currentPosition,scenes:matches.slice(selectedPage*20,selectedPage*20+20).map(g=>({id:g.id,sequence:g.sequence,title:g.title,startOrder:g.position,memoryCount:g.card_ids.length,mentionsOfEarlierEvents:g.mention_ids.length,...(g.matchedMemories.length?{matchedMemories:g.matchedMemories.slice(0,3)}:{})})),previousPage:selectedPage>0?selectedPage-1:null,nextPage:selectedPage+1<totalPages?selectedPage+1:null,...(ids?{allMatches:matches.map(g=>({sceneId:g.id,sequence:g.sequence,byTitle:Boolean(wanted)&&lower(g.title).includes(wanted),matchedMemoryIds:g.matchedIds,memoryIds:g.card_ids}))}:{}),note:'仅含本故事已生效记忆。未确认或失效卡不提供；此目录不会推进剧情。可传 scene_id 查看该片段的记忆目录。'+(directory?'目录只用于定位：标题不是事实，内容以 recall_memory 查到的记录与原文为准。':'')};},
  writingPool(c){
   reconcile(c);scope(c);
   return db.prepare(`SELECT c.id,c.kind,c.title,c.body,min(s.position) source_position
    FROM story_cards c LEFT JOIN story_evidence e ON e.card_id=c.id LEFT JOIN story_sources s ON s.id=e.source_id AND s.valid=1
    WHERE c.conversation=? AND c.status='active' AND c.kind IN ('event','feeling','detail','canon')
      AND c.fact_key NOT LIKE 'character.identity.%'
    GROUP BY c.id ORDER BY coalesce(min(s.position),9223372036854775807),c.created_at,c.id`).all(c);
  },
  writingSeeds(c,offset=0,limit=6,preferOlder=false){
   offset=Math.max(0,Math.trunc(Number(offset)||0));limit=Math.max(1,Math.min(8,Math.trunc(Number(limit)||6)));
   let rows=this.writingPool(c);
   // Source order, not edit time: late corrections to old memories stay old.
   if(preferOlder&&rows.length>8)rows=rows.slice(0,Math.ceil(rows.length*0.75));
   if(!rows.length)return [];
   const count=Math.min(limit,rows.length),step=rows.length/count,start=offset%rows.length,seen=new Set(),result=[];
   for(let i=0;i<count;i++){
    let index=Math.floor(start+i*step)%rows.length;
    while(seen.has(index))index=(index+1)%rows.length;
    seen.add(index);const row=rows[index];
    result.push({id:row.id,type:row.kind,title:row.title,excerpt:row.body.slice(0,260)});
   }
   return result;
  },
  original(c,q){reconcile(c);const needle=text(q,100),fts=needle.length>=3;
   return db.prepare(fts?'SELECT s.id,s.role,substr(s.body,max(1,instr(lower(s.body),lower(?))-600),3500) body,s.created_at FROM story_sources_search JOIN story_sources s ON s.rowid=story_sources_search.rowid WHERE story_sources_search MATCH ? AND s.conversation=? AND s.valid=1 ORDER BY rank LIMIT 6':'SELECT id,role,substr(body,max(1,instr(lower(body),lower(?))-600),3500) body,created_at FROM story_sources WHERE instr(lower(body),lower(?))>0 AND conversation=? AND valid=1 ORDER BY created_at DESC LIMIT 6').all(needle,fts?'"'+needle.replaceAll('"','""')+'"':needle,c);},
  // The query context() actually retrieves with. Shared with the evaluation
  // runner so its probe uses the same text; sceneTail is runner-only (no turn).
  // entities (spec 6.2): registered people named in the bookmark or the last
  // entityTurns turns join the scene query, so "她呢？" still finds them.
  // aliases (spec 3.1): aliases User stated expand her words by one hop; the
  // same recent text only settles which set an ambiguous description means.
  // participants (stage two): the people the user names this turn also bring
  // the cards they are linked to by role (ASTRA P-NAME); their names are query
  // words already, so only those links are added.
  // cut (evaluation only): a story position; the bookmark and alias statements after it are not used.
  retrievalQuery(c,q,{sceneTurnId,sceneTail,entities=false,aliases:useAliases=false,participants=false,cut=null}={}){
   const state=db.prepare('SELECT * FROM story_current_state WHERE conversation=? AND valid=1').get(c);
   const boundary=JSON.parse(db.prepare('SELECT persona_json FROM conversations WHERE id=?').get(c)?.persona_json||'{}').startSeq||0;
   const scene=state&&(!boundary||state.source_position>=boundary*10000000)&&(cut==null||state.source_position<cut)?state:null;
   const expand=texts=>useAliases&&typeof q==='string'?aliases.expand(c,q,[...texts,scene?.title,scene?.body],{cut}):null;
   if(!sceneTurnId&&!sceneTail)return {query:q,path:'query-only',aliases:expand([])};
   // Names the user just typed are already query words; hints add the others.
   const hints=texts=>entities?mentionedEntities(db,c,[...texts,scene?.title,scene?.body],{exclude:q}):null;
   const named=entities&&participants&&typeof q==='string'?mentionedEntities(db,c,[q]):[],withNamed=query=>named.length?{...query,named}:query;
   if(!sceneTurnId)return {query:withNamed(sceneRetrievalQuery(q,sceneTail,scene,hints([sceneTail]))),path:'query-tail',aliases:expand([sceneTail])};
   const turn=db.prepare('SELECT seq,proactive,user_deleted FROM turns WHERE id=? AND conversation_id=? AND seq>=?').get(sceneTurnId,c,boundary);
   if(!turn||turn.proactive||turn.user_deleted)return {query:'',path:'scene-turn-unavailable',aliases:null};
   const previous=db.prepare("SELECT assistant_text FROM turns WHERE conversation_id=? AND seq<? AND seq>=? AND status='complete' AND user_deleted=0 AND assistant_deleted=0 AND proactive=0 AND trim(assistant_text)<>'' ORDER BY seq DESC LIMIT 1").get(c,turn.seq,boundary);
   const recentTurns=entities||useAliases?db.prepare("SELECT CASE WHEN assistant_deleted=0 THEN assistant_text END reply,CASE WHEN user_deleted=0 THEN user_text END said FROM turns WHERE conversation_id=? AND seq<? AND seq>=? AND status='complete' AND proactive=0 ORDER BY seq DESC LIMIT ?").all(c,turn.seq,boundary,entityTurns).flatMap(t=>[t.reply,t.said]):[];
   return {query:withNamed(sceneRetrievalQuery(q,previous?.assistant_text,scene,hints(recentTurns))),path:'scene-turn',aliases:expand(recentTurns)};
  },
  // Texts that name the people present or mentioned this turn (spec 6.2), most
  // recent first: the user's words, the last entityTurns turns, the bookmark.
  presentTexts(c,q,{sceneTurnId,sceneTail}={}){
   const state=db.prepare('SELECT * FROM story_current_state WHERE conversation=? AND valid=1').get(c);
   const boundary=JSON.parse(db.prepare('SELECT persona_json FROM conversations WHERE id=?').get(c)?.persona_json||'{}').startSeq||0;
   const scene=state&&(!boundary||state.source_position>=boundary*10000000)?state:null;
   const turn=sceneTurnId?db.prepare('SELECT seq FROM turns WHERE id=? AND conversation_id=? AND seq>=?').get(sceneTurnId,c,boundary):null;
   const recent=turn?db.prepare("SELECT CASE WHEN assistant_deleted=0 THEN assistant_text END reply,CASE WHEN user_deleted=0 THEN user_text END said FROM turns WHERE conversation_id=? AND seq<? AND seq>=? AND status='complete' AND proactive=0 ORDER BY seq DESC LIMIT ?").all(c,turn.seq,boundary,entityTurns).flatMap(t=>[t.reply,t.said]):[];
   return [typeof q==='string'?q:'',...recent,sceneTail,scene?.title,scene?.body].filter(x=>typeof x==='string'&&x);
  },
  context(c,q,{sceneTurnId,sceneTail,onTrace,record=true,retrievalOverride,semantic,policy='baseline',asOf=null,eventContinuity=false,recentUserText=''}={}){
   // One switch per stage-one feature (server/memory-policy.mjs); baseline = 1849c86.
   const P=resolvePolicy(policy);
   // asOf {turnSeq} (evaluation runner only): memory as it could have been at the end of that
   // turn. A card counts only when every valid quote behind it comes before the cut; the scene
   // bookmark only when its source does; story progress is left out; never recorded.
   const cut=asOf==null?null:Number.isInteger(asOf.turnSeq)&&asOf.turnSeq>=0?(asOf.turnSeq+1)*10000000:fail('asOf.turnSeq 必须是非负整数。');if(cut!=null)record=false;
   const visible=r=>cut==null||knowledge.cardWrittenBefore(r.id,cut);
   const rawQuery=q;reconcile(c);let state=db.prepare('SELECT * FROM story_current_state WHERE conversation=? AND valid=1').get(c);if(state&&cut!=null&&state.source_position>=cut)state=null;
   if(cut!=null&&sceneTurnId&&(db.prepare('SELECT seq FROM turns WHERE id=?').get(sceneTurnId)?.seq??-1)>asOf.turnSeq)fail('场景轮在剧情截点之后。');
   const built=this.retrievalQuery(c,q,{sceneTurnId,sceneTail,entities:P.entities,aliases:P.aliases,participants:P.participants,cut});q=built.query;
   if(eventContinuity&&recentUserText)q={...(typeof q==='object'?q:{}),kind:'scene-retrieval',user:rawQuery,scene:String(recentUserText).slice(-1200),assistant:''};
   const queried=hasRetrievalQuery(q,{db,conversation:c});
   const core=db.prepare("SELECT c.*,m.salience AS core_salience,m.activity AS core_activity FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id WHERE c.conversation=? AND c.status='active' AND m.activity<>'cold' AND (c.kind<>'agreement' OR m.agreement_status<>'ended') AND (c.kind='canon' OR m.activity='pinned') ORDER BY CASE WHEN c.kind='canon' AND c.locked=1 AND m.salience='core' AND m.activity='pinned' THEN 0 WHEN m.activity='pinned' THEN 1 ELSE 2 END,c.locked DESC,m.updated_at DESC LIMIT 32").all(c);
   // stableCore switch (stage four, S4-1): the same core every turn, in an order that edits
   // and this turn's question do not change: tier, then what User marked (core salience,
   // priority, lock); the creation time only breaks ties and says nothing about importance.
   if(P.stableCore){const tier=r=>r.kind==='canon'&&r.locked===1&&r.core_salience==='core'&&r.core_activity==='pinned'?0:r.core_activity==='pinned'?1:2,weight=r=>r.core_salience==='core'?0:r.core_salience==='lasting'?1:2;
    core.splice(0,core.length,...db.prepare("SELECT c.*,m.salience AS core_salience,m.activity AS core_activity,m.priority AS core_priority FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id WHERE c.conversation=? AND c.status='active' AND m.activity<>'cold' AND (c.kind<>'agreement' OR m.agreement_status<>'ended') AND (c.kind='canon' OR m.activity='pinned')").all(c)
     .sort((a,b)=>tier(a)-tier(b)||weight(a)-weight(b)||(b.core_priority||0)-(a.core_priority||0)||b.locked-a.locked||a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id)).slice(0,32));}
   const recent=db.prepare("SELECT * FROM story_cards WHERE conversation=? AND status='active' AND kind='event' ORDER BY updated_at DESC LIMIT 3").all(c);
   const scene=state?{id:'current-state',kind:'state',fact_key:'story.current_scene',locked:0,title:state.title,body:state.body}:null;
   const trace={turnId:sceneTurnId||null,policy:P.name,candidates:[],decisions:[],budget:9000};
   // Candidates found in the text vs the people the ranking actually used.
   if(P.entities){trace.entityCandidates=q?.entities?.length||0;trace.entities=[];}
   // The reply version this retrieval serves; feedback binds to it (ASTRA F1).
   if(sceneTurnId){const v=db.prepare('SELECT * FROM turns WHERE id=?').get(sceneTurnId);if(v){trace.turnRevision=v.revision;trace.attempt=v.generation_attempt||0;}}
   // Alias sets used this turn (IDs and the active-set version only).
   const storyAliases=built.aliases?.groups?.length?built.aliases:null;
   if(P.aliases)trace.aliases={version:built.aliases?.version??null,weights:built.aliases?.weights??null,groups:(storyAliases?.groups||[]).map(g=>g.id),ambiguous:built.aliases?.ambiguous||0};
   const output=[],seen=new Set();let size=2;
   // Knowledge switch (stage two): delivered secret cards say who may use them.
   const secrets=P.knowledge?knowledge.secretCards(c):null;
   const render=r=>({id:r.id,type:r.kind,key:r.fact_key,locked:Boolean(r.locked),title:r.title,text:r.body,...lifecycle.describe(r),...(secrets?.has(r.id)?{secret:secretNotice}:{})}),costOf=r=>JSON.stringify(render(r)).length+1;
   const add=(rows,budget,stage='fallback')=>{let used=0;for(const r of rows){if(seen.has(r.id))continue;if(!visible(r)){trace.decisions.push({id:r.id,revision:r.revision||null,stage,cost:0,reason:'after_as_of'});continue;}const item=render(r),cost=JSON.stringify(item).length+1;const reason=used+cost>budget?'stage_budget':size+cost>9000?'total_budget':'included';trace.decisions.push({id:r.id,revision:r.revision||null,stage,cost,reason});if(reason!=='included')continue;output.push(item);seen.add(r.id);used+=cost;size+=cost;}};
   // The total includes JSON metadata. Archived plans/state do not become current facts.
   // Participants switch (stage two): a person hint also finds the cards that person is linked to.
   const participants=P.participants&&P.entities?knowledge.participantCards(c,{cut}):null;
   let relevant=queried?indexedCards(db,c,q,80,{includeCold:P.cold,onCandidates:rows=>trace.candidates=rows,onEntities:ids=>trace.entities=ids,storyAliases,participants}).map(r=>({...r,...lifecycle.describe(r)})):[];
   // Cold only lowers the prior: each cold card yields four places, order otherwise kept.
   const demote=rows=>P.cold?rows.map((r,i)=>[r,i+(r.memoryActivity==='cold'?4:0)]).sort((a,b)=>a[1]-b[1]).map(([r])=>r):rows;
   relevant=demote(relevant);const plans=lifecycle.plans(c,12,{confirmedImportant:true});
   if(retrievalOverride)relevant=retrievalOverride.slice(0,12).flatMap(id=>{const row=card(c,id);if(!row||row.status!=='active')return [];const details=lifecycle.describe(row),enriched=lifecycle.enrich(row);if(enriched.lifecycle?.activity==='cold'||(row.kind==='agreement'&&enriched.lifecycle?.agreement_status==='ended'))return [];return [{...row,...details}];});
   // WeChat follow-ups need the event's later evidence, not just old
   // lexical/semantic paraphrases. Reserve a bounded share for relevant events;
   // creation/edit timestamps are never used as story chronology.
   let continuity=[];
   if(eventContinuity&&queried&&!retrievalOverride){
    const position=db.prepare('SELECT max(s.position) position FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=? AND s.conversation=? AND s.valid=1');
    // Preserve explicit mixed-language topics/acronyms even inside a long
    // emotional message. Separate small searches stop surrounding prose from
    // crowding every mention of that topic out of the candidate window.
    const topics=memoryWords(rawQuery).filter(x=>/^[a-z][a-z0-9_-]{2,}$/i.test(x)).slice(0,6);
    const pools=[rawQuery,...topics].map(query=>{
     let direct;const rows=indexedCards(db,c,query,32,{includeCold:false,onCandidates:x=>direct=x});
     const scores=new Map(direct.map(x=>[x.id,x])),peak=Math.max(0,...direct.map(x=>x.userScore));
     return rows.filter(r=>r.kind==='event'&&visible(r)).flatMap(r=>{
      const hit=scores.get(r.id),p=position.get(r.id,c)?.position;
      if(!hit||hit.userScore<peak*.4||!(hit.matchedTerms>=2||hit.rank<=5)||p==null)return [];
      return [{r,p,score:hit.userScore}];
     }).sort((a,b)=>b.p-a.p||b.score-a.score);
    });
    // Keep the direct question first, then at most two results per topic.
    continuity=[...new Map([...pools[0].slice(0,1),...pools.slice(1).flatMap(rows=>rows.slice(0,2)),...pools[0].slice(1)].map(x=>[x.r.id,x.r])).values()].slice(0,8);

   }
   if(q&&semantic?.candidates?.length&&semantic.conversation===c&&semantic.queryHash===semanticQueryHash(rawQuery)){
    // The cold switch admits cold cards and ended agreements here too (spec 5.2).
    const verified=demote(semantic.candidates.flatMap(hit=>{const row=card(c,hit.id);if(!row||row.status!=='active'||row.revision!==hit.revision)return [];const meta=lifecycle.enrich(row).lifecycle;if(!P.cold&&(meta?.activity==='cold'||(row.kind==='agreement'&&meta?.agreement_status==='ended')))return [];
     const effective=db.prepare('SELECT effective_text FROM story_card_lifecycle WHERE card_id=?').get(row.id)?.effective_text||'';
     return embeddingFingerprint({...row,effective_text:effective})===hit.fingerprint?[{...row,...lifecycle.describe(row)}]:[];
    }));
    const byId=new Map([...relevant,...verified].map(r=>[r.id,r]));
    // Preserve the five strongest explicit matches; agreement between the two
    // independent retrieval methods then outranks a merely similar candidate.
    const ids=[...new Set([...relevant.slice(0,5).map(r=>r.id),...rankFusion(relevant.map(r=>r.id),verified.map(r=>r.id))])];
    relevant=ids.map(id=>byId.get(id)).slice(0,88);
    trace.semantic={model:semantic.model,milliseconds:semantic.milliseconds,candidates:semantic.candidates.filter(x=>verified.some(r=>r.id===x.id))};
   }
   if(cut!=null){trace.asOf={turnSeq:asOf.turnSeq,excluded:relevant.filter(r=>!visible(r)).map(r=>r.id),scene:Boolean(state)};relevant=relevant.filter(visible);}
   // Final retrieval order (IDs only) for the evaluation runner; not persisted.
   trace.ranked=relevant.map(r=>({id:r.id,revision:r.revision||null}));
   // Pinned, locked core canon takes first choice within the same 1600-character core budget.
   // Returning a card to normal activity removes this priority without changing its salience.
   const progress=cut==null?lifecycle.progress(c):[];if(progress.length)add([{id:'story-progress',kind:'progress',fact_key:'story.progress',title:'剧情先后（不代表经过天数）',body:JSON.stringify(progress)}],650,'progress');
   add(P.stableCore?core:[...core.filter(r=>r.kind==='canon'&&r.locked===1&&r.core_salience==='core'&&r.core_activity==='pinned'),...relevant.filter(r=>r.memoryActivity==='pinned'),...core],1600,'core');
   add(scene?[scene]:[],2100,'scene');
   if(eventContinuity)add(continuity,2400,'event-continuity');
   // Give actual query results a reserved turn before unrelated plans/gaps.
   // Keep all 80 candidates available: a large card must not block a later fit.
   // stableCore: retrieval keeps its own ranking; the five strongest matches stay first and
   // at most two more pinned matches move up behind them, so pinned cards cannot take the
   // share of strongly relevant ordinary cards (ASTRA CX-034).
   const promoted=P.stableCore?relevant.slice(5).filter(r=>r.memoryActivity==='pinned'&&!seen.has(r.id)).slice(0,2):[];
   add(P.stableCore?[...relevant.slice(0,5),...promoted,...relevant.slice(5).filter(r=>!promoted.includes(r))]:relevant,3000,'retrieval');
   // eventGroups switch (stage three): one neutral line per confirmed group of a delivered card.
   if(P.eventGroups){const h=groups.hint(c,{delivered:new Set(output.map(o=>o.id)),cut,budget:Math.min(500,9000-size),cost:costOf});trace.eventGroups=h.trace;if(h.item)add([h.item],500,'groups');}
   // Knowledge switch (stage two, spec 6.2): confirmed secret knowledge of the
   // people present or mentioned, after retrieval's reserved share and before
   // the commitment lines. Candidates never appear (R02); no record = unknown (R12).
   if(P.knowledge){const k=knowledge.constraints(c,{texts:this.presentTexts(c,rawQuery,{sceneTurnId,sceneTail}),delivered:seen,relevant:relevant.map(r=>r.id),budget:Math.min(1200,9000-size),cost:costOf,asOf:cut});trace.knowledge=k.trace;if(k.item)add([k.item],1200,'knowledge');}
   // Commitments switch (spec 6.3): every active commitment as a short line instead
   // of full important-plan cards, in the same 1800 slot so retrieval keeps its share.
   if(P.commitments){const hint=commitmentHint(activeCommitments(db,c).filter(visible),{delivered:seen,relevant:relevant.map(r=>r.id),budget:Math.min(1800,9000-size),cost:costOf});trace.commitments=hint.trace;if(hint.item)add([hint.item],1800,'commitments');}
   else add(plans,1800,'plans');
   if(sceneTurnId){const boundary=JSON.parse(db.prepare('SELECT persona_json FROM conversations WHERE id=?').get(c).persona_json||'{}').startSeq||0;const coverage=sourceCoverage(db,c,{boundary});trace.coverage=coverage;const gap=coverageExcerpt(db,c,coverage);if(gap)add([gap],1600,'coverage');}
   add(queried||trace.semantic?relevant:this.recall(c,'',12,{includeCold:false}),9000-size,'retrieval');add(recent.filter(r=>lifecycle.enrich(r).lifecycle?.activity!=='cold'),9000-size,'recent');
   trace.injected=output.map(r=>r.id);trace.characters=JSON.stringify(output).length;
   if(record&&sceneTurnId){diagnostics.record(c,trace);persistTrace(db,c,trace);}onTrace?.(trace);return output;
  },
  queueStatus(c){reconcile(c);const p=db.prepare('SELECT count(*) n,max(created_at) newest FROM story_sources WHERE conversation=? AND valid=1 AND processed=0').get(c);return {enabled:db.prepare('SELECT enabled FROM story_settings WHERE conversation=?').get(c)?.enabled!==0,pending:p.n,pendingNewestAt:p.newest,runs:db.prepare('SELECT * FROM story_runs WHERE conversation=? ORDER BY created_at DESC LIMIT 8').all(c),imports:db.prepare("SELECT id,status FROM story_imports WHERE conversation=? AND status='queued'").all(c)};},
  preview(c,name,body){reconcile(c);name=text(name,160);body=text(body,uploadLimits.memoryImportChars);const fp=hash(body),old=db.prepare('SELECT id,status FROM story_imports WHERE conversation=? AND fingerprint=?').get(c,fp);if(old)return {...old,duplicate:true};const id=randomUUID();db.prepare('INSERT INTO story_imports VALUES (?,?,?,?,?,?,?)').run(id,c,name,body,fp,'preview',now());return {id,status:'preview',characters:body.length,estimatedBatches:Math.ceil(body.length/12000),preview:body.slice(0,2500)};},
  removeImport(c,id){scope(c);db.exec('BEGIN IMMEDIATE');try{for(const r of db.prepare('SELECT DISTINCT c.* FROM story_cards c JOIN story_evidence e ON e.card_id=c.id JOIN story_sources s ON s.id=e.source_id WHERE s.import_id=? AND s.conversation=?').all(id,c))change(r,{status:'invalid',reason:'导入材料已移除'});db.prepare("UPDATE story_sources SET valid=0,body='' WHERE import_id=? AND conversation=?").run(id,c);db.prepare('DELETE FROM story_imports WHERE id=? AND conversation=?').run(id,c);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}},
  commit(c,id){scope(c);const d=db.prepare('SELECT * FROM story_imports WHERE id=? AND conversation=?').get(id,c);if(!d)fail('导入不存在。');if(d.status!=='preview')return;db.exec('BEGIN IMMEDIATE');try{for(let i=0;i<d.body.length;i+=4000){const body=d.body.slice(i,i+4500),sid=hash(id+':'+i);db.prepare('INSERT OR IGNORE INTO story_sources(id,conversation,role,body,fingerprint,created_at,import_id,position) VALUES (?,?,?,?,?,?,?,?)').run(sid,c,'import',body,hash(body),d.created_at,id,i);}db.prepare("UPDATE story_imports SET status='queued' WHERE id=?").run(id);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}},
  batch(c,importsOnly=false,automatic=false){
   reconcile(c);const rows=db.prepare(`SELECT s.*,coalesce(r.failures,0) failures FROM story_sources s LEFT JOIN story_source_retries r ON r.source_id=s.id WHERE conversation=? AND valid=1 AND processed=0 ${importsOnly?'AND import_id IS NOT NULL':''} ${automatic?'AND coalesce(r.failures,0)<3':''} ORDER BY created_at,position,id LIMIT 16`).all(c);
   // Retry a failed prefix in smaller pieces instead of repeating an expensive
   // failing batch. Healthy sources retain the normal batching/cost policy.
   const retry=rows.some(s=>s.failures>0),limit=retry?6000:14000,count=retry?4:16;
   const selected=[];let size=0;
   for(const source of rows){if(selected.length>=count||(selected.length&&size+source.body.length>limit))break;selected.push(source);size+=source.body.length;}
   return selected;
  },
  begin(c,sources){const id=randomUUID();db.prepare('INSERT INTO story_runs VALUES (?,?,?,?,?,?,?)').run(id,c,'running',JSON.stringify(sources.map(s=>s.id)),'',now(),now());return id;},
  finish(c,id,sources,candidates,planUpdates=[]){reconcile(c);if(!Array.isArray(candidates)||candidates.length>30)fail('整理结果格式无效。');for(const s of sources)if(!db.prepare('SELECT id FROM story_sources WHERE id=? AND valid=1 AND conversation=?').get(s.id,c))fail('整理期间原文已被修改，本次结果已丢弃。');db.exec('SAVEPOINT result_memory');try{const result=candidates.map(x=>put(c,x,{automatic:true,allowed:sources.map(s=>s.id)}));for(const update of planUpdates)lifecycle.transition(c,update,{automatic:true,allowed:sources.map(s=>s.id)});lifecycle.cool(c);for(const s of sources)db.prepare('UPDATE story_sources SET processed=1 WHERE id=?').run(s.id);db.prepare("UPDATE story_runs SET state='complete',updated_at=? WHERE id=?").run(now(),id);db.prepare("UPDATE story_imports SET status='complete' WHERE conversation=? AND status='queued' AND NOT EXISTS(SELECT 1 FROM story_sources s WHERE s.import_id=story_imports.id AND s.valid=1 AND s.processed=0)").run(c);db.exec('RELEASE result_memory');return result;}catch(e){db.exec('ROLLBACK TO result_memory; RELEASE result_memory');throw e;}},
  failed(id,error,retryable=true){if(retryable){const run=db.prepare('SELECT source_ids FROM story_runs WHERE id=?').get(id);for(const source of JSON.parse(run?.source_ids||'[]'))db.prepare('INSERT INTO story_source_retries VALUES (?,1) ON CONFLICT(source_id) DO UPDATE SET failures=failures+1').run(source);}
   db.prepare("UPDATE story_runs SET state='failed',error=?,updated_at=? WHERE id=?").run(String(error).slice(0,250),now(),id);},
 };
}
