import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
export const embeddingText=card=>JSON.stringify([card.title,card.body,card.effective_text||'']);
export const embeddingFingerprint=card=>createHash('sha256').update(embeddingText(card)).digest('hex');
const vector=value=>{if(!Array.isArray(value)||!value.length||value.length>4096||value.some(x=>!Number.isFinite(x)))throw Error('Invalid embedding vector');const norm=Math.hypot(...value);if(!norm)throw Error('Zero embedding vector');return value.map(x=>x/norm);};
export function rankFusion(lexical,semantic){
 const scores=new Map();for(const list of [lexical,semantic])for(const [rank,id] of [...new Set(list)].entries())scores.set(id,(scores.get(id)||0)+1/(60+rank+1));
 return [...scores].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([id])=>id);
}
// Explicitly opt-in and local only. No downloads, paid calls, or external transfer.
export function localEmbedder({url,model,request=fetch}={}){
 if(!url||!model)return null;const endpoint=new URL(url);
 if(endpoint.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(endpoint.hostname)||endpoint.username||endpoint.password)throw Error('Embedding endpoint must use numeric loopback HTTP');
 return {model,async embed(input){const response=await request(endpoint,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify({model,input}),signal:AbortSignal.timeout(10000)});if(!response.ok)throw Error('Local embedding failed');const data=await response.json();return vector(data.data?.[0]?.embedding);}};
}
export function createMemoryShadow(db,memory,embedder=null){
 db.exec('CREATE TABLE IF NOT EXISTS story_vectors(card_id TEXT NOT NULL,model TEXT NOT NULL,conversation TEXT NOT NULL,revision INTEGER NOT NULL,fingerprint TEXT NOT NULL,vector TEXT NOT NULL,PRIMARY KEY(card_id,model))');
 let running=false,last=null,lastError=null;
 function eligible(conversation){return db.prepare(`SELECT c.*,m.effective_text FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id
 WHERE c.conversation=? AND c.status='active' AND m.activity<>'cold' AND (c.kind<>'agreement' OR m.agreement_status<>'ended')
 AND NOT EXISTS(SELECT 1 FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=c.id AND (s.valid=0 OR s.conversation<>c.conversation)) ORDER BY c.id`).all(conversation);}
 return {
  status(conversation){return {mode:'shadow-only',configured:Boolean(embedder),running,last:last&&conversation===last.conversation?last:null,error:lastError&&conversation===lastError.conversation?lastError.code:null};},
  async run(conversation,query,{sceneTurnId}={}){
   if(!embedder||running)return {disabled:!embedder,busy:running};running=true;const start=performance.now();
   try{
    memory.reconcile(conversation);const cards=eligible(conversation),existing=db.prepare('SELECT * FROM story_vectors WHERE conversation=? AND model=?').all(conversation,embedder.model),byId=new Map(existing.map(r=>[r.card_id,r]));
    let indexed=0;for(const card of cards){const fp=embeddingFingerprint(card),old=byId.get(card.id);if(old?.revision===card.revision&&old.fingerprint===fp)continue;if(indexed>=8)break;
     const value=vector(await embedder.embed(embeddingText(card)));
     memory.reconcile(conversation);const fresh=eligible(conversation).find(r=>r.id===card.id);if(!fresh||fresh.revision!==card.revision||embeddingFingerprint(fresh)!==fp)continue;
     db.prepare('INSERT INTO story_vectors VALUES (?,?,?,?,?,?) ON CONFLICT(card_id,model) DO UPDATE SET conversation=excluded.conversation,revision=excluded.revision,fingerprint=excluded.fingerprint,vector=excluded.vector').run(card.id,embedder.model,conversation,card.revision,fp,JSON.stringify(value));indexed++;
    }
    const queryVector=vector(await embedder.embed(query));memory.reconcile(conversation);
    const fresh=new Map(eligible(conversation).map(r=>[r.id,r]));
    const semantic=db.prepare('SELECT * FROM story_vectors WHERE conversation=? AND model=?').all(conversation,embedder.model).flatMap(row=>{
     const card=fresh.get(row.card_id);if(!card||card.revision!==row.revision||embeddingFingerprint(card)!==row.fingerprint)return [];
     const value=JSON.parse(row.vector);if(value.length!==queryVector.length)return [];return [{id:card.id,score:value.reduce((n,x,i)=>n+x*queryVector[i],0)}];
    }).filter(r=>r.score>0).sort((a,b)=>b.score-a.score).slice(0,12);
    let baseline;memory.context(conversation,query,{sceneTurnId,record:false,onTrace:t=>baseline=t});
    const lexical=baseline.candidates.slice(0,12).map(r=>r.id),fused=rankFusion(lexical,semantic.map(r=>r.id));
    // Never let semantic similarity displace an explicit registered-name match.
    const exact=baseline.candidates.filter(r=>r.exactAliases>0).map(r=>r.id),ids=[...new Set([...exact,...fused])].slice(0,12);
    let hybrid;memory.context(conversation,query,{sceneTurnId,record:false,retrievalOverride:ids,onTrace:t=>hybrid=t});
    const remaining=eligible(conversation).filter(card=>!db.prepare('SELECT 1 FROM story_vectors WHERE card_id=? AND model=? AND revision=? AND fingerprint=?').get(card.id,embedder.model,card.revision,embeddingFingerprint(card))).length;
    last={at:new Date().toISOString(),conversation,indexed,remaining,milliseconds:Math.round(performance.now()-start),baseline:baseline.injected,hybrid:hybrid.injected,semantic:semantic.map(r=>({id:r.id,score:r.score})),budget:9000};
    lastError=null;return last;
   }catch(error){lastError={conversation,code:'LOCAL_EMBEDDING_OR_INDEX_FAILED'};throw error;}finally{running=false;}
  }
 };
}
