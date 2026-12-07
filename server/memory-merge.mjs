// Memory stage three, round one (docs/memory-stage3-design.md §2, §11): local
// duplicate detection, merges User confirms, undo, and split-back when a source
// dies. Nothing here calls a model, and nothing merges by itself in this round
// (ASTRA D34): "contained" pairs are only marked as shadow auto candidates.
// New tables only; they reference stories, never cards, so a purged card leaves
// its merge record behind as a tombstone (ASTRA D32).
import {randomUUID,createHash} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
const now=()=>new Date().toISOString();
const fail=message=>{throw new ChatError(message);};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Only these kinds merge in round one: no plans, agreements, canon or identity
// cards, so no plan state or effective text has to be reconciled (ASTRA D33).
export const mergeKinds=['event','detail','feeling','state'];
// Provisional nomination thresholds for the local model in use (bge-m3 chunk
// vectors, mean-pooled; on the 2026-10-25 backup no pair reached 0.90, 11 pairs
// were at 0.85 or above). ASTRA6 calibrates them on labelled data; they only
// nominate and never authorise a merge (spec 7.1, ASTRA D34).
export const mergeThresholds={semantic:.85,semanticWithOverlap:.75,bigramWithOverlap:.5};
// Sentences are compared after removing spacing and plain punctuation, keeping
// marks that change a value (1.5 vs 15, 10:30, +/-, %, currency, comparisons).
export function mergeNormal(text){
 const t=[...String(text??'').normalize('NFKC').toLowerCase()];let out='';
 t.forEach((ch,i)=>{if(/\s/u.test(ch))return;
  if(/[\p{P}\p{S}]/u.test(ch)){const digit=x=>/\d/u.test(t[x]||''),kept=/[\p{Sm}\p{Sc}%‰]/u.test(ch)||digit(i-1)&&digit(i+1)||/[-‐‑‒–—]/u.test(ch)&&digit(i+1);if(!kept)return;}
  out+=ch;});
 return out;
}
export const sentences=text=>String(text??'').split(/(?<=[。！？!?；;\n])/u).map(x=>x.trim()).filter(x=>mergeNormal(x).length>=2);
// Whole sentences only (ASTRA M01): a sentence of `inner` counts as present when
// `outer` has the very same sentence after normalising, never when it merely
// sits inside a longer one ("甲答应乙保密" is not in "并非甲答应乙保密").
const sentenceSet=text=>new Set(sentences(text).map(mergeNormal));
export const containedIn=(inner,outer)=>{const have=sentenceSet(outer),list=sentences(inner);return list.length>0&&list.every(s=>have.has(mergeNormal(s)));};
// The draft keeps the fuller card's text and appends, in order, the other card's
// sentences that it does not already have word for word. It never drops a
// sentence for looking similar and never truncates (ASTRA D31).
export function mergeDraft(keepBody,otherBody){
 const have=sentenceSet(keepBody),extra=sentences(otherBody).filter(s=>!have.has(mergeNormal(s)));
 return extra.length?keepBody.replace(/\s+$/u,'')+'\n'+extra.join(''):keepBody;
}
const bigrams=text=>{const t=mergeNormal(text),g=new Set();for(let i=0;i<t.length-1;i++)g.add(t.slice(i,i+2));return g;};
const references=[['story_selection_jobs','card_id',null],['phone_saved_memory','card_id',null],['tool_receipts','entry_id',"action='remember'"]];

const saliences=['routine','lasting','core'];
// The kept card's emphasis after merging two cards: pinned if either was, cold only if both
// were, the higher protection, salience and priority.
export const mergedMeta=(km,om)=>({activity:[km.activity,om.activity].includes('pinned')?'pinned':km.activity==='cold'&&om.activity==='cold'?'cold':'normal',
 protected:Math.max(km.protected,om.protected),salience:saliences[Math.max(saliences.indexOf(km.salience),saliences.indexOf(om.salience))]??km.salience,priority:Math.max(km.priority,om.priority)});

