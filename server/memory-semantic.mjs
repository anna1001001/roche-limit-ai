import {embeddingText,embeddingFingerprint} from './memory-shadow.mjs';
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';
import {memoryWords} from './memory-ranking.mjs';
import {reviewSemanticCandidates} from './semantic-review.mjs';
import {resolvePolicy} from './memory-policy.mjs';
export const semanticQueryHash=q=>createHash('sha256').update(String(q||'')).digest('hex');
// Extract existing clauses, never invent synonyms or story facts. Keeping a few
// separate views prevents a long, multi-topic paragraph from averaging them away.
export function semanticQueryParts(query){
 const text=String(query),bounded=text.length>5000?text.slice(0,2500)+'\n'+text.slice(-2500):text;
 const focus=x=>memoryWords(x).join(' ');
 const clauses=bounded.length>100?[...new Set(bounded.split(/[。！？!?\n；;，,]+/u).map(focus).filter(x=>x.length>=2&&x.length<=220))]:[];
 const chosen=clauses.length<=8?clauses:Array.from({length:8},(_,i)=>clauses[Math.round(i*(clauses.length-1)/7)]);
 return [...new Set([bounded,focus(bounded),...chosen].filter(Boolean))];
}
// Why a review did not finish, for traces and evaluation (ASTRA CX-006).
export function rerankFailure(error){
 const m=String(error?.message||error||'');
 if(error?.name==='TimeoutError'||/_TIMEOUT|due to timeout/u.test(m))return 'deadline';
 if(/BUSY/u.test(m))return 'busy';if(/cooling down/u.test(m))return 'cooldown';if(/UNAVAILABLE|HUNG|closed/u.test(m))return 'worker_failed';
 if(/Invalid/u.test(m))return 'invalid_output';return 'other';
}
const warmupDocuments=[{text:embeddingText({title:'预热',body:''}),chunk:0},{text:embeddingText({title:'备用',body:''}),chunk:0}];
export function createMemorySemantic(db,memory,embedder=null){
 const unit=v=>{if(!Array.isArray(v)||v.length!==(embedder?.dimension||384)||v.some(x=>!Number.isFinite(x)))throw Error('Invalid local vector');const norm=Math.hypot(...v);if(!norm)throw Error('Empty local vector');return v.map(x=>x/norm);};
 db.exec('CREATE TABLE IF NOT EXISTS story_semantic_vectors(card_id TEXT NOT NULL,model TEXT NOT NULL,conversation TEXT NOT NULL,revision INTEGER NOT NULL,fingerprint TEXT NOT NULL,vectors TEXT NOT NULL,PRIMARY KEY(card_id,model))');
 db.exec('CREATE INDEX IF NOT EXISTS story_semantic_scope ON story_semantic_vectors(conversation,model)');
 let indexing=false,closed=false;const reports=new Map(),vectorCache=new Map();
 // Last observed warm call durations; a review only starts calls that still fit.
 const costs={score:1000,expand:2000};
 // A cold model needs seconds to load. Load it in the background and skip this
 // turn's review instead of making the reply wait and then miss the deadline.
 const warming=new Set();
 // Returns null when ready, otherwise why not ('warming' or 'cooldown').
 const notReady=(name,component,run)=>{const state=component?.status?.();if(!state||state.warm)return null;if(state.coolingDown)return 'cooldown';
  if(!state.busy&&!warming.has(name)){warming.add(name);run().catch(()=>{}).finally(()=>warming.delete(name));}return 'warming';};
 // includeCold (stage1, spec 5.2) admits cold cards and ended agreements; the
 // production default keeps the 1849c86 eligibility for indexing and search.
 const eligible=(c,includeCold=false)=>db.prepare(`SELECT c.*,m.effective_text FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id JOIN conversations v ON v.id=c.conversation
 WHERE c.conversation=? AND v.deleted=0 AND c.status='active' ${includeCold?'':"AND m.activity<>'cold' AND (c.kind<>'agreement' OR m.agreement_status<>'ended')"}
 AND NOT EXISTS(SELECT 1 FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=c.id AND (s.valid=0 OR s.conversation<>c.conversation)) ORDER BY c.id`).all(c);
 const stored=c=>new Map(db.prepare('SELECT card_id,revision,fingerprint FROM story_semantic_vectors WHERE conversation=? AND model=?').all(c,embedder?.model||'').map(r=>[r.card_id,r]));
 const current=(row,card)=>row&&row.revision===card.revision&&row.fingerprint===embeddingFingerprint(card);
 const remember=(c,value)=>{reports.delete(c);reports.set(c,value);while(reports.size>16)reports.delete(reports.keys().next().value);};
 const chunksFor=row=>{let cached=vectorCache.get(row.card_id);if(cached?.revision!==row.revision||cached?.fingerprint!==row.fingerprint){
  const raw=db.prepare('SELECT vectors FROM story_semantic_vectors WHERE card_id=? AND model=?').get(row.card_id,embedder.model);
  const chunks=JSON.parse(raw?.vectors||'[]');if(!Array.isArray(chunks)||!chunks.length||chunks.length>64)throw Error('Invalid local chunks');
  cached={...row,chunks:chunks.map(unit)};if(vectorCache.size>=5000)vectorCache.clear();vectorCache.set(row.card_id,cached);
 }return cached.chunks;};
 const dot=(a,b)=>{let sum=0;for(let i=0;i<a.length;i++)sum+=a[i]*b[i];return sum;};
 return {
  status(c,{includeCold=false}={}){if(!embedder)return {enabled:false,mode:'disabled'};const cards=eligible(c,includeCold),index=stored(c);return {enabled:true,mode:'hybrid',model:embedder.model,reranker:{enabled:!!embedder.reranker,model:embedder.reranker?.model||null},queryExpansion:{enabled:!!embedder.queryExpansion,model:embedder.queryExpansion?.model||null},indexing,total:cards.length,ready:cards.filter(x=>current(index.get(x.id),x)).length,last:reports.get(c)||null};},
  async indexBatch(c,limit=8,{includeCold=false}={}){
   if(!embedder||indexing||closed)return {indexed:0,busy:indexing};indexing=true;
   try{memory.reconcile(c);const cards=eligible(c,includeCold),index=stored(c);let indexed=0;const prepared=[];
    for(const card of cards.filter(x=>!current(index.get(x.id),x)).slice(0,Math.min(64,limit))){
     const chunks=(await embedder.embedChunks(embeddingText(card),{kind:'passage'})).map(unit);if(closed)break;
     prepared.push({card,chunks});
    }
    if(closed)return {indexed:0};memory.reconcile(c);const freshCards=new Map(eligible(c,includeCold).map(x=>[x.id,x]));
    for(const {card,chunks} of prepared){const fresh=freshCards.get(card.id);if(!fresh||fresh.revision!==card.revision||embeddingFingerprint(fresh)!==embeddingFingerprint(card))continue;
     db.prepare('INSERT INTO story_semantic_vectors VALUES (?,?,?,?,?,?) ON CONFLICT(card_id,model) DO UPDATE SET conversation=excluded.conversation,revision=excluded.revision,fingerprint=excluded.fingerprint,vectors=excluded.vectors').run(card.id,embedder.model,c,card.revision,embeddingFingerprint(card),JSON.stringify(chunks));indexed++;
    }
    return {indexed,...this.status(c,{includeCold})};
   }finally{indexing=false;}
  },
  async search(c,query,{signal,timeoutMs=2500,rerankTimeoutMs=4500,policy='baseline'}={}){
   const includeCold=resolvePolicy(policy).cold;
   if(!embedder||closed||!String(query).trim()||!memoryWords(query).length)return null;
   const start=performance.now();let timer;
   try{
    signal?.throwIfAborted();memory.reconcile(c);
    // Include both ends of very long input, bounded independently of prompt size.
    const vectors=await Promise.race([embedder.embedChunks(semanticQueryParts(query),{kind:'query'}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('SEMANTIC_TIMEOUT')),timeoutMs);})]);
    clearTimeout(timer);signal?.throwIfAborted();if(closed)return null;
    const queries=vectors.map(unit);memory.reconcile(c);const cards=eligible(c,includeCold),index=stored(c);
    const hits=cards.flatMap(card=>{const row=index.get(card.id);if(!current(row,card))return [];
     let chunks;try{chunks=chunksFor(row);}catch{return [];}
     let best=-Infinity,chunk=0;const scores=queries.map(q=>{const values=chunks.map(v=>dot(v,q)),score=Math.max(...values);if(score>best){best=score;chunk=values.indexOf(score);}return score;});
     return [{id:card.id,revision:card.revision,fingerprint:row.fingerprint,scores,chunk}];
    });
    // Similarity is not truth or a probability. Each query view gets a small
    // score-gated lane; exact lexical matches still retain their own ordering.
    const lanes=queries.map((_,i)=>{const ranked=hits.map(({scores,chunk,...hit})=>({...hit,score:scores[i]})).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)),best=ranked[0]?.score||0,minimum=embedder.minScore??.78,confident=embedder.confidentScore??minimum;
     if(best<minimum)return [];if(best<confident)return best-(ranked[1]?.score||0)>=.07?ranked.slice(0,1):[];
     return ranked.filter(x=>x.score>=confident&&x.score>=best-.07).slice(0,8);
    }).sort((a,b)=>(b[0]?.score||0)-(a[0]?.score||0));
    let candidates=[];const seen=new Set();for(let rank=0;rank<8&&candidates.length<8;rank++)for(const lane of lanes){const hit=lane[rank];if(hit&&!seen.has(hit.id)&&candidates.length<8){seen.add(hit.id);candidates.push(hit);}}
    let rerank;
    // Existing winners also need review. A rank-bounded alternative pool can
    // recover a good card below a misleading top score without opening the gate.
    if(embedder.reranker){
     const ranked=hits.map(({scores,...hit})=>({...hit,score:Math.max(...scores)})).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)),best=ranked[0]?.score||0;
     const ids=new Set(candidates.map(h=>h.id));for(const h of ranked){if(ids.size>=8)break;if(h.score>=.35)ids.add(h.id);}
     const byId=new Map(cards.map(x=>[x.id,x])),shortlist=ranked.filter(h=>ids.has(h.id)).slice(0,8);
     // Long cards are expensive on CPU. Compare at least two alternatives and
     // admit more while the conservative text-size work estimate permits it.
     // Unexamined originals remain in candidates and cannot be removed below.
     let work=0;const pool=shortlist.filter((h,i)=>{const cost=96+Math.min(448,Math.ceil(embeddingText(byId.get(h.id)).length*1.3));if(i>=2&&work+cost>1500)return false;work+=cost;return true;});
     const waiting=best>=.40&&pool.length>=2?notReady('reranker',embedder.reranker,()=>embedder.reranker.score('预热',warmupDocuments,{timeoutMs:15000})):null;
     if(waiting)rerank={model:embedder.reranker.model,state:'unavailable',reason:waiting,considered:shortlist.length,examined:0};
     else if(best>=.40&&pool.length>=2){const started=performance.now();rerank={model:embedder.reranker.model,state:'abstained',considered:shortlist.length,examined:pool.length,calls:0};
      try{
       const documents=pool.map(h=>({text:embeddingText(byId.get(h.id)),chunk:h.chunk})),remaining=()=>Math.max(1,rerankTimeoutMs-(performance.now()-started));
       const reviewSignal=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(rerankTimeoutMs)]);
       const score=async text=>{reviewSignal.throwIfAborted();const at=performance.now(),values=await embedder.reranker.score(text,documents,{signal:reviewSignal,timeoutMs:remaining()});
        costs.score=Math.min(3000,performance.now()-at);rerank.calls++;
        if(!Array.isArray(values)||values.length!==pool.length||values.some(x=>!Number.isFinite(x)))throw Error('Invalid rerank scores');return values;};
       // The hint is optional corroboration: if it is unavailable, review goes on without it.
       const expand=embedder.queryExpansion?async text=>{const wait=notReady('expander',embedder.queryExpansion,()=>embedder.queryExpansion.expand('预热',{timeoutMs:15000}));if(wait){rerank.expander=wait;return null;}
        const at=performance.now();try{const hint=await embedder.queryExpansion.expand(text,{signal:reviewSignal,timeoutMs:Math.min(2500,remaining())});costs.expand=Math.min(5000,performance.now()-at);return hint;}
        catch(error){if(signal?.aborted)throw error;rerank.expander=rerankFailure(error);return null;}}:null;
       const affordable=kind=>remaining()>(kind==='expand'?costs.expand+costs.score:costs.score)*1.2+50;
       const reviewed=await Promise.race([reviewSemanticCandidates({query:semanticQueryParts(query)[0],pool,candidates,score,expand,affordable}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('RERANK_TIMEOUT')),rerankTimeoutMs);})]);
       clearTimeout(timer);signal?.throwIfAborted();if(closed)return null;
       memory.reconcile(c);const fresh=new Map(eligible(c,includeCold).map(x=>[x.id,x]));
       const unchanged=pool.every(h=>{const card=fresh.get(h.id);return card&&card.revision===h.revision&&embeddingFingerprint(card)===h.fingerprint;});
       if(unchanged){candidates=reviewed.candidates;rerank.state=reviewed.state;rerank.rejected=reviewed.rejected||[];rerank.expanded=reviewed.expanded||false;if(reviewed.skipped)rerank.skipped=reviewed.skipped;}
       else rerank.state='changed';
      }catch(error){if(signal?.aborted)throw error;rerank.state='unavailable';rerank.reason=rerankFailure(error);}
      finally{clearTimeout(timer);rerank.milliseconds=Math.round(performance.now()-started);}
     }
    }
    const result={model:embedder.model,conversation:c,queryHash:semanticQueryHash(query),candidates,...(rerank?{rerank}:{}),milliseconds:Math.round(performance.now()-start)};remember(c,{...result,state:'ready'});return result;
   }catch(error){if(signal?.aborted)throw error;remember(c,{state:'fallback',reason:'LOCAL_SEMANTIC_UNAVAILABLE',milliseconds:Math.round(performance.now()-start)});return null;}
   finally{clearTimeout(timer);}
  },
  close(){closed=true;vectorCache.clear();embedder?.close?.();}
 };
}

