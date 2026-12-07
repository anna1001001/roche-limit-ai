// Memory stage three, round four (docs/memory-stage3-design.md §5): conflicts.
// Round one is deterministic only: active cards of one story that share a fact
// key (identity cards: the same person) but say different things. New cards
// from the curator never get here (a clash goes to 待确认); these come from
// manual saves and older data. User decides: keep one (the others are replaced,
// as approving a reviewed card does, and the curator will not bring the same
// text back), both are right (both stay and the group stops asking; no before/after
// relation is built yet, ASTRA CX-032), or later. A verdict holds
// until one of the cards changes. Semantic contradictions need a model and are
// left until evaluation shows they are worth it.
import {createHash} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
const now=()=>new Date().toISOString();
const fail=message=>{throw new ChatError(message);};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const turnOf=position=>position==null?null:Math.floor(position/10000000);

export function createMemoryConflicts(db){
 db.exec(`CREATE TABLE IF NOT EXISTS memory_conflict_verdicts(conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  group_key TEXT NOT NULL,verdict TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(conversation,group_key))`);
 const keyOf=cards=>digest(cards.map(k=>[k.id,k.revision]).sort((a,b)=>a[0].localeCompare(b[0])));
 const position=id=>db.prepare('SELECT min(s.position) p FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=? AND s.valid=1 AND s.turn_id IS NOT NULL').get(id)?.p??null;
 const entities=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='story_card_entities'").get();
 function groups(c){
  const rows=db.prepare(`SELECT c.id,c.kind,c.title,c.body,c.fact_key,c.revision,c.updated_at${entities?',e.entity_id':',NULL entity_id'} FROM story_cards c
   ${entities?'LEFT JOIN story_card_entities e ON e.card_id=c.id':''} WHERE c.conversation=? AND c.status='active' AND c.fact_key<>'story.current_scene' ORDER BY c.updated_at`).all(c);
  const byKey=new Map();
  for(const r of rows){const k=r.fact_key.startsWith('character.identity.')&&r.entity_id?'entity:'+r.entity_id:'key:'+r.fact_key;if(!byKey.has(k))byKey.set(k,[]);byKey.get(k).push(r);}
  const out=[];
  for(const cards of byKey.values()){
   // The same text twice is a duplicate for the merge suggestions, not a conflict.
   if(cards.length<2||new Set(cards.map(k=>k.body.trim())).size<2)continue;
   const key=keyOf(cards),verdict=db.prepare('SELECT verdict FROM memory_conflict_verdicts WHERE conversation=? AND group_key=?').get(c,key)?.verdict;
   if(verdict==='both_valid')continue;
   out.push({key,factKey:cards[0].fact_key,identity:cards[0].fact_key.startsWith('character.identity.'),later:verdict==='later',
    cards:cards.map(k=>{const p=position(k.id);return {id:k.id,kind:k.kind,title:k.title,body:k.body,revision:k.revision,updatedAt:k.updated_at,turn:turnOf(p),position:p};}).sort((a,b)=>(a.position??Infinity)-(b.position??Infinity))});
  }
  return out.sort((a,b)=>a.later-b.later);
 }
 function decide(c,{key,decision,keepId,cards=[]}={}){
  const group=groups(c).find(g=>g.key===key);if(!group)fail('这组冲突已经变化或处理过了，请刷新。');
  // Every card must still be the version User saw.
  const seen=new Map(cards.map(x=>[x.id,x.revision]));
  if(group.cards.length!==seen.size||group.cards.some(k=>seen.get(k.id)!==k.revision))fail('这些卡在你看过之后改过了，请刷新后再处理。');
  const at=now();
  if(decision==='both'||decision==='later'){db.prepare('INSERT OR REPLACE INTO memory_conflict_verdicts VALUES (?,?,?,?)').run(c,key,decision==='both'?'both_valid':'later',at);return {key,decision};}
  if(decision!=='keep')fail('未知的处理方式。');
  const keep=group.cards.find(k=>k.id===keepId);if(!keep)fail('请选一张作为准的卡。');
  db.exec('SAVEPOINT memory_conflict');try{
   for(const k of group.cards.filter(x=>x.id!==keep.id)){
    const row=db.prepare('SELECT * FROM story_cards WHERE id=?').get(k.id);
    db.prepare('INSERT OR IGNORE INTO story_versions VALUES (?,?,?)').run(row.id,row.revision,JSON.stringify(row));
    // Replaced, as approving a reviewed card replaces the old one: it can be restored from the memory page.
    db.prepare("UPDATE story_cards SET status='superseded',reason=?,revision=revision+1,updated_at=? WHERE id=?").run('冲突处理：以「'+keep.title.slice(0,40)+'」为准（User 确认）',at,row.id);
    db.prepare('INSERT OR IGNORE INTO story_suppressed VALUES (?,?)').run(c,row.body);
   }
   db.exec('RELEASE memory_conflict');
  }catch(e){db.exec('ROLLBACK TO memory_conflict; RELEASE memory_conflict');throw e;}
  return {key,decision,kept:keep.id};
 }
 return {groups,decide,open:c=>groups(c).filter(g=>!g.later).length};
}
