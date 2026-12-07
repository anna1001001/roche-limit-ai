// Memory stage two (spec 3.2, 3.3, 4, 6.2; docs/memory-stage2-design.md).
// People linked to a card with a participation role; which cards are secrets;
// who knows each secret and who promised to keep it. Every secret, knowledge or
// promise addition or change starts as a candidate and only User's confirmation
// makes it effective (D5, R02). No row means "not recorded", never "unaware"
// (R12). New tables only: foreign keys cascade from conversations, story_cards,
// story_entities (all deleted by older code's fixed lists) and, for candidates,
// turns. Evidence lives in JSON and is re-checked on read, never by a foreign
// key on story_sources (older code deletes those first when purging a story).
import {randomUUID,createHash} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
import {identityKey,mentionedEntities} from './memory-index.mjs';

export const personRoles=['lead','participant','witness','mentioned','heard'];
export const awarenessValues=['knows','suspects','misbelieves','unaware'];
export const promiseValues=['active','released','broken'];
export const acquisitionValues=['experienced','witnessed','told','heard','inferred'];
export const confidenceValues=['explicit','implied','inferred','author'];
export const changeValues=['story','author_revision','in_story_correction'];
export const learnedModes=['at','before','after','unknown'];
// Daily read limits (design 6.1). Budget in serialized characters, like context().
export const knowledgeLimits=Object.freeze({people:6,protagonists:2,secrets:6,retrievedRank:12,budget:1200});
export const knowledgeTitle='秘密认知约束（User 已确认）。叙述者视角：你能看到这些秘密，只用来保持叙事一致；角色视角：写某个角色的台词、心理和行为时，只能用他已知的内容。“未记录”和“待复核”都按未知处理：既不要让他表现得知道，也不要断言他不知道';
export const secretNotice='已确认的秘密：叙述者可见；角色是否知情只看“秘密认知约束”，未列出的角色按未知处理';
const now=()=>new Date().toISOString();
const fail=message=>{throw new ChatError(message);};
const parse=s=>JSON.parse(s||'[]');
const fingerprint=s=>createHash('sha256').update(String(s)).digest('hex');
// Display name of a person: the identity card title without its descriptor.
export const personName=title=>String(title||'').normalize('NFKC').split(/[:：|（(]/u)[0].replace(/\s*(?:的)?(?:人物)?(?:身份|职位|角色)(?:卡)?\s*$/u,'').trim();
// A learned position as a closed interval of story positions (design 5).
// Integers only; "before X" and "after X" are strict.
export function learnedBounds(l){
 if(!l||l.mode==='unknown'||!Number.isFinite(l.position))return [-Infinity,Infinity];
 return l.mode==='at'?[l.position,l.position]:l.mode==='before'?[-Infinity,l.position-.5]:[l.position+.5,Infinity];
}

// reconcile(c): the story memory's source sync, so evidence validity is current
// before any write or decision checks it.
export function createMemoryKnowledge(db,{protagonists=()=>[],reconcile:syncStory=()=>{}}={}){
 // One sync per batch: an import re-checks sources once, not once per item.
 let batch=false;const reconcile=c=>{if(!batch)syncStory(c);};
 db.exec(`CREATE TABLE IF NOT EXISTS memory_card_people(
  id TEXT PRIMARY KEY,
  conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL REFERENCES story_cards(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES story_entities(id) ON DELETE CASCADE,
  role TEXT NOT NULL,heard_from TEXT REFERENCES story_entities(id) ON DELETE CASCADE,
  state TEXT NOT NULL,origin TEXT NOT NULL,evidence TEXT NOT NULL DEFAULT '[]',
  revision INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(card_id,entity_id));
 CREATE INDEX IF NOT EXISTS memory_card_people_scope ON memory_card_people(conversation,entity_id,state);
 CREATE TABLE IF NOT EXISTS memory_secrets(
  id TEXT PRIMARY KEY,
  conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL REFERENCES story_cards(id) ON DELETE CASCADE,
  state TEXT NOT NULL,origin TEXT NOT NULL,proposed_turn TEXT REFERENCES turns(id) ON DELETE CASCADE,
  evidence TEXT NOT NULL DEFAULT '[]',note TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,decided_at TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS memory_secrets_open ON memory_secrets(card_id) WHERE state IN ('candidate','confirmed');
 CREATE INDEX IF NOT EXISTS memory_secrets_scope ON memory_secrets(conversation,state);
 CREATE TABLE IF NOT EXISTS memory_secret_claims(
  id TEXT PRIMARY KEY,
  conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  secret_id TEXT NOT NULL REFERENCES memory_secrets(id) ON DELETE CASCADE,
  type TEXT NOT NULL,entity_id TEXT NOT NULL REFERENCES story_entities(id) ON DELETE CASCADE,
  value TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '',via TEXT NOT NULL DEFAULT '',
  counterpart TEXT REFERENCES story_entities(id) ON DELETE CASCADE,
  confidence TEXT NOT NULL,learned TEXT NOT NULL,evidence TEXT NOT NULL DEFAULT '[]',change TEXT NOT NULL,
  base TEXT REFERENCES memory_secret_claims(id) ON DELETE SET NULL,prev TEXT REFERENCES memory_secret_claims(id) ON DELETE SET NULL,
  state TEXT NOT NULL,origin TEXT NOT NULL,proposed_turn TEXT REFERENCES turns(id) ON DELETE CASCADE,note TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,decided_at TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS memory_secret_claims_current ON memory_secret_claims(secret_id,type,entity_id) WHERE state='confirmed';
 CREATE INDEX IF NOT EXISTS memory_secret_claims_scope ON memory_secret_claims(conversation,secret_id,state);
 CREATE TABLE IF NOT EXISTS memory_knowledge_events(
  conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  target TEXT NOT NULL,target_id TEXT NOT NULL,revision INTEGER NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS memory_knowledge_events_target ON memory_knowledge_events(conversation,target_id);`);
 // Added after the first stage-two build (ASTRA K-REV): the version of the
 // secret's text a claim was proposed and confirmed against. Additive only;
 // rows written before it have NULL and are placed from the card's history.
 if(!db.prepare('PRAGMA table_info(memory_secret_claims)').all().some(x=>x.name==='secret_basis'))db.exec('ALTER TABLE memory_secret_claims ADD COLUMN secret_basis TEXT');

 const event=(c,target,id,revision,action,actor)=>db.prepare('INSERT INTO memory_knowledge_events VALUES (?,?,?,?,?,?,?)').run(c,target,id,revision,action,actor,now());
 const atomic=(name,fn)=>{db.exec('SAVEPOINT '+name);try{const value=fn();db.exec('RELEASE '+name);return value;}catch(e){db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);throw e;}};

 // People = entities with an active identity card in this story (by its
 // current title). Names are never fuzzy-matched: same name, different person
 // is ruled out by the identity cards themselves (spec 6.6).
 const people=c=>db.prepare(`SELECT e.id,min(k.title) title FROM story_entities e JOIN story_card_entities l ON l.entity_id=e.id
  JOIN story_cards k ON k.id=l.card_id WHERE e.conversation=? AND k.conversation=e.conversation AND k.status='active' GROUP BY e.id`).all(c)
  .map(p=>({id:p.id,name:personName(p.title)||p.title})).sort((a,b)=>a.name.localeCompare(b.name,'zh')||a.id.localeCompare(b.id));
 const names=c=>new Map(people(c).map(p=>[p.id,p.name]));
 function person(c,ref,label='人物'){
  const value=String(ref??'').trim();if(!value)fail(label+'不能为空。');
  const list=people(c),direct=list.find(p=>p.id===value);if(direct)return direct;
  const alias=db.prepare('SELECT entity_id FROM story_entity_aliases WHERE conversation=? AND alias=?').get(c,identityKey(value));
  return list.find(p=>p.id===alias?.entity_id)||fail(label+'必须是本故事登记过身份卡的人物：'+value.slice(0,40));
 }
 const card=(c,id)=>db.prepare('SELECT id,conversation,kind,title,body,fact_key,status,revision FROM story_cards WHERE id=? AND conversation=?').get(String(id??''),c);
 function storyCard(c,id){
  const r=card(c,id);if(!r||r.status!=='active')fail('只能用于本故事中已生效的记忆卡。');
  if(r.fact_key==='story.current_scene')fail('当前剧情书签不能标为秘密或关联人物。');return r;
 }

 // Evidence: exact quotes from valid sources of this story. Positions follow
 // the timeline: a captured user message without its own position falls back
 // to its turn order (as memory-lifecycle does).
 const source=(c,id)=>db.prepare('SELECT s.id,s.turn_id,s.role,s.body,s.valid,s.position,t.seq FROM story_sources s LEFT JOIN turns t ON t.id=s.turn_id AND t.conversation_id=s.conversation WHERE s.id=? AND s.conversation=?').get(String(id??''),c);
 const position=s=>s?.turn_id?(s.position||(s.seq==null?null:s.seq*10000000+(s.role==='assistant'?5000000:0))):s?.position??null;
 const quoteValid=(c,e)=>{const s=source(c,e.source);return Boolean(s&&s.valid===1&&s.body.includes(e.quote));};
 const evidenceValid=(c,list)=>list.every(e=>quoteValid(c,e));
 function checkEvidence(c,list,{required=false}={}){
  const given=list==null?[]:Array.isArray(list)?list:fail('证据格式无效。');
  if(given.length>8)fail('一条记录最多引用 8 段原文。');if(required&&!given.length)fail('需要逐字引用本故事的原文作为证据。');
  return given.map(e=>{const s=source(c,e?.source),quote=typeof e?.quote==='string'?e.quote:'';
   if(!s||s.valid!==1||!quote.trim()||quote.length>600||!s.body.includes(quote))fail('引文必须逐字出自本故事的有效原文。');return {source:s.id,quote};});
 }
 const recorded=(c,list)=>{const ps=list.map(e=>source(c,e.source)).filter(s=>s?.valid===1).map(position).filter(Number.isFinite);return ps.length?Math.min(...ps):null;};
 // input: {mode, source?}; with no source, "at"/"before" use the first quote.
 function learnedPosition(c,input,evidence,{author=false}={}){
  const mode=input?.mode??'unknown';if(!learnedModes.includes(mode))fail('获知位置的写法无效。');
  if(mode==='unknown')return {mode};
  const id=input.source??evidence[0]?.source;if(!id)fail('请给获知位置选一个剧情片段，或选择“未知”。');
  const s=source(c,id),at=position(s);if(!s||s.valid!==1||!Number.isFinite(at))fail('获知位置必须指向本故事的有效原文。');
  return {mode,source:s.id,position:at,...(author&&input.source?{author:true}:{})};
 }
 // A position whose source has since become invalid can no longer be placed.
 const placed=(c,l)=>l?.source&&!source(c,l.source)?.valid?{mode:'unknown',lost:true}:l;
 const sceneLabel=(c,p)=>Number.isFinite(p)?db.prepare('SELECT title FROM story_scene_marks WHERE conversation=? AND position<=? ORDER BY position DESC LIMIT 1').get(c,p)?.title||'故事开头附近':null;

 // ---- Participation (spec 3.2). Not knowledge: it never changes a claim.
 const personRow=(c,id)=>db.prepare('SELECT * FROM memory_card_people WHERE id=? AND conversation=?').get(String(id??''),c);
 const personEffective=(c,r)=>r.state==='active'&&card(c,r.card_id)?.status==='active'&&evidenceValid(c,parse(r.evidence));
 function setPerson(c,input,{origin='anna'}={}){
  reconcile(c);
  const k=storyCard(c,input?.cardId),p=person(c,input?.entityId??input?.person);
  const role=personRoles.includes(input?.role)?input.role:fail('参与角色无效。');
  const from=role==='heard'?person(c,input?.heardFrom??input?.from,'听说的来源'):null;
  if(role==='heard'&&from.id===p.id)fail('“听说”的来源不能是本人。');
  if(role!=='heard'&&(input?.heardFrom??input?.from))fail('只有“听说”需要写从谁那里听说。');
  const evidence=checkEvidence(c,input?.evidence,{required:origin!=='anna'});
  const old=db.prepare('SELECT * FROM memory_card_people WHERE card_id=? AND entity_id=?').get(k.id,p.id),state=origin==='anna'?'active':'review',at=now();
  if(old){
   const same=old.role===role&&(old.heard_from||null)===(from?.id||null);
   if(same&&(old.state==='active'||old.state===state))return {...view.person(c,old),unchanged:true};
   // Imports never overwrite a link User set, nor revive one she revoked or rejected.
   if(origin!=='anna'&&(old.origin==='anna'||old.state==='revoked'))fail('这张卡上的参与角色 User 已经处理过，导入不覆盖。');
   db.prepare('UPDATE memory_card_people SET role=?,heard_from=?,state=?,origin=?,evidence=?,revision=revision+1,updated_at=? WHERE id=?').run(role,from?.id||null,state,origin,JSON.stringify(evidence),at,old.id);
   event(c,'person',old.id,old.revision+1,'set',origin);return view.person(c,personRow(c,old.id));
  }
  const id=randomUUID();
  db.prepare('INSERT INTO memory_card_people VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id,c,k.id,p.id,role,from?.id||null,state,origin,JSON.stringify(evidence),1,at,at);
  event(c,'person',id,1,'set',origin);return view.person(c,personRow(c,id));
 }
 function decidePerson(c,{id,revision,decision}={}){
  reconcile(c);
  const r=personRow(c,id);if(!r)fail('参与记录不存在。');if(r.revision!==revision)fail('参与记录已变化，请刷新后重试。');
  const next={confirm:r.state==='review'?'active':null,reject:r.state==='review'?'revoked':null,revoke:r.state==='active'?'revoked':null}[decision];
  if(!next)fail('这条参与记录不能这样处理。');
  if(next==='active'&&!personEffective(c,{...r,state:'active'}))fail('这张卡或引用的原文已经失效，不能确认。');
  db.prepare('UPDATE memory_card_people SET state=?,revision=revision+1,updated_at=? WHERE id=?').run(next,now(),r.id);event(c,'person',r.id,r.revision+1,decision,'anna');
  return view.person(c,personRow(c,r.id));
 }
 // Cards each person is actively linked to (participants switch, design 6.2).
 // cut (evaluation only): a link whose quote comes at or after the story cut does not exist yet.
 function participantCards(c,{cut=null}={}){
  const map=new Map();
  for(const r of db.prepare("SELECT * FROM memory_card_people WHERE conversation=? AND state='active'").all(c))
   if(personEffective(c,r)&&(cut==null||writtenBefore(c,r.evidence,cut))&&(cut==null||cardWrittenBefore(r.card_id,cut))){if(!map.has(r.entity_id))map.set(r.entity_id,new Set());map.get(r.entity_id).add(r.card_id);}
  return map;
 }

 // ---- Secrets (D5): which cards hold a secret. Its text is the card itself.
 const secretRow=(c,id)=>db.prepare('SELECT * FROM memory_secrets WHERE id=? AND conversation=?').get(String(id??''),c);
 // User (2026-10-24): when the original text a memory came from is gone (edited, deleted or
 // regenerated), that memory disappears in every form; so a secret marker whose evidence is
 // no longer valid is not a secret any more.
 const secretEffective=(c,s)=>s?.state==='confirmed'&&card(c,s.card_id)?.status==='active'&&evidenceValid(c,parse(s.evidence||'[]'));
 function proposeSecret(c,input,{origin='anna',turn=null}={}){
  reconcile(c);
  const k=storyCard(c,input?.cardId);
  const open=db.prepare("SELECT * FROM memory_secrets WHERE card_id=? AND state IN ('candidate','confirmed')").get(k.id);
  if(open)return {...view.secret(c,open),unchanged:true};
  // A withdrawn mark keeps its records; it is restored, never duplicated.
  if(db.prepare("SELECT 1 FROM memory_secrets WHERE card_id=? AND state='withdrawn'").get(k.id))fail(origin==='anna'?'这张卡的秘密标记撤回过，请在“秘密”列表里恢复它。':'User 撤回过这张卡的秘密标记，需要她在记忆页恢复。');
  if(origin!=='anna'&&db.prepare("SELECT 1 FROM memory_secrets WHERE card_id=? AND state='rejected'").get(k.id))fail('User 拒绝过把这张卡标为秘密。');
  const evidence=checkEvidence(c,input?.evidence),id=randomUUID(),at=now();
  db.prepare('INSERT INTO memory_secrets VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id,c,k.id,'candidate',origin,turn,JSON.stringify(evidence),String(input?.note??'').slice(0,300),1,at,at,null);
  event(c,'secret',id,1,'propose',origin);return view.secret(c,secretRow(c,id));
 }
 function decideSecret(c,{id,revision,decision}={}){
  reconcile(c);
  const s=secretRow(c,id);if(!s)fail('秘密记录不存在。');if(s.revision!==revision)fail('秘密记录已变化，请刷新后重试。');
  const next={confirm:s.state==='candidate'?'confirmed':null,reject:s.state==='candidate'?'rejected':null,withdraw:s.state==='confirmed'?'withdrawn':null,restore:s.state==='withdrawn'?'confirmed':null}[decision];
  if(!next)fail('这条秘密记录不能这样处理。');
  if(next==='confirmed'){if(card(c,s.card_id)?.status!=='active')fail('秘密卡已不再生效，不能确认。');
   if(!evidenceValid(c,parse(s.evidence||'[]')))fail('这条秘密标记引用的原文已经没了，不能确认；可以拒绝，或按现在的原文重新标记。');
   if(db.prepare("SELECT 1 FROM memory_secrets WHERE card_id=? AND id<>? AND state IN ('candidate','confirmed')").get(s.card_id,s.id))fail('这张卡已有另一条秘密记录。');}
  return atomic('memory_secret_decide',()=>{
   const at=now();db.prepare('UPDATE memory_secrets SET state=?,proposed_turn=CASE WHEN ?=\'confirmed\' THEN NULL ELSE proposed_turn END,revision=revision+1,updated_at=?,decided_at=? WHERE id=?').run(next,next,at,at,s.id);
   event(c,'secret',s.id,s.revision+1,decision,'anna');
   // A rejected secret takes its pending candidates with it.
   if(next==='rejected')for(const r of db.prepare("SELECT id,revision FROM memory_secret_claims WHERE secret_id=? AND state='candidate'").all(s.id)){
    db.prepare("UPDATE memory_secret_claims SET state='rejected',revision=revision+1,updated_at=?,decided_at=? WHERE id=?").run(at,at,r.id);event(c,'claim',r.id,r.revision+1,'reject','anna');}
   return view.secret(c,secretRow(c,s.id));
  });
 }
 // The secret's proposition is its card's body (ASTRA K-REV). A claim is bound
 // to the body it was proposed and confirmed against: a title-only or an
 // equivalent edit (spacing, punctuation, width, case) keeps it, any other
 // change to the body puts it into review. Consent never moves to a new fact.
 // Version 2 (ASTRA S02) keeps the marks that change a value or a relation: maths and
 // comparison signs, %, ‰, currency, a sign right before a digit, and any mark between two
 // digits (1.5 vs 15, 10:30, 3/4). Other punctuation, symbols and spacing still do not count.
 // Bases stored without a version were made with version 1 and are compared the same way.
 const flatten=body=>String(body??'').normalize('NFKC').toLowerCase();
 const propositions={
  1:body=>fingerprint(flatten(body).replace(/[\s\p{P}\p{S}]+/gu,'')),
  2:body=>{const t=[...flatten(body)];let out='';
   t.forEach((ch,i)=>{if(/\s/u.test(ch))return;
    if(/[\p{P}\p{S}]/u.test(ch)){const digit=x=>/\d/u.test(t[x]||''),kept=/[\p{Sm}\p{Sc}%‰]/u.test(ch)||digit(i-1)&&digit(i+1)||/[-‐‑‒–—]/u.test(ch)&&digit(i+1);if(!kept)return;}
    out+=ch;});
   return fingerprint(out);}
 };
 const proposition=(body,v=2)=>propositions[v](body);
 const basisNow=(cardId,v=2)=>{const k=db.prepare('SELECT revision,body FROM story_cards WHERE id=?').get(cardId);return k?{revision:k.revision,body:proposition(k.body,v),...(v===2?{v}:{})}:null;};
 // Rows written before the binding existed: the body at that moment, from the
 // card's own version history (every edit snapshots the previous revision).
 // A tie or a moment before the known history counts as unknown.
 function basisAt(cardId,at){
  const k=at&&db.prepare('SELECT revision,body,updated_at FROM story_cards WHERE id=?').get(cardId);if(!k)return null;
  const v=[k,...db.prepare('SELECT snapshot FROM story_versions WHERE card_id=? ORDER BY revision DESC').all(cardId).map(x=>JSON.parse(x.snapshot))].find(x=>x.updated_at<at);
  return v?{revision:v.revision,body:proposition(v.body),v:2}:null;
 }
 // A basis stored before version 2 (no v) is rebuilt at version 2 from that card revision's own
 // text: the current card or its version history, and only when that text reproduces the stored
 // version-1 fingerprint. Anything that cannot be rebuilt reliably is unknown, so the record goes
 // to review; the current text never becomes the new baseline (ASTRA L01).
 function bodyAtRevision(cardId,revision){
  const k=db.prepare('SELECT revision,body FROM story_cards WHERE id=?').get(cardId);if(!k)return null;if(k.revision===revision)return k.body;
  const v=db.prepare('SELECT snapshot FROM story_versions WHERE card_id=? AND revision=?').get(cardId,revision);return v?JSON.parse(v.snapshot).body??null:null;
 }
 function basisOf(r){
  const s=db.prepare('SELECT card_id FROM memory_secrets WHERE id=?').get(r.secret_id);
  if(r.secret_basis){const b=JSON.parse(r.secret_basis);if(b?.v===2)return b;
   const body=s&&Number.isInteger(b?.revision)?bodyAtRevision(s.card_id,b.revision):null;
   return body!=null&&propositions[1](body)===b.body?{revision:b.revision,body:proposition(body),v:2}:null;}
  const at=r.state==='candidate'?r.created_at:db.prepare("SELECT max(at) at FROM memory_knowledge_events WHERE conversation=? AND target='claim' AND target_id=? AND action='confirm'").get(r.conversation,r.id)?.at;
  return s?basisAt(s.card_id,at):null;
 }
 const secretChanged=r=>{const s=db.prepare('SELECT card_id FROM memory_secrets WHERE id=?').get(r.secret_id),then=basisOf(r),now=s&&basisNow(s.card_id);return !then||!now||then.body!==now.body;};
 // Every everyday read (context block, recall labels, constraints) uses the same rule as
 // secretEffective: a mark whose quoted original text is gone is not a secret (ASTRA S01).
 const effectiveSecrets=c=>db.prepare("SELECT s.*,s.rowid seq FROM memory_secrets s JOIN story_cards k ON k.id=s.card_id WHERE s.conversation=? AND s.state='confirmed' AND k.status='active' ORDER BY s.rowid").all(c).filter(s=>evidenceValid(c,parse(s.evidence||'[]')));
 const secretCards=c=>new Set(effectiveSecrets(c).map(s=>s.card_id));

 // ---- Knowledge and secrecy promises (spec 3.3, 3.4).
 const claimRow=(c,id)=>db.prepare('SELECT * FROM memory_secret_claims WHERE id=? AND conversation=?').get(String(id??''),c);
 const head=(secret,type,entity)=>db.prepare("SELECT * FROM memory_secret_claims WHERE secret_id=? AND type=? AND entity_id=? AND state='confirmed'").get(secret,type,entity);
 const content=r=>JSON.stringify([r.type,r.entity_id,r.value,r.detail||'',r.via||'',r.counterpart||null]);
 const quoteKey=e=>JSON.stringify([e.source,e.quote]);
 const sameEvidence=(a,b)=>{const x=new Set(a.map(quoteKey)),y=new Set(b.map(quoteKey));return x.size===y.size&&[...x].every(k=>y.has(k));};
 const learnedKey=l=>JSON.stringify([l?.mode??'unknown',l?.source??null]);
 // Why a confirmed record no longer holds: its evidence changed, or the
 // secret's text changed since it was confirmed. Null = it holds.
 const reviewReason=(c,r)=>!evidenceValid(c,parse(r.evidence))?'source_invalid':secretChanged(r)?'secret_changed':null;
 // The same content as the current record is a repair, not a duplicate, when it
 // brings evidence the current one lacks, is an author revision that moves only
 // the learned position, or the current record needs review (ASTRA K-REPAIR).
 const repairs=(c,cur,{evidence,learned,change})=>{const have=new Set(parse(cur.evidence).map(quoteKey));
  return evidence.some(e=>!have.has(quoteKey(e)))||(change==='author_revision'&&learnedKey(learned)!==learnedKey(JSON.parse(cur.learned)))||reviewReason(c,cur)!==null;};
 function proposeClaim(c,input,{origin='anna',turn=null}={}){
  reconcile(c);
  const s=secretRow(c,input?.secretId);if(!s||!['candidate','confirmed'].includes(s.state))fail('只能为已标记（或待确认）的秘密记录认知。');
  const type=['knowledge','promise'].includes(input?.type)?input.type:fail('记录类型无效。');
  const p=person(c,input?.entityId??input?.person),knowledge=type==='knowledge';
  const value=(knowledge?awarenessValues:promiseValues).includes(input?.value)?input.value:fail(knowledge?'认知取值无效。':'保密承诺状态无效。');
  const detail=String(input?.detail??'').trim();if(detail.length>300)fail('内容最多 300 字。');
  if(knowledge&&value==='misbelieves'&&!detail)fail('误信需要写明他误以为的内容。');
  if(knowledge&&value!=='misbelieves'&&detail)fail('只有误信需要写内容。');
  const via=knowledge&&value!=='unaware'?(acquisitionValues.includes(input?.via)?input.via:fail('请写明获知方式。')):(input?.via?fail(knowledge?'“明确不知道”没有获知方式。':'保密承诺没有获知方式。'):'');
  const otherRef=input?.counterpart??input?.from;
  const other=knowledge?(['told','heard'].includes(via)?person(c,otherRef,via==='told'?'告知的人':'听说的来源'):(otherRef?fail('只有“被告知”“听说”需要写是谁。'):null)):(otherRef?person(c,otherRef,'承诺的对象'):null);
  if(other?.id===p.id)fail(knowledge?'告知或听说的来源不能是本人。':'承诺的对象不能是本人。');
  const confidence=confidenceValues.includes(input?.confidence)?input.confidence:origin==='anna'?'author':fail('可信度无效。');
  if(confidence==='author'&&origin!=='anna')fail('“作者确认”只能由 User 填写。');
  // "Unaware" needs the author or the text; it can never be inferred from absence (R12).
  if(knowledge&&value==='unaware'&&origin!=='anna'&&confidence==='inferred')fail('“明确不知道”必须有原文支持，不能从“没写他知道”推断。');
  const change=changeValues.includes(input?.change??'story')?input?.change??'story':fail('变化类型无效。');
  if(change==='author_revision'&&origin!=='anna')fail('作者修订只能由 User 提出。');
  const evidence=checkEvidence(c,input?.evidence,{required:origin!=='anna'});
  const learned=learnedPosition(c,input?.learned,evidence,{author:origin==='anna'});
  const current=chain(c,s.id,type,p.id)[0]||null;
  if(change==='author_revision'&&!current)fail('作者修订需要一条要替换的已确认记录。');
  if(input?.base!==undefined&&(input.base||null)!==(current?.id||null))fail('这个人物的状态已经变化，请刷新后重新填写。');
  const row={type,entity_id:p.id,value,detail,via,counterpart:other?.id||null};
  if(current&&content(current)===content(row)&&!repairs(c,current,{evidence,learned,change}))fail('与当前已确认的状态相同。');
  // A candidate is its content and its evidence (ASTRA R-REPROPOSE): switching
  // only the change type or the position does not make a new one for Claude or
  // an import. User's own form keeps her change type and position apart.
  const same=db.prepare("SELECT * FROM memory_secret_claims WHERE secret_id=? AND type=? AND entity_id=? AND state IN ('candidate','rejected')").all(s.id,type,p.id).filter(r=>content(r)===content(row)&&sameEvidence(parse(r.evidence),evidence));
  const open=same.find(r=>r.state==='candidate'&&(origin!=='anna'||(r.change===change&&learnedKey(JSON.parse(r.learned))===learnedKey(learned))));if(open)return {...view.claim(c,open),unchanged:true};
  if(origin!=='anna'&&same.some(r=>r.state==='rejected'&&(r.base||null)===(current?.id||null)))fail('User 拒绝过同样的候选。');
  const id=randomUUID(),at=now();
  db.prepare(`INSERT INTO memory_secret_claims(id,conversation,secret_id,type,entity_id,value,detail,via,counterpart,confidence,learned,evidence,change,base,prev,state,origin,proposed_turn,note,revision,created_at,updated_at,decided_at,secret_basis)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,c,s.id,type,p.id,value,detail,via,other?.id||null,confidence,JSON.stringify(learned),JSON.stringify(evidence),change,current?.id||null,null,'candidate',origin,turn,String(input?.note??'').slice(0,300),1,at,at,null,JSON.stringify(basisNow(s.card_id)));
  event(c,'claim',id,1,'propose',origin);return view.claim(c,claimRow(c,id));
 }
 // User only. A story change appends to the history chain at its learned
 // position; an author revision replaces the current record outright, and the
 // replaced one never comes back as "once true" (spec 4.2).
 // confirm also needs `current`: the confirmed record the page showed next to
 // the candidate ({id, revision}, or null for "not recorded").
 function decideClaim(c,{id,revision,decision,current:seen}={}){
  reconcile(c);
  const r=claimRow(c,id);if(!r)fail('认知记录不存在。');if(r.revision!==revision)fail('这条记录已变化，请刷新后重试。');
  const s=secretRow(c,r.secret_id),at=now();
  if(decision==='reject'){if(r.state!=='candidate')fail('只能拒绝候选。');
   db.prepare("UPDATE memory_secret_claims SET state='rejected',revision=revision+1,updated_at=?,decided_at=? WHERE id=?").run(at,at,r.id);event(c,'claim',r.id,r.revision+1,'reject','anna');return view.claim(c,claimRow(c,r.id));}
  if(decision==='retract'){if(r.state!=='confirmed')fail('只能撤回当前已确认的记录。');
   return atomic('memory_claim_retract',()=>{
    db.prepare("UPDATE memory_secret_claims SET state='retracted',revision=revision+1,updated_at=?,decided_at=? WHERE id=?").run(at,at,r.id);
    const before=r.prev&&claimRow(c,r.prev);if(before?.state==='superseded'){db.prepare("UPDATE memory_secret_claims SET state='confirmed',revision=revision+1,updated_at=? WHERE id=?").run(at,before.id);event(c,'claim',before.id,before.revision+1,'reinstate','anna');}
    event(c,'claim',r.id,r.revision+1,'retract','anna');return view.claim(c,claimRow(c,r.id));});}
  if(decision!=='confirm')fail('未知的处理方式。');
  if(r.state!=='candidate')fail('只能确认候选。');
  // Compare-and-set on the person's current record (ASTRA K-CAS): a page that
  // showed an older state cannot confirm over a newer one another window set.
  if(seen!==null&&!(typeof seen?.id==='string'&&Number.isInteger(seen?.revision)))fail('请刷新页面后再确认。');
  const current=chain(c,r.secret_id,r.type,r.entity_id)[0]||null,stored=head(r.secret_id,r.type,r.entity_id);
  if((seen?.id??null)!==(current?.id??null)||(current&&seen.revision!==current.revision))fail('这个人物的状态已经变化，请刷新后再核对一次。');
  if(!secretEffective(c,s))fail('请先确认这是一个秘密（秘密卡也必须仍然生效）。');
  if(!evidenceValid(c,parse(r.evidence)))fail('候选引用的原文已失效，不能确认；可以拒绝，或另记一条。');
  if(secretChanged(r))fail('秘密卡的内容在这条候选提出之后改过了，不能确认；可以拒绝，再按新的内容记录。');
  const ids=new Set(people(c).map(p=>p.id));if(!ids.has(r.entity_id)||(r.counterpart&&!ids.has(r.counterpart)))fail('涉及的人物身份卡已不再生效。');
  if(r.change==='author_revision'&&(!current||current.id!==r.base))fail('要修订的记录已经变化，请刷新后重新核对。');
  if(current&&content(current)===content(r)&&!repairs(c,current,{evidence:parse(r.evidence),learned:JSON.parse(r.learned),change:r.change}))fail('与当前已确认的状态相同，可以拒绝这条候选。');
  // Story changes keep story order: never definitely earlier than the current state.
  if(current&&r.change!=='author_revision'&&learnedBounds(placed(c,JSON.parse(r.learned)))[1]<learnedBounds(placed(c,JSON.parse(current.learned)))[0])
   fail('这条的获知位置早于当前已确认的状态。请按剧情顺序先确认较早的候选；如果是纠正设定，请作为作者修订提出。');
  return atomic('memory_claim_confirm',()=>{
   let prev=null;
   // A stored head whose source is gone is replaced too; it was already read as absent.
   if(stored&&stored.id!==current?.id){db.prepare("UPDATE memory_secret_claims SET state='superseded',revision=revision+1,updated_at=?,decided_at=? WHERE id=?").run(at,at,stored.id);event(c,'claim',stored.id,stored.revision+1,'superseded','anna');}
   if(current){const revised=r.change==='author_revision';prev=revised?current.prev:current.id;
    db.prepare('UPDATE memory_secret_claims SET state=?,revision=revision+1,updated_at=?,decided_at=? WHERE id=?').run(revised?'revised':'superseded',at,at,current.id);
    event(c,'claim',current.id,current.revision+1,revised?'revised':'superseded','anna');}
   db.prepare("UPDATE memory_secret_claims SET state='confirmed',prev=?,proposed_turn=NULL,secret_basis=?,revision=revision+1,updated_at=?,decided_at=? WHERE id=?").run(prev,JSON.stringify(basisNow(s.card_id)),at,at,r.id);
   event(c,'claim',r.id,r.revision+1,'confirm','anna');return view.claim(c,claimRow(c,r.id));
  });
 }
 // Current record of one person for one secret: confirmed, or needs review
 // when its evidence has since been edited away (design 4.4) or the secret's
 // text changed after it was confirmed (K-REV). Null = not recorded.
 function current(c,secret,type,entity){
  const r=chain(c,secret,type,entity)[0];if(!r)return null;const reason=reviewReason(c,r);
  return {claim:r,state:reason?'needs_review':'confirmed',...(reason?{reason}:{})};
 }
 // The same record as current(), but as of a story position (ASTRA history evaluation): skip
 // records not yet written then (their earliest quote is at or after the cut); a record whose
 // learned position may fall after the cut cannot say they knew yet. User's records without a
 // quote are placed by their learned position alone.
 function currentAt(c,secret,type,entity,cut){
  for(const r of chain(c,secret,type,entity)){
   const at=recorded(c,parse(r.evidence));if(at!=null&&at>=cut)continue;
   const [lo,hi]=learnedBounds(placed(c,JSON.parse(r.learned)));
   if(hi<cut){const reason=secretChanged(r)?'secret_changed':null;return {claim:r,state:reason?'needs_review':'confirmed',...(reason?{reason}:{})};}
   if(lo<cut)return {claim:r,state:'needs_review',reason:'position'};
  }
  return null;
 }
 // A card exists at a cut when every valid quote behind it comes before the cut; cards built
 // only from User's own entries (no story quote) count as written.
 // A record (secret mark, participation link) exists at a cut when its earliest valid quote is
 // before it; one without a story quote (User's own entry) counts as written, like cards.
 const writtenBefore=(c,evidence,cut)=>{const at=recorded(c,parse(evidence||'[]'));return at==null||at<cut;};
 const cardWrittenBefore=(cardId,cut)=>{const r=db.prepare('SELECT max(s.position) at FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=? AND s.valid=1').get(cardId);return r?.at==null||r.at<cut;};
 // Once-true history, newest first. Revised and retracted records are not in it.
 // Records whose evidence is gone are dropped (User's rule above), so the person's state falls
 // back to the newest record whose own source still stands, or to not recorded.
 function chain(c,secret,type,entity){const out=[];let r=head(secret,type,entity);const seen=new Set();while(r&&!seen.has(r.id)){seen.add(r.id);if(evidenceValid(c,parse(r.evidence)))out.push(r);r=r.prev?claimRow(c,r.prev):null;}return out;}
 // State at story position P (design 5): the newest record certainly learned
 // by P. Undetermined positions are reported, never guessed.
 // Only this story's secrets and people (ASTRA K-SCOPE). A secret that is no
 // longer effective (not confirmed, withdrawn, or its card is no longer active)
 // or a person without an active identity card: history cannot be determined.
 function stateAt(c,{secretId,entityId,type='knowledge',position}){
  reconcile(c);
  if(!Number.isFinite(position))fail('剧情位置无效。');if(!['knowledge','promise'].includes(type))fail('记录类型无效。');
  const s=secretRow(c,secretId);if(!s)fail('秘密记录不存在。');
  if(!db.prepare('SELECT 1 FROM story_entities WHERE id=? AND conversation=?').get(String(entityId??''),c))fail('人物不属于这个故事。');
  if(!secretEffective(c,s))return {state:'undetermined',reason:'secret_inactive'};
  if(!people(c).some(p=>p.id===entityId))return {state:'undetermined',reason:'person_inactive'};
  for(const r of chain(c,s.id,type,entityId)){
   const reason=reviewReason(c,r);if(reason)return {state:'undetermined',reason,claim:view.claim(c,r)};
   const [lo,hi]=learnedBounds(placed(c,JSON.parse(r.learned)));
   if(hi<=position)return {state:'recorded',claim:view.claim(c,r)};
   if(lo<=position)return {state:'undetermined',reason:'position',claim:view.claim(c,r)};
  }
  return {state:'unrecorded'};
 }

 // ---- Views (no story text beyond what User already sees on the Memory page).
 const view={
  person(c,r){const n=names(c),k=card(c,r.card_id),evidence=parse(r.evidence);return {id:r.id,cardId:r.card_id,cardTitle:k?.title??'',cardStatus:k?.status??'missing',entityId:r.entity_id,name:n.get(r.entity_id)??'',role:r.role,
   heardFrom:r.heard_from,heardFromName:r.heard_from?n.get(r.heard_from)??'':'',state:r.state,origin:r.origin,evidence:evidence.map(e=>({...e,valid:quoteValid(c,e)})),valid:evidenceValid(c,evidence),effective:personEffective(c,r),revision:r.revision,createdAt:r.created_at,updatedAt:r.updated_at};},
  secret(c,s){const k=card(c,s.card_id),evidence=parse(s.evidence);return {id:s.id,cardId:s.card_id,cardTitle:k?.title??'',cardStatus:k?.status??'missing',state:s.state,origin:s.origin,effective:secretEffective(c,s),
   evidence:evidence.map(e=>({...e,valid:quoteValid(c,e)})),note:s.note,revision:s.revision,createdAt:s.created_at,decidedAt:s.decided_at};},
  claim(c,r){const n=names(c),evidence=parse(r.evidence),learned=placed(c,JSON.parse(r.learned)),at=recorded(c,evidence);
   return {id:r.id,secretId:r.secret_id,type:r.type,entityId:r.entity_id,name:n.get(r.entity_id)??'',value:r.value,detail:r.detail,via:r.via,counterpart:r.counterpart,counterpartName:r.counterpart?n.get(r.counterpart)??'':'',
    confidence:r.confidence,learned,learnedScene:sceneLabel(c,learned.position),recordedPosition:at,recordedScene:sceneLabel(c,at),evidence:evidence.map(e=>({...e,valid:quoteValid(c,e)})),valid:evidenceValid(c,evidence),
    change:r.change,base:r.base,prev:r.prev,state:r.state,origin:r.origin,fromTurn:r.proposed_turn,note:r.note,revision:r.revision,createdAt:r.created_at,decidedAt:r.decided_at,secretChanged:secretChanged(r)};}
 };
 // Author view for the Memory page (design 6.3). Pending first, in story order.
 function overview(c,{show=false,synced=false}={}){
  if(!synced)reconcile(c);
  const secrets=db.prepare("SELECT * FROM memory_secrets WHERE conversation=? AND state<>'rejected' ORDER BY rowid").all(c);
  const claims=db.prepare('SELECT * FROM memory_secret_claims WHERE conversation=? ORDER BY rowid').all(c);
  const links=db.prepare("SELECT * FROM memory_card_people WHERE conversation=? AND state<>'revoked' ORDER BY rowid").all(c);
  const queue=[...secrets.filter(s=>s.state==='candidate').map(s=>({kind:'secret',...view.secret(c,s)})),
   ...claims.filter(r=>r.state==='candidate').map(r=>{const v=view.claim(c,r),cur=current(c,r.secret_id,r.type,r.entity_id),s=secretRow(c,r.secret_id);
    return {kind:'claim',...v,cardTitle:card(c,s.card_id)?.title??'',secretState:s.state,current:cur?{...view.claim(c,cur.claim),needsReview:cur.state==='needs_review',reviewReason:cur.reason??null}:null,baseChanged:(r.base||null)!==(cur?.claim.id||null)};})
    .sort((a,b)=>a.secretId.localeCompare(b.secretId)||a.name.localeCompare(b.name,'zh')||learnedBounds(a.learned)[0]-learnedBounds(b.learned)[0]||a.createdAt.localeCompare(b.createdAt)),
   ...links.filter(r=>r.state==='review').map(r=>({kind:'person',...view.person(c,r)}))];
  const list=secrets.map(s=>{const mine=claims.filter(r=>r.secret_id===s.id),who=[...new Set(mine.map(r=>r.entity_id))];
   return {...view.secret(c,s),people:who.map(e=>({entityId:e,name:names(c).get(e)??'',...Object.fromEntries(['knowledge','promise'].map(type=>{const cur=current(c,s.id,type,e);
    return [type,{current:cur?{...view.claim(c,cur.claim),needsReview:cur.state==='needs_review',reviewReason:cur.reason??null}:null,history:chain(c,s.id,type,e).slice(1).map(r=>view.claim(c,r)),
     candidates:mine.filter(r=>r.entity_id===e&&r.type===type&&r.state==='candidate').map(r=>view.claim(c,r)),
     audit:mine.filter(r=>r.entity_id===e&&r.type===type&&['revised','retracted','rejected'].includes(r.state)).map(r=>view.claim(c,r))}];}))}))};});
  const needsReview=list.reduce((n,s)=>n+s.people.filter(p=>p.knowledge.current?.needsReview||p.promise.current?.needsReview).length,0);
  return {show:show||Boolean(secrets.length||claims.length||links.length),pending:queue.length,needsReview,people:people(c),queue,secrets:list,participants:links.map(r=>view.person(c,r))};
 }

 // ---- Daily read (design 6.1). People present or mentioned: named in the
 // given texts (most recent first), plus the two leads when they are registered.
 // cut (evaluation only): a person exists once one of their active cards was written before it.
 function present(c,texts,{cut=null}={}){
  const atCut=p=>cut==null||db.prepare("SELECT l.card_id FROM story_card_entities l JOIN story_cards k ON k.id=l.card_id WHERE l.entity_id=? AND k.status='active'").all(p.id).some(x=>cardWrittenBefore(x.card_id,cut));
  const found=mentionedEntities(db,c,texts.filter(Boolean)),known=new Map(people(c).filter(atCut).map(p=>[p.id,p]));
  const leads=[...new Set(protagonists().map(n=>db.prepare('SELECT entity_id FROM story_entity_aliases WHERE conversation=? AND alias=?').get(c,identityKey(n))?.entity_id).filter(id=>known.has(id)))].slice(0,knowledgeLimits.protagonists);
  const rest=found.map(p=>p.id).filter(id=>known.has(id)&&!leads.includes(id)).slice(0,knowledgeLimits.people-leads.length);
  return [...rest,...leads].map(id=>known.get(id));
 }
 const viaText=(v,n)=>({experienced:'亲历',witnessed:'亲眼目睹',told:'被'+n+'告知',heard:'从'+n+'那里听说',inferred:'自己推断'})[v]||'';
 function stateText(k){
  if(!k)return '未记录：按未知处理';
  if(k.state==='needs_review')return k.reason==='secret_changed'?'秘密的内容改过了、待 User 复核：按未知处理':k.reason==='position'?'在这个剧情位置是否已经知道无法确定：按未知处理':'记录的来源已变化、待 User 复核：按未知处理';
  const r=k.claim,via=viaText(r.via,r.counterpartName),fixed=r.change==='in_story_correction'?'（故事中已更正）':'';
  return ({knows:'知道'+(via?'（'+via+'）':''),suspects:'怀疑'+(via?'（'+via+'）':'')+'，未证实：不要让他把它当作确定的事',misbelieves:'误信：'+r.detail+'（他按这个错误认识行事）',unaware:'明确不知道（User 确认）'})[r.value]+fixed;
 }
 function promiseText(k){
  if(!k)return '';if(k.state==='needs_review')return k.reason==='secret_changed'?'｜秘密的内容改过了，保密承诺待复核':k.reason==='position'?'｜这时是否已答应保密无法确定':'｜保密承诺的来源已变化，待复核';
  const r=k.claim;return ({active:'｜答应'+(r.counterpartName?'对'+r.counterpartName:'')+'保密'+(r.detail?'：'+r.detail:''),released:'｜保密承诺已解除',broken:'｜曾答应保密，后来违背了'})[r.value];
 }
 // delivered: card IDs already in this turn's context; relevant: retrieval
 // order. cost(item) must match context(). Candidates never appear (R02).
 // asOf (evaluation only): a story position cut; each person's state is the one they had then.
 function constraints(c,{texts=[],delivered=new Set(),relevant=[],budget=knowledgeLimits.budget,cost,asOf=null}){
  const here=present(c,texts,{cut:asOf}),trace={people:here.map(p=>p.id),secrets:[],claims:[],unrecorded:0,needsReview:0,overflow:0,total:0};
  if(!here.length)return {item:null,trace};
  const rank=new Map(relevant.map((id,i)=>[id,i])),links=participantCards(c,{cut:asOf}),n=names(c);
  const state=(s,type,p)=>asOf==null?current(c,s.id,type,p.id):currentAt(c,s.id,type,p.id,asOf);
  // At a cut, both the secret card and the mark itself must already be written (ASTRA H02).
  const blocks=effectiveSecrets(c).filter(s=>asOf==null||cardWrittenBefore(s.card_id,asOf)&&writtenBefore(c,s.evidence,asOf)).map(s=>{
   const rows=here.map(p=>({p,k:state(s,'knowledge',p),pr:state(s,'promise',p)}));
   const retrieved=delivered.has(s.card_id)||(rank.get(s.card_id)??Infinity)<knowledgeLimits.retrievedRank;
   const recordedHere=rows.some(x=>x.k||x.pr),linked=here.some(p=>links.get(p.id)?.has(s.card_id));
   return {s,rows,retrieved,order:retrieved?0:recordedHere?1:linked?2:3,rank:rank.get(s.card_id)??Infinity};
  }).filter(b=>b.order<3).sort((a,b)=>a.order-b.order||a.rank-b.rank||a.s.seq-b.s.seq);
  trace.total=blocks.length;
  const named=k=>k&&{...k,claim:{...k.claim,counterpartName:k.claim.counterpart?n.get(k.claim.counterpart)??'':''}};
  const render=b=>{const k=card(c,b.s.card_id);return ['【秘密】'+k.title+(delivered.has(k.id)?'':'（细节需要时用 recall_memory 查「'+k.title.slice(0,40)+'」）'),
   ...b.rows.map(x=>'· '+x.p.name+'：'+stateText(named(x.k))+promiseText(named(x.pr)))];};
  const item=lines=>({id:'secret-knowledge',kind:'context',fact_key:'story.secret_knowledge',title:knowledgeTitle,body:lines.join('\n')});
  const overflowLine=m=>`另有 ${m} 项秘密认知约束未列出：涉及其他秘密时，相关角色按未知处理`;
  const fits=lines=>cost(item(lines))<=budget,lines=[];
  for(const [i,b] of blocks.entries()){
   const rest=blocks.length-i-1,next=[...lines,...render(b)];
   if(i>=knowledgeLimits.secrets||!fits(rest?[...next,overflowLine(rest)]:next)){trace.overflow=blocks.length-i;break;}
   lines.push(...render(b));trace.secrets.push({id:b.s.id,revision:b.s.revision});
   for(const x of b.rows){for(const k of [x.k,x.pr])if(k)trace.claims.push({id:k.claim.id,revision:k.claim.revision});if(!x.k)trace.unrecorded++;if(x.k?.state==='needs_review'||x.pr?.state==='needs_review')trace.needsReview++;}
  }
  if(trace.overflow)lines.push(overflowLine(trace.overflow));
  return {item:lines.length&&fits(lines)?item(lines):null,trace};
 }

 // ---- Chat proposals (knowledgeProposals switch): candidates only. The quote
 // comes from User's current message (captured as a source) or an existing
 // valid source of this story. Learned position: at the quote, before it
 // (a retold past event) or unknown.
 function proposeFromChat(c,args,turn,{captureUser}){
  if(!turn||turn.conversation_id!==c||turn.user_deleted)fail('候选只能在本故事的聊天中提出。');
  const quote=String(args?.quote??'');if(quote.trim().length<4||quote.length>300)fail('quote 需要逐字引用 4 到 300 字的原文。');
  const src=turn.user_text.includes(quote)?captureUser(c,turn.id):db.prepare('SELECT id FROM story_sources WHERE conversation=? AND valid=1 AND instr(body,?)>0 ORDER BY position DESC,rowid DESC LIMIT 1').get(c,quote)?.id;
  if(!src)fail('quote 必须逐字出自 User 本轮的消息或本故事已有的原文。');
  const evidence=[{source:src,quote}],learned={mode:({at_quote:'at',before_quote:'before',unknown:'unknown'})[args?.learned??'at_quote']??fail('learned 无效。')};
  return atomic('memory_knowledge_chat',()=>{
   const secret=proposeSecret(c,{cardId:args?.card_id},{origin:'model',turn:turn.id});
   const record=args?.record==='promise'?'promise':args?.record==='knowledge'?'knowledge':fail('record 无效。');
   const claim=proposeClaim(c,{secretId:secret.id,type:record,person:args?.person,value:record==='knowledge'?args?.awareness:args?.promise,
    detail:record==='knowledge'?args?.misbelief:args?.promise_detail,via:record==='knowledge'?args?.via:undefined,counterpart:record==='knowledge'?args?.from:args?.promise_to,
    confidence:args?.confidence,change:args?.change??'story',evidence,learned},{origin:'model',turn:turn.id});
   return {candidate:true,secretId:secret.id,secretState:secret.state,claimId:claim.id,unchanged:Boolean(claim.unchanged),
    note:'已作为候选提交给 User，她确认后才生效；在此之前这个角色沿用已确认的状态。'};
  });
 }

 // ---- Validated import (spec 9.5): everything lands as a candidate or for
 // review; each item stands alone; identical content is not duplicated.
 function importCandidates(c,payload,{dryRun=false}={}){
  if(payload?.format!=='roche-knowledge-candidates-v1'||!Array.isArray(payload.items))fail('导入格式应为 roche-knowledge-candidates-v1。');
  if(payload.items.length>500)fail('一次最多导入 500 项。');
  reconcile(c);const report={dryRun,accepted:0,unchanged:0,rejected:[]};
  db.exec('SAVEPOINT memory_knowledge_import');batch=true;
  try{
   for(const [index,item] of payload.items.entries()){
    db.exec('SAVEPOINT memory_knowledge_item');
    try{
     let result;const opts={origin:'import'};
     if(item?.type==='person')result=setPerson(c,{cardId:item.card,person:item.person,role:item.role,heardFrom:item.heardFrom,evidence:item.evidence},opts);
     else if(item?.type==='secret')result=proposeSecret(c,{cardId:item.card,evidence:item.evidence},opts);
     else if(['knowledge','promise'].includes(item?.type)){const secret=proposeSecret(c,{cardId:item.card},opts),k=item.type==='knowledge';
      result=proposeClaim(c,{secretId:secret.id,type:item.type,person:item.person,value:k?item.awareness:item.status,detail:k?item.misbelief:item.detail,via:k?item.via:undefined,counterpart:k?item.from:item.to,
       confidence:item.confidence,learned:item.learned,evidence:item.evidence,change:item.change??'story'},opts);}
     else fail('未知的导入类型。');
     db.exec('RELEASE memory_knowledge_item');result.unchanged?report.unchanged++:report.accepted++;
    }catch(error){db.exec('ROLLBACK TO memory_knowledge_item; RELEASE memory_knowledge_item');report.rejected.push({index,reason:error instanceof ChatError?error.message:'内部错误'});}
   }
   db.exec(dryRun?'ROLLBACK TO memory_knowledge_import; RELEASE memory_knowledge_import':'RELEASE memory_knowledge_import');
  }catch(error){db.exec('ROLLBACK TO memory_knowledge_import; RELEASE memory_knowledge_import');throw error;}
  finally{batch=false;}
  return report;
 }

 return {
  people,participantCards,secretCards,constraints,stateAt,cardWrittenBefore,overview,
  setPerson,decidePerson,proposeSecret,decideSecret,proposeClaim,decideClaim,proposeFromChat,importCandidates,
  // A version of everything the daily read depends on, for traces and caches.
  version:c=>fingerprint(JSON.stringify([db.prepare('SELECT s.id,s.revision,s.state,k.revision card FROM memory_secrets s LEFT JOIN story_cards k ON k.id=s.card_id WHERE s.conversation=? ORDER BY s.id').all(c),db.prepare("SELECT id,revision FROM memory_secret_claims WHERE conversation=? AND state='confirmed' ORDER BY id").all(c),db.prepare('SELECT id,revision,state FROM memory_card_people WHERE conversation=? ORDER BY id').all(c)])).slice(0,16),
  export:()=>Object.fromEntries(['memory_card_people','memory_secrets','memory_secret_claims','memory_knowledge_events'].map(t=>[t,db.prepare(`SELECT x.* FROM ${t} x JOIN conversations v ON v.id=x.conversation WHERE v.deleted=0`).all()]))
 };
}
