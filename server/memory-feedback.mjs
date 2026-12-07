// "他忘了" feedback (spec 10). One click on a reply records a to-verify case
// tied to that exact reply version and its retrieval trace (IDs only). User may
// later classify it and pick what should have been recalled. A case never
// changes memory or ranking and never enters an evaluation set by itself.
// Foreign keys cascade, so older code that deletes turns or stories also
// removes their cases.
import {randomUUID,createHash} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
export const feedbackCategories=['unclassified','not_found','found_but_wrong','not_mentioned'];
const now=()=>new Date().toISOString();
const hash=s=>createHash('sha256').update(String(s)).digest('hex');
const fail=message=>{throw new ChatError(message);};

export function createMemoryFeedback(db){
 db.exec(`CREATE TABLE IF NOT EXISTS memory_feedback(
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  state TEXT NOT NULL,category TEXT NOT NULL,expected TEXT NOT NULL,note TEXT NOT NULL,trace TEXT,
  revision INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS memory_feedback_scope ON memory_feedback(conversation,state,created_at);`);
 // One case per reply VERSION (ASTRA F1): a regenerated or edited reply is a
 // different reply. This table is new in stage one; only new code reads it.
 for(const [name,type] of [['turn_revision','INTEGER'],['attempt','INTEGER'],['reply_fingerprint','TEXT'],['reply_preview','TEXT'],['trace_verified','INTEGER'],['said_preview','TEXT']])
  if(!db.prepare('PRAGMA table_info(memory_feedback)').all().some(c=>c.name===name))db.exec(`ALTER TABLE memory_feedback ADD COLUMN ${name} ${type}`);
 db.exec('DROP INDEX IF EXISTS memory_feedback_turn; CREATE UNIQUE INDEX IF NOT EXISTS memory_feedback_version ON memory_feedback(turn_id,turn_revision,attempt);');
 const row=(c,id)=>db.prepare('SELECT * FROM memory_feedback WHERE id=? AND conversation=?').get(id,c);
 const cardsOf=(c,ids)=>[...ids].filter(id=>db.prepare('SELECT 1 FROM story_cards WHERE id=? AND conversation=?').get(id,c));
 const view=r=>{const trace=r.trace?JSON.parse(r.trace):null,expected=JSON.parse(r.expected),verified=Boolean(r.trace_verified);
  const turn=db.prepare('SELECT user_text,assistant_text,assistant_deleted,revision,generation_attempt FROM turns WHERE id=?').get(r.turn_id);
  // The reply this case was about: still on screen, since changed, or deleted.
  const replyState=!turn||turn.assistant_deleted?'deleted':turn.revision!==r.turn_revision||(turn.generation_attempt||0)!==r.attempt||hash(turn.assistant_text)!==r.reply_fingerprint?'changed':'current';
  // Every route the trace records (ASTRA F2): delivered in full, as a commitment
  // line or only as a recall pointer; retrieved lexically or semantically but
  // not delivered; or absent. Without a verified trace, absence is "unknown".
  const injected=new Set(trace?.injected||[]),lines=new Map((trace?.commitments?.lines||[]).map(l=>[l.id,l.form]));
  const lexical=new Set((trace?.candidates||[]).map(x=>x.id)),semantic=new Set((trace?.semantic?.candidates||[]).map(x=>x.id));
  // A trace not confirmed for this reply proves nothing either way (ASTRA F2).
  const stage=id=>!trace?'no_trace':!verified?'unknown':injected.has(id)?'delivered_full':lines.get(id)==='line'?'delivered_line':lines.has(id)?'delivered_pointer'
   :lexical.has(id)||semantic.has(id)?'retrieved_not_delivered':verified&&replyState==='current'?'not_retrieved':'unknown';
  const routes=id=>[...(lexical.has(id)?['lexical']:[]),...(semantic.has(id)?['semantic']:[])];
  const saidChanged=r.said_preview==null&&(!turn||turn.revision!==r.turn_revision);
  return {id:r.id,turnId:r.turn_id,state:r.state,category:r.category,expected:expected.map(e=>({...e,stage:stage(e.id),routes:routes(e.id)})),note:r.note,revision:r.revision,
   createdAt:r.created_at,updatedAt:r.updated_at,replyState,current:replyState==='current',hasTrace:Boolean(trace),traceVerified:verified,
   // Only memory cards count as delivered cards, not context items such as the
   // commitment block or the scene bookmark (ASTRA F2). The cards are frozen
   // when the case is recorded, so a card purged later does not change the
   // count (ASTRA L3); older cases fall back to the cards that still exist.
   retrieved:new Set([...lexical,...semantic]).size,delivered:Array.isArray(trace?.deliveredCards)?trace.deliveredCards.length:cardsOf(r.conversation,injected).length,commitmentLines:lines.size,policy:trace?.policy??null,
   // Both sides as they were when the case was recorded (ASTRA F1). An older
   // build saved no question: the current one stands in only while the turn
   // is still the version the case was about (ASTRA L4).
   turn:{said:saidChanged?null:r.said_preview??(turn?.user_text||'').slice(0,160),saidChanged,reply:r.reply_preview??''}};};
 return {
  // revision: the turn revision the button was rendered with, so a click in an
  // older window cannot attach feedback to a reply it never showed.
  report(c,turnId,{revision}={}){
   const turn=db.prepare("SELECT id,revision,generation_attempt,user_text,assistant_text FROM turns WHERE id=? AND conversation_id=? AND status='complete' AND assistant_deleted=0").get(turnId,c);if(!turn)fail('只能对已完成的回复反馈。');
   // The version shown on screen is required, so no caller can attach feedback to a reply it did not show.
   if(!Number.isInteger(revision))fail('请刷新页面后再点。');
   if(revision!==turn.revision)fail('这条回复已经变化，请刷新后再点。');
   const attempt=turn.generation_attempt||0;
   const existing=db.prepare('SELECT * FROM memory_feedback WHERE turn_id=? AND turn_revision=? AND attempt=?').get(turnId,turn.revision,attempt);if(existing)return view(existing);
   // The saved trace belongs to this version only if it was built for it.
   const saved=db.prepare('SELECT trace,policy FROM memory_retrieval_traces WHERE turn_id=?').get(turnId),parsed=saved?JSON.parse(saved.trace):null;
   const verified=Boolean(parsed&&parsed.turnRevision===turn.revision&&parsed.attempt===attempt);
   const trace=parsed?JSON.stringify({...parsed,policy:saved.policy,deliveredCards:cardsOf(c,parsed.injected||[])}):null,id=randomUUID();
   db.prepare(`INSERT INTO memory_feedback(id,turn_id,conversation,state,category,expected,note,trace,revision,created_at,updated_at,turn_revision,attempt,reply_fingerprint,reply_preview,trace_verified,said_preview)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,turnId,c,'open','unclassified','[]','',trace,1,now(),now(),turn.revision,attempt,hash(turn.assistant_text),turn.assistant_text.slice(0,160),verified?1:0,turn.user_text.slice(0,160));
   return view(row(c,id));
  },
  // Cases about a reply that has since changed or been deleted stay readable
  // as history (ASTRA F3); the open count includes only current ones.
  list(c,{limit=50}={}){return db.prepare("SELECT * FROM memory_feedback WHERE conversation=? ORDER BY state='open' DESC,created_at DESC LIMIT ?").all(c,limit).map(view);},
  update(c,input){
   const r=row(c,input?.id);if(!r)fail('反馈不存在。');if(r.revision!==input.revision)fail('反馈已变化，请刷新后重试。');
   const category=input.category??r.category;if(!feedbackCategories.includes(category))fail('无效的分类。');
   const state=input.state??r.state;if(!['open','resolved'].includes(state))fail('无效的状态。');
   let expected=JSON.parse(r.expected);
   if(input.expected!==undefined){if(!Array.isArray(input.expected)||input.expected.length>12)fail('最多补选 12 条。');
    expected=[...new Set(input.expected)].map(id=>{const card=db.prepare("SELECT id FROM story_cards WHERE id=? AND conversation=?").get(String(id),c);if(!card)fail('只能补选本故事的记忆。');return {kind:'card',id:card.id};});}
   const note=input.note===undefined?r.note:String(input.note).slice(0,1000);
   db.prepare('UPDATE memory_feedback SET state=?,category=?,expected=?,note=?,revision=revision+1,updated_at=? WHERE id=?').run(state,category,JSON.stringify(expected),note,now(),r.id);
   return view(row(c,r.id));
  }
 };
}
