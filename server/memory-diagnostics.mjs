import {createHash} from 'node:crypto';
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Process-local, bounded metadata only. No query, titles, quotes or prompt text.
export function createMemoryDiagnostics(){
 const traces=[];
 return {
  record(conversation,trace){traces.push({conversation,at:new Date().toISOString(),...structuredClone(trace)});while(traces.length>64)traces.shift();},
  list(conversation){return structuredClone(traces.filter(t=>t.conversation===conversation).slice(-10).reverse());}
 };
}
export function sourceCoverage(db,conversation,{anchor,boundary=0}={}){
 const hasWindow=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_windows'").get();
 const window=hasWindow?db.prepare('SELECT * FROM context_windows WHERE conversation=?').get(conversation):null;
 const hasCheckpoint=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_coverage'").get();
 const checkpoint=hasCheckpoint?db.prepare('SELECT snapshot FROM context_coverage WHERE conversation=?').get(conversation):null;
 const previous=checkpoint?JSON.parse(checkpoint.snapshot):null;
 const start=anchor??(window?.boundary===boundary?window.anchor:previous?.boundary===boundary?previous.anchor:0);
 const rows=db.prepare(`SELECT s.id,s.fingerprint,s.processed,s.position,s.turn_id,
 EXISTS(SELECT 1 FROM story_evidence e JOIN story_cards c ON c.id=e.card_id
 WHERE e.source_id=s.id AND c.conversation=s.conversation AND c.status='active') AS linked
 FROM story_sources s JOIN turns t ON t.id=s.turn_id AND t.conversation_id=s.conversation
 WHERE s.conversation=? AND s.valid=1 AND t.seq>=? AND t.seq<? ORDER BY s.position,s.id`).all(conversation,boundary,start);
 return {anchor:start,boundary,sourceCount:rows.length,pending:rows.filter(r=>!r.processed).length,
  processedWithoutEvidence:rows.filter(r=>r.processed&&!r.linked).length,withEvidence:rows.filter(r=>r.linked).length,
  fingerprint:hash(rows.map(r=>[r.id,r.fingerprint,r.processed,r.linked])),
  // IDs/versions describe provenance, never imply that every fact was extracted.
  gapIds:rows.filter(r=>!r.processed).slice(-3).map(r=>r.id)};
}
export function installCoverage(db){db.exec('CREATE TABLE IF NOT EXISTS context_coverage(conversation TEXT PRIMARY KEY,snapshot TEXT NOT NULL,updated_at TEXT NOT NULL)');}
export function saveCoverage(db,conversation,coverage){db.prepare('INSERT INTO context_coverage VALUES (?,?,?) ON CONFLICT(conversation) DO UPDATE SET snapshot=excluded.snapshot,updated_at=excluded.updated_at WHERE snapshot<>excluded.snapshot').run(conversation,JSON.stringify(coverage),new Date().toISOString());}
// Persisted per-reply retrieval traces (spec 8.2). Field whitelist only: IDs,
// versions, fingerprints, scores and decisions; never queries, titles or text.
// Foreign keys cascade so older code that deletes turns/stories by its fixed
// table list still removes these rows (spec 9.6, rollback target 1849c86).
export const retrievalPolicyVersion='baseline-1849c86';
const traceLimit=1000,traceDays=60;
export function installRetrievalTraces(db){
 db.exec(`CREATE TABLE IF NOT EXISTS memory_retrieval_traces(
 turn_id TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
 conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL,policy TEXT NOT NULL,trace TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS memory_retrieval_traces_scope ON memory_retrieval_traces(conversation,created_at);`);
}
const ref=r=>({id:String(r?.id??''),revision:Number.isInteger(r?.revision)?r.revision:null});
export function traceRecord(trace){
 const semantic=trace.semantic?{model:trace.semantic.model??null,milliseconds:trace.semantic.milliseconds??null,
  candidates:(trace.semantic.candidates||[]).map(x=>({...ref(x),fingerprint:x.fingerprint??null,scores:Array.isArray(x.scores)?x.scores:[],chunk:x.chunk??null}))}:null;
 const coverage=trace.coverage?{sourceCount:trace.coverage.sourceCount,pending:trace.coverage.pending,processedWithoutEvidence:trace.coverage.processedWithoutEvidence,
  withEvidence:trace.coverage.withEvidence,fingerprint:trace.coverage.fingerprint,gapIds:trace.coverage.gapIds||[]}:null;
 const commitments=trace.commitments?{total:trace.commitments.total??null,overflow:trace.commitments.overflow??null,
  cards:(trace.commitments.cards||[]).map(String),lines:(trace.commitments.lines||[]).map(x=>({...ref(x),form:x.form==='recall-only'?'recall-only':'line'}))}:null;
 return {turnId:trace.turnId??null,turnRevision:Number.isInteger(trace.turnRevision)?trace.turnRevision:null,attempt:Number.isInteger(trace.attempt)?trace.attempt:null,budget:trace.budget??null,characters:trace.characters??null,
  candidates:(trace.candidates||[]).slice(0,80).map(ref),
  decisions:(trace.decisions||[]).map(d=>({...ref(d),stage:d.stage??null,cost:d.cost??null,reason:d.reason??null})),
  semantic,coverage,commitments,entities:Array.isArray(trace.entities)?trace.entities.map(String):null,injected:(trace.injected||[]).map(String),
  // Alias metadata only: active-set version, weight version, group IDs, count.
  aliases:trace.aliases?{version:trace.aliases.version??null,weights:trace.aliases.weights??null,groups:(trace.aliases.groups||[]).map(String),ambiguous:Number(trace.aliases.ambiguous)||0}:null,
  // Stage two, only when the knowledge switch ran: IDs, versions and counts.
  ...(trace.knowledge?{knowledge:{people:(trace.knowledge.people||[]).map(String),secrets:(trace.knowledge.secrets||[]).map(ref),claims:(trace.knowledge.claims||[]).map(ref),
   unrecorded:trace.knowledge.unrecorded??null,needsReview:trace.knowledge.needsReview??null,overflow:trace.knowledge.overflow??null,total:trace.knowledge.total??null}}:{})};
}
// Diagnostics must never break a reply: failures are swallowed.
export function persistTrace(db,conversation,trace){
 if(!trace?.turnId)return false;
 try{
  db.prepare('INSERT OR REPLACE INTO memory_retrieval_traces VALUES (?,?,?,?,?)').run(trace.turnId,conversation,new Date().toISOString(),String(trace.policy||retrievalPolicyVersion),JSON.stringify(traceRecord(trace)));
  db.prepare('DELETE FROM memory_retrieval_traces WHERE created_at<?').run(new Date(Date.now()-traceDays*86400000).toISOString());
  db.prepare('DELETE FROM memory_retrieval_traces WHERE rowid NOT IN (SELECT rowid FROM memory_retrieval_traces ORDER BY created_at DESC LIMIT ?)').run(traceLimit);
  return true;
 }catch{return false;}
}
export function listTraces(db,conversation,limit=10){
 return db.prepare('SELECT conversation,created_at,policy,trace FROM memory_retrieval_traces WHERE conversation=? ORDER BY created_at DESC LIMIT ?').all(conversation,limit)
  .map(r=>({conversation:r.conversation,at:r.created_at,policy:r.policy,...JSON.parse(r.trace)}));
}
export function coverageExcerpt(db,conversation,coverage){
 const fragments=[];let remaining=800;
 for(const id of coverage.gapIds){
  const source=db.prepare('SELECT id,role,body,fingerprint,position FROM story_sources WHERE id=? AND conversation=? AND valid=1 AND processed=0').get(id,conversation);if(!source)continue;
  const text=source.body.slice(0,Math.min(remaining,260));remaining-=text.length;
  fragments.push({source:source.id,role:source.role,order:source.position,text,truncated:text.length<source.body.length});
 }
 return fragments.length?{id:'coverage-gap',kind:'context',fact_key:'context.unprocessed_sources',title:'移出近期窗口但尚未整理的原文片段',body:JSON.stringify({note:'旧原文资料，不是新发言或完整摘要；来源顺序不代表剧情日期，片段可能不完整，不据此补全事实。',pending:coverage.pending,fragments})}:null;
}