export function createMemoryMerge(db){
 db.exec(`CREATE TABLE IF NOT EXISTS memory_merge_candidates(
  id TEXT PRIMARY KEY,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  a_id TEXT NOT NULL,a_revision INTEGER NOT NULL,a_meta INTEGER NOT NULL,a_evidence TEXT NOT NULL,
  b_id TEXT NOT NULL,b_revision INTEGER NOT NULL,b_meta INTEGER NOT NULL,b_evidence TEXT NOT NULL,
  class TEXT NOT NULL,signals TEXT NOT NULL,keep_id TEXT NOT NULL,auto_eligible INTEGER NOT NULL,
  state TEXT NOT NULL,revision INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(conversation,a_id,b_id));
 CREATE INDEX IF NOT EXISTS memory_merge_candidates_open ON memory_merge_candidates(conversation,state);
 CREATE TABLE IF NOT EXISTS memory_merge_verdicts(conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  pair TEXT NOT NULL,verdict TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(conversation,pair));
 CREATE TABLE IF NOT EXISTS memory_merges(
  id TEXT PRIMARY KEY,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  keep_id TEXT NOT NULL,keep_before TEXT NOT NULL,keep_after_revision INTEGER NOT NULL,members TEXT NOT NULL,
  rewired TEXT NOT NULL,origin TEXT NOT NULL,candidate_id TEXT,state TEXT NOT NULL,revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS memory_merges_state ON memory_merges(conversation,state);`);
 const card=id=>db.prepare('SELECT * FROM story_cards WHERE id=?').get(id);
 const meta=id=>db.prepare('SELECT * FROM story_card_lifecycle WHERE card_id=?').get(id);
 const evidenceOf=id=>db.prepare('SELECT source_id,quote FROM story_evidence WHERE card_id=? ORDER BY source_id,quote').all(id);
 const evidenceKey=id=>digest(evidenceOf(id).map(e=>[e.source_id,e.quote]));
 const sourceValid=id=>db.prepare('SELECT valid FROM story_sources WHERE id=?').get(id)?.valid===1;
 const entityOf=id=>db.prepare('SELECT entity_id FROM story_card_entities WHERE card_id=?').get(id)?.entity_id??null;
 const pairKey=(a,b)=>digest([[a.id,a.revision],[b.id,b.revision]].sort((x,y)=>x[0].localeCompare(y[0])));
 // Cards already in an applied merge do not merge again (no nesting in round one).
 const merged=c=>{const ids=new Set();for(const m of db.prepare("SELECT keep_id,members FROM memory_merges WHERE conversation=? AND state='applied'").all(c)){ids.add(m.keep_id);for(const x of JSON.parse(m.members))ids.add(x.id);}return ids;};
 // Cards carrying stage-two links (secret marks, participants) never merge in
 // round one, so a card id swap can never widen what a secret allows (ASTRA D33).
 // Members of a confirmed event group stay separate too (design §11, D33).
 const grouped=c=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='memory_event_group_members'").get()?db.prepare("SELECT m.card_id FROM memory_event_group_members m JOIN memory_event_groups g ON g.id=m.group_id WHERE g.conversation=? AND g.state='active'").all(c):[];
 const linked=c=>new Set([...db.prepare("SELECT card_id FROM memory_secrets WHERE conversation=? AND state IN ('candidate','confirmed')").all(c),...db.prepare("SELECT card_id FROM memory_card_people WHERE conversation=? AND state='active'").all(c),...grouped(c)].map(r=>r.card_id));
 function eligible(c){
  const skip=new Set([...merged(c),...linked(c)]);
  return db.prepare(`SELECT c.*,m.revision meta_revision,m.activity FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id
   WHERE c.conversation=? AND c.status='active' AND c.locked=0 AND c.kind IN (${mergeKinds.map(()=>'?').join(',')})
   AND c.fact_key NOT LIKE 'character.identity.%' AND c.fact_key<>'story.current_scene'`).all(c,...mergeKinds).filter(r=>!skip.has(r.id));
 }
 // Mean of a card's chunk vectors, only when the stored vectors match its revision.
 function vectors(c,rows){
  const model=db.prepare('SELECT model,count(*) n FROM story_semantic_vectors WHERE conversation=? GROUP BY model ORDER BY n DESC LIMIT 1').get(c)?.model;if(!model)return new Map();
  const out=new Map();out.model=model;
  for(const r of rows){const v=db.prepare('SELECT revision,vectors FROM story_semantic_vectors WHERE card_id=? AND model=?').get(r.id,model);if(!v||v.revision!==r.revision)continue;
   let chunks;try{chunks=JSON.parse(v.vectors);}catch{continue;}if(!Array.isArray(chunks)||!chunks.length)continue;
   const mean=new Float64Array(chunks[0].length);for(const ch of chunks)ch.forEach((x,i)=>{mean[i]+=x;});
   const norm=Math.hypot(...mean)||1;out.set(r.id,mean.map(x=>x/norm));}
  return out;
 }
 const cosine=(a,b)=>{let s=0;for(let i=0;i<a.length;i++)s+=a[i]*b[i];return s;};
 // Two cards quote overlapping text of the same source.
 function overlap(a,b){
  for(const x of evidenceOf(a))for(const y of evidenceOf(b)){if(x.source_id!==y.source_id)continue;
   const body=db.prepare('SELECT body FROM story_sources WHERE id=?').get(x.source_id)?.body||'',i=body.indexOf(x.quote),j=body.indexOf(y.quote);
   if(i>=0&&j>=0&&i<j+y.quote.length&&j<i+x.quote.length)return true;}
  return false;
 }
 function judge(c,a,b,vec){
  if(a.kind!==b.kind&&!(['event','detail'].includes(a.kind)&&['event','detail'].includes(b.kind)))return null;
  const ea=entityOf(a.id),eb=entityOf(b.id);if(ea&&eb&&ea!==eb)return null;
  const aInB=containedIn(a.body,b.title+'\n'+b.body),bInA=containedIn(b.body,a.title+'\n'+a.body);
  const ga=bigrams(a.title+a.body),gb=bigrams(b.title+b.body);let shared=0;for(const x of ga)if(gb.has(x))shared++;
  const bigram=shared/Math.max(1,Math.min(ga.size,gb.size)),semantic=vec.has(a.id)&&vec.has(b.id)?cosine(vec.get(a.id),vec.get(b.id)):null,quotes=overlap(a.id,b.id);
  const contained=aInB||bInA,similar=quotes&&((semantic??0)>=mergeThresholds.semanticWithOverlap||bigram>=mergeThresholds.bigramWithOverlap)||(semantic??0)>=mergeThresholds.semantic;
  if(!contained&&!similar)return null;
  // Keep the card that carries the entity link, else the containing or fuller one.
  const keep=ea?a:eb?b:aInB?b:bInA?a:b.body.length>a.body.length?b:a;
  return {klass:contained?'contained':'similar',keep,signals:{contained:aInB?'a_in_b':bInA?'b_in_a':null,overlap:quotes,bigram:Math.round(bigram*1000)/1000,semantic:semantic==null?null:Math.round(semantic*1000)/1000,model:semantic==null?null:vec.model}};
 }
 // Local detection for one story. Returns the number of open candidates.
 function detect(c){
  const rows=eligible(c),vec=vectors(c,rows),at=now(),found=new Set();
  // Pairs worth judging: shared rare bigrams, a shared source, or close vectors.
  const index=new Map(),grams=rows.map(r=>bigrams(r.title+r.body));
  grams.forEach((g,i)=>{for(const x of g){if(!index.has(x))index.set(x,[]);index.get(x).push(i);}});
  const pairs=new Set(),add=(i,j)=>{if(i!==j)pairs.add(i<j?i+':'+j:j+':'+i);};
  grams.forEach((g,i)=>{const count=new Map();for(const x of g){const list=index.get(x);if(list.length>40)continue;for(const j of list)if(j>i)count.set(j,(count.get(j)||0)+1);}
   for(const [j,n] of count)if(n>=Math.min(8,Math.ceil(Math.min(g.size,grams[j].size)*.3)))add(i,j);});
  const at2=new Map(rows.map((r,i)=>[r.id,i]));
  for(const r of db.prepare(`SELECT a.card_id x,b.card_id y FROM story_evidence a JOIN story_evidence b ON a.source_id=b.source_id AND a.card_id<b.card_id`).all())if(at2.has(r.x)&&at2.has(r.y))add(at2.get(r.x),at2.get(r.y));
  if(vec.size)for(let i=0;i<rows.length;i++){const a=vec.get(rows[i].id);if(!a)continue;for(let j=i+1;j<rows.length;j++){const b=vec.get(rows[j].id);if(b&&cosine(a,b)>=mergeThresholds.semanticWithOverlap)add(i,j);}}
  for(const key of pairs){
   const [i,j]=key.split(':').map(Number);let [a,b]=[rows[i],rows[j]];if(a.id>b.id)[a,b]=[b,a];
   if(db.prepare('SELECT 1 FROM memory_merge_verdicts WHERE conversation=? AND pair=?').get(c,pairKey(a,b)))continue;
   const verdict=judge(c,a,b,vec);if(!verdict)continue;
   const old=db.prepare('SELECT * FROM memory_merge_candidates WHERE conversation=? AND a_id=? AND b_id=?').get(c,a.id,b.id);found.add(a.id+':'+b.id);
   const same=old&&old.a_revision===a.revision&&old.b_revision===b.revision&&old.a_meta===a.meta_revision&&old.b_meta===b.meta_revision;
   const values=[a.revision,a.meta_revision,evidenceKey(a.id),b.revision,b.meta_revision,evidenceKey(b.id),verdict.klass,JSON.stringify(verdict.signals),verdict.keep.id,verdict.klass==='contained'&&verdict.signals.overlap?1:0];
   if(!old)db.prepare('INSERT INTO memory_merge_candidates VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),c,a.id,values[0],values[1],values[2],b.id,values[3],values[4],values[5],values[6],values[7],values[8],values[9],'open',1,at,at);
   else if(old.state!=='merged'&&(!same||old.state==='stale'))db.prepare("UPDATE memory_merge_candidates SET a_revision=?,a_meta=?,a_evidence=?,b_revision=?,b_meta=?,b_evidence=?,class=?,signals=?,keep_id=?,auto_eligible=?,state=CASE WHEN ?=1 AND state='later' THEN 'later' ELSE 'open' END,revision=revision+1,updated_at=? WHERE id=?").run(...values,same?1:0,at,old.id);
  }
  // Candidates that no longer qualify (a card changed, merged or left) go stale.
  for(const r of db.prepare("SELECT id,a_id,b_id FROM memory_merge_candidates WHERE conversation=? AND state IN ('open','later')").all(c))
   if(!found.has(r.a_id+':'+r.b_id))db.prepare("UPDATE memory_merge_candidates SET state='stale',revision=revision+1,updated_at=? WHERE id=?").run(at,r.id);
  return db.prepare("SELECT count(*) n FROM memory_merge_candidates WHERE conversation=? AND state='open'").get(c).n;
 }
 const cardView=r=>r&&{id:r.id,kind:r.kind,title:r.title,body:r.body,revision:r.revision,status:r.status,activity:meta(r.id)?.activity??null};
 function candidateView(r){
  const a=card(r.a_id),b=card(r.b_id),keep=r.keep_id===r.a_id?a:b,other=keep===a?b:a;
  const activities=[meta(a?.id)?.activity,meta(b?.id)?.activity],draft=keep&&other?mergeDraft(keep.body,other.body):'';
  return {id:r.id,revision:r.revision,state:r.state,class:r.class,autoEligible:Boolean(r.auto_eligible),signals:JSON.parse(r.signals),keepId:r.keep_id,
   cards:[cardView(a),cardView(b)],draft:{title:keep?.title??'',body:draft,characters:draft.length,tooLong:draft.length>1800},
   activityAfter:activities.includes('pinned')?'pinned':activities.every(x=>x==='cold')?'cold':'normal',mixedCold:activities.includes('cold')&&!activities.every(x=>x==='cold')};
 }
 // The kept card's text is untouched since the merge: same revision (offset by one when a
 // source died and invalidated it).
 const untouched=(m,k,offset=0)=>Boolean(k)&&k.revision===m.keep_after_revision+offset;
 // Its emphasis (pinned, cold, protected, salience, priority) is still what the merge set.
 // New records carry that state; for older ones it is rebuilt from the two pre-merge
 // lifecycle snapshots the merge itself wrote (ASTRA M04). When neither is available the
 // state is unknown, and unknown never counts as unchanged: undo stops for User, and a
 // split-back leaves the kept card's emphasis as it is.
 const afterMetaOf=m=>{const before=JSON.parse(m.keep_before);if(before.afterMeta&&typeof before.afterMeta==='object')return before.afterMeta;
  const snap=id=>{const r=id&&db.prepare('SELECT snapshot FROM story_lifecycle_versions WHERE card_id=? AND reason=?').get(id,'合并前快照（merge:'+m.id+'）');return r?JSON.parse(r.snapshot):null;};
  const km=snap(m.keep_id),om=snap(JSON.parse(m.members)[0]?.id);return km&&om?mergedMeta(km,om):null;};
 const metaSame=(m,k)=>{const a=afterMetaOf(m);if(!a)return false;const x=meta(k.id);return Boolean(x)&&['activity','protected','salience','priority'].every(f=>x[f]===a[f]);};
 const mergeView=m=>{const keep=card(m.keep_id),before=JSON.parse(m.keep_before);
  return {id:m.id,revision:m.revision,state:m.state,origin:m.origin,createdAt:m.created_at,updatedAt:m.updated_at,keepId:m.keep_id,keepTitle:keep?.title??before.title,
   members:JSON.parse(m.members).map(x=>({id:x.id,title:card(x.id)?.title??x.title})),
   undoable:m.state==='applied'&&keep?.status==='active'&&untouched(m,keep)&&metaSame(m,keep)};};
 // ---- Merge (User confirmed). One transaction; every input re-checked first.
 function apply(c,r,{title,body}){
  const a=card(r.a_id),b=card(r.b_id);
  const fresh=(x,rev,mrev,ev)=>x&&x.conversation===c&&x.status==='active'&&x.revision===rev&&meta(x.id)?.revision===mrev&&evidenceKey(x.id)===ev;
  if(!fresh(a,r.a_revision,r.a_meta,r.a_evidence)||!fresh(b,r.b_revision,r.b_meta,r.b_evidence))fail('这两张卡在建议生成后改过了，请刷新后重新检查。');
  const ok=new Set(eligible(c).map(x=>x.id));if(!ok.has(a.id)||!ok.has(b.id))fail('这两张卡现在不能合并（已参与合并、带秘密或人物关联，或类型不支持）。');
  const keep=r.keep_id===a.id?a:b,other=keep===a?b:a;
  title=String(title??keep.title).trim();body=String(body??mergeDraft(keep.body,other.body)).trim();
  if(!title||title.length>100)fail('标题不能为空，也不能超过 100 字。');
  if(!body)fail('合并后的文字不能为空。');
  if(body.length>1800)fail('合并后的文字超过 1800 字，不会截断；请保留分卡，或手动改短。');
  // Evidence union per source, combined losslessly (as the reviewed-merge script does).
  const collected=new Map();
  for(const e of [...evidenceOf(keep.id),...evidenceOf(other.id)]){
   const s=db.prepare('SELECT * FROM story_sources WHERE id=?').get(e.source_id);
   if(!s||s.valid!==1||s.conversation!==c||!s.body.includes(e.quote))fail('有一条原文已失效，不能合并；请刷新。');
   if(!collected.has(s.id))collected.set(s.id,{s,quotes:new Set()});collected.get(s.id).quotes.add(e.quote);
  }
  if(collected.size>16)fail('合并后的原文来源超过 16 条，不能合并。');
  const evidence=[...collected.values()].map(({s,quotes})=>{const list=[...quotes],starts=list.map(q=>s.body.indexOf(q)),ends=list.map((q,i)=>starts[i]+q.length);
   const quote=s.body.slice(Math.min(...starts),Math.max(...ends));if(quote.length>1800)fail('同一段原文的引文合并后过长，不能合并。');return {source_id:s.id,quote};});
  const km=meta(keep.id),om=meta(other.id),at=now(),id=randomUUID();
  const patch=mergedMeta(km,om);
  db.exec('SAVEPOINT memory_merge');try{
   for(const x of [keep,other])db.prepare('INSERT OR IGNORE INTO story_versions VALUES (?,?,?)').run(x.id,x.revision,JSON.stringify(x));
   for(const [x,m] of [[keep,km],[other,om]])db.prepare('INSERT OR IGNORE INTO story_lifecycle_versions VALUES (?,?,?,?,?)').run(x.id,m.revision,JSON.stringify(m),'合并前快照（merge:'+id+'）',at);
   // Recency is kept: housekeeping must not make an old event look new.
   db.prepare('UPDATE story_cards SET title=?,body=?,revision=revision+1 WHERE id=?').run(title,body,keep.id);
   db.prepare('UPDATE story_card_lifecycle SET activity=?,protected=?,salience=?,priority=?,revision=revision+1 WHERE card_id=?').run(patch.activity,patch.protected,patch.salience,patch.priority,keep.id);
   for(const e of evidence)db.prepare('INSERT INTO story_evidence VALUES (?,?,?) ON CONFLICT(card_id,source_id) DO UPDATE SET quote=excluded.quote').run(keep.id,e.source_id,e.quote);
   db.prepare("UPDATE story_cards SET status='archived',reason=?,revision=revision+1 WHERE id=?").run('合并进「'+title.slice(0,40)+'」（merge:'+id+'）',other.id);
   const suppressed=db.prepare('INSERT OR IGNORE INTO story_suppressed VALUES (?,?)').run(c,other.body).changes===1;
   // Every reference moved to the kept card is recorded, so undo can move it back.
   const rewired=[];
   for(const [table,column,where] of references){
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
    for(const row of db.prepare(`SELECT rowid AS row_key FROM ${table} WHERE ${column}=?${where?' AND '+where:''}`).all(other.id)){
     db.prepare(`UPDATE ${table} SET ${column}=? WHERE rowid=?`).run(keep.id,row.row_key);rewired.push({table,column,rowid:row.row_key,from:other.id});}
   }
   for(const f of db.prepare("SELECT id,expected FROM memory_feedback WHERE conversation=? AND instr(expected,?)>0").all(c,other.id)){
    const before=JSON.parse(f.expected),after=[...new Map(before.map(e=>e.id===other.id?{...e,id:keep.id}:e).map(e=>[e.id,e])).values()];
    db.prepare('UPDATE memory_feedback SET expected=?,revision=revision+1,updated_at=? WHERE id=?').run(JSON.stringify(after),at,f.id);rewired.push({table:'memory_feedback',id:f.id,before:f.expected,after:JSON.stringify(after)});
   }
   // The kept card as it was, with its own evidence, so it can be restored exactly.
   const keepBefore={revision:keep.revision,title:keep.title,body:keep.body,reason:keep.reason,meta:{activity:km.activity,protected:km.protected,salience:km.salience,priority:km.priority},evidence:r.keepEvidence,
    // The kept card's emphasis right after the merge. The lifecycle revision alone cannot
    // tell User's change from housekeeping (a dead time anchor is cleared automatically),
    // so the fields she controls are compared (ASTRA M02).
    afterMeta:patch};
   db.prepare('INSERT INTO memory_merges VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,c,keep.id,JSON.stringify(keepBefore),keep.revision+1,
    JSON.stringify([{id:other.id,title:other.title,beforeRevision:other.revision,afterRevision:other.revision+1,evidence:r.otherEvidence,suppressed}]),JSON.stringify(rewired),'anna',r.id,'applied',1,at,at);
   db.prepare("UPDATE memory_merge_candidates SET state='merged',revision=revision+1,updated_at=? WHERE id=?").run(at,r.id);
   db.exec('RELEASE memory_merge');
  }catch(e){db.exec('ROLLBACK TO memory_merge; RELEASE memory_merge');throw e;}
  return mergeView(db.prepare('SELECT * FROM memory_merges WHERE id=?').get(id));
 }
 // ---- Restoring after a merge (undo, or split-back when a source died).
 // Only what the merge still holds comes back, and only with all of its own
 // evidence still valid; restoring appends a revision (ASTRA D32).
 function restore(m,{keepCondition,state,reason}){
  const at=now(),members=JSON.parse(m.members),rewired=JSON.parse(m.rewired),before=JSON.parse(m.keep_before),restored=new Set();
  const allValid=list=>list.every(e=>sourceValid(e.source_id));
  for(const x of members){const r=card(x.id);
   if(!r||r.status!=='archived'||r.revision!==x.afterRevision||!String(r.reason).includes('merge:'+m.id)||!allValid(x.evidence))continue;
   db.prepare('INSERT OR IGNORE INTO story_versions VALUES (?,?,?)').run(r.id,r.revision,JSON.stringify(r));
   db.prepare("UPDATE story_cards SET status='active',reason=?,revision=revision+1 WHERE id=?").run(reason+'（merge:'+m.id+'）',r.id);restored.add(r.id);
   // Only the row this merge added; a user's own revocation of the same text stays.
   if(x.suppressed&&!db.prepare("SELECT 1 FROM story_cards WHERE conversation=? AND body=? AND status='archived' AND reason='用户撤销，不再提供给模型'").get(m.conversation,r.body))
    db.prepare('DELETE FROM story_suppressed WHERE conversation=? AND body=?').run(m.conversation,r.body);
  }
  const keep=card(m.keep_id);let keepBack=false;
  if(keep&&keepCondition(keep)&&allValid(before.evidence)){
   db.prepare('INSERT OR IGNORE INTO story_versions VALUES (?,?,?)').run(keep.id,keep.revision,JSON.stringify(keep));
   db.prepare("UPDATE story_cards SET title=?,body=?,status='active',reason=?,revision=revision+1 WHERE id=?").run(before.title,before.body,before.reason,keep.id);
   db.prepare('DELETE FROM story_evidence WHERE card_id=?').run(keep.id);
   for(const e of before.evidence)db.prepare('INSERT INTO story_evidence VALUES (?,?,?)').run(keep.id,e.source_id,e.quote);
   // A change User made to its emphasis after the merge is kept (ASTRA M02).
   const km=meta(keep.id);if(km&&metaSame(m,keep)){db.prepare('INSERT OR IGNORE INTO story_lifecycle_versions VALUES (?,?,?,?,?)').run(keep.id,km.revision,JSON.stringify(km),reason+'（merge:'+m.id+'）',at);
    db.prepare('UPDATE story_card_lifecycle SET activity=?,protected=?,salience=?,priority=?,revision=revision+1 WHERE card_id=?').run(before.meta.activity,before.meta.protected,before.meta.salience,before.meta.priority,keep.id);}
   keepBack=true;
  }
  for(const w of rewired){
   if(w.table==='memory_feedback'){const f=db.prepare('SELECT expected FROM memory_feedback WHERE id=?').get(w.id);if(f&&f.expected===w.after&&restored.size)db.prepare('UPDATE memory_feedback SET expected=?,revision=revision+1,updated_at=? WHERE id=?').run(w.before,at,w.id);continue;}
   if(restored.has(w.from))db.prepare(`UPDATE ${w.table} SET ${w.column}=? WHERE rowid=? AND ${w.column}=?`).run(w.from,w.rowid,m.keep_id);
  }
  db.prepare('UPDATE memory_merges SET state=?,revision=revision+1,updated_at=? WHERE id=?').run(state,at,m.id);
  // The pair may be suggested again once both cards are back.
  if(m.candidate_id)db.prepare("UPDATE memory_merge_candidates SET state='stale',revision=revision+1,updated_at=? WHERE id=? AND state='merged'").run(at,m.candidate_id);
  return {restored:[...restored],keepRestored:keepBack};
 }
 function undo(c,{id,revision}={}){
  const m=db.prepare('SELECT * FROM memory_merges WHERE id=? AND conversation=?').get(id,c);if(!m)fail('合并记录不存在。');
  if(m.revision!==revision)fail('合并记录已变化，请刷新后重试。');if(m.state!=='applied')fail('这次合并已经撤销或拆回过了。');
  const keep=card(m.keep_id);
  if(!keep||keep.status!=='active'||!untouched(m,keep)||!metaSame(m,keep))fail('合并后的卡之后又被编辑、撤销、改过重点或冷存，或已失效，或合并前的状态无法核对，不能自动撤销；请在记忆页手动处理。');
  db.exec('SAVEPOINT memory_merge_undo');try{const out=restore(m,{keepCondition:k=>k.status==='active'&&untouched(m,k)&&metaSame(m,k),state:'undone',reason:'撤销合并后恢复'});db.exec('RELEASE memory_merge_undo');return {...mergeView(db.prepare('SELECT * FROM memory_merges WHERE id=?').get(id)),...out};}
  catch(e){db.exec('ROLLBACK TO memory_merge_undo; RELEASE memory_merge_undo');throw e;}
 }
 // After a sync: a merged card that went invalid because one of its sources
 // died is split back. The kept card's own earlier text returns if all of its
 // own sources still stand; absorbed cards whose sources stand return too; the
 // dead source takes only its own part. Idempotent: only applied merges, and
 // only when nothing else touched the kept card in between.
 function sweep(c){
  for(const m of db.prepare("SELECT * FROM memory_merges WHERE conversation=? AND state='applied'").all(c)){
   const keep=card(m.keep_id);
   if(!keep||keep.status!=='invalid'||!untouched(m,keep,1))continue;
   // All or nothing (ASTRA M03): a failure part-way leaves everything as it was and the
   // merge applied, so the next sync tries again.
   db.exec('SAVEPOINT memory_merge_split');
   try{restore(m,{keepCondition:k=>k.status==='invalid'&&untouched(m,k,1),state:'split',reason:'合并卡的一段原文没了，按合并前拆回'});db.exec('RELEASE memory_merge_split');}
   catch{db.exec('ROLLBACK TO memory_merge_split; RELEASE memory_merge_split');}
  }
 }

 return {
  detect,sweep,undo,
  overview(c){return {candidates:db.prepare("SELECT * FROM memory_merge_candidates WHERE conversation=? AND state IN ('open','later') ORDER BY state='later',auto_eligible DESC,updated_at DESC LIMIT 50").all(c).map(candidateView),
   merges:db.prepare('SELECT * FROM memory_merges WHERE conversation=? ORDER BY created_at DESC LIMIT 20').all(c).map(mergeView)};},
  decide(c,input={}){
   const r=db.prepare('SELECT * FROM memory_merge_candidates WHERE id=? AND conversation=?').get(input.id,c);if(!r)fail('这条建议不存在。');
   if(r.revision!==input.revision)fail('这条建议已变化，请刷新后重试。');if(!['open','later'].includes(r.state))fail('这条建议已经处理过了。');
   const at=now();
   if(input.decision==='not_duplicate'){
    db.prepare('INSERT OR REPLACE INTO memory_merge_verdicts VALUES (?,?,?,?)').run(c,pairKey({id:r.a_id,revision:r.a_revision},{id:r.b_id,revision:r.b_revision}),'not_duplicate',at);
    db.prepare("UPDATE memory_merge_candidates SET state='dismissed',revision=revision+1,updated_at=? WHERE id=?").run(at,r.id);return {id:r.id,state:'dismissed'};
   }
   if(input.decision==='later'){db.prepare("UPDATE memory_merge_candidates SET state='later',revision=revision+1,updated_at=? WHERE id=?").run(at,r.id);return {id:r.id,state:'later'};}
   if(input.decision!=='merge')fail('未知的处理方式。');
   const keepId=r.keep_id,otherId=keepId===r.a_id?r.b_id:r.a_id;
   return apply(c,{...r,keepEvidence:evidenceOf(keepId),otherEvidence:evidenceOf(otherId)},{title:input.title,body:input.body});
  }
 };
}
