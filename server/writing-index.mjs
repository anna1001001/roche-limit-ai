import {createHash} from 'node:crypto';
import {estimateTextTokens} from './context-window.mjs';
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu,'');
const digest=s=>createHash('sha256').update(s).digest('hex');
const grams=s=>new Set(Array.from({length:Math.max(0,s.length-3)},(_,i)=>s.slice(i,i+4)));
export function writingSimilarity(a,b){a=norm(a);b=norm(b);if(a===b)return 1;if(Math.min(a.length,b.length)<24)return 0;const x=grams(a),y=grams(b);let n=0;for(const g of x)if(y.has(g))n++;return 2*n/(x.size+y.size);}
export function installWritingIndex(db){
 db.exec('CREATE TABLE IF NOT EXISTS writing_index(entry_id TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,conversation TEXT NOT NULL,kind TEXT NOT NULL,source_hash TEXT NOT NULL,metadata TEXT NOT NULL,created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS writing_index_scope ON writing_index(conversation,created_at);');
 const rows=c=>db.prepare("SELECT e.id,e.kind,e.data,e.created_at,i.source_hash,i.metadata FROM entries e LEFT JOIN writing_index i ON i.entry_id=e.id WHERE e.kind IN ('note','diary') AND json_extract(e.data,'$.sourceConversation')=? AND json_extract(e.data,'$.author')='claude' AND coalesce(json_extract(e.data,'$.trashed'),0)=0 AND coalesce(json_extract(e.data,'$.characterId'),'original')='original' ORDER BY e.created_at DESC,e.rowid DESC").all(c).map(r=>({...r,data:JSON.parse(r.data)}));
 function put(e,c,meta){const data=e.data||e;db.prepare('INSERT OR REPLACE INTO writing_index VALUES(?,?,?,?,?,?)').run(e.id,c,e.kind,digest(data.text||''),JSON.stringify(meta),e.created_at||new Date().toISOString());}
 function sync(c){return rows(c).map(e=>{if(!e.metadata||e.source_hash!==digest(e.data.text||'')){const m={topic:(e.data.title||'').slice(0,50),angle:'',point:(e.data.text||'').replace(/\s+/g,' ').slice(0,90),sources:[],inferred:false};put(e,c,m);e.metadata=JSON.stringify(m);}return {...e,meta:JSON.parse(e.metadata)};});}
 return {
  history(c){return sync(c);},
  brief(c){const result=[];let cost=0;for(const e of sync(c).slice(0,24)){const item={id:e.id,kind:e.kind,topic:e.meta.topic,angle:e.meta.angle,point:e.meta.point,expression:e.meta.expression||'unspecified',newContribution:e.meta.newContribution||'',legacyExcerpt:!e.meta.inferred};const size=estimateTextTokens(JSON.stringify(item));if(cost+size>3000)continue;result.push(item);cost+=size;}return result;},
  record(entry,c,input={}){const clip=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';const ids=Array.isArray(input.sources)?input.sources.slice(0,4).filter(id=>typeof id==='string'&&db.prepare("SELECT 1 FROM story_cards WHERE id=? AND conversation=? AND status='active'").get(id,c)):[];put(entry,c,{topic:clip(input.topic,50),angle:clip(input.angle,70),point:clip(input.point,90),sources:ids,expression:['reflection','observation','wish','fantasy','mixed'].includes(input.expression)?input.expression:'unspecified',newContribution:clip(input.newContribution,160),inferred:true});},
  duplicate(c,text,meta={}){for(const e of sync(c)){if(writingSimilarity(text,e.data.text)>=.82)return {id:e.id,reason:'正文与已保存作品高度重复'};if(meta.point&&meta.angle&&norm(meta.point)===norm(e.meta.point)&&norm(meta.angle)===norm(e.meta.angle)&&(!meta.newContribution||norm(meta.newContribution)===norm(e.meta.newContribution)))return {id:e.id,reason:'表达要点与观察角度已写过'};}return null;},
  select(c,candidates,limit=6,rotation=0){
   // Exclude sources across the complete literary history BEFORE sampling.
   // Never fill an exhausted pool with already-used material.
   const history=sync(c),used=new Set(history.flatMap(e=>e.meta.sources||[]));
   const usedBodies=new Set(candidates.filter(m=>used.has(m.id)).map(m=>norm(m.body||m.excerpt)).filter(Boolean));
   const compiled=raw=>{const text=norm(raw);return {text,grams:grams(text)};};
   const close=(a,b)=>{if(a.text===b.text)return true;if(Math.min(a.text.length,b.text.length)<24)return false;const total=a.grams.size+b.grams.size;if(2*Math.min(a.grams.size,b.grams.size)<.82*total)return false;let n=0;for(const g of a.grams)if(b.grams.has(g))n++;return 2*n>=.82*total;};
   const legacy=history.filter(e=>!e.meta.sources?.length).map(e=>({body:compiled(e.data.text),point:compiled(e.meta.point||'')}));
   const fresh=candidates.filter(m=>{
    if(used.has(m.id))return false;const body=compiled(m.body||m.excerpt||'');
    return !usedBodies.has(body.text)&&!legacy.some(e=>body.text.length>=24&&(e.body.text.includes(body.text)||close(body,e.body)||close(body,e.point)));
   });
   const count=Math.min(Math.max(0,Math.trunc(limit)),fresh.length),start=Math.max(0,Math.trunc(rotation)||0)%Math.max(1,fresh.length);
   return Array.from({length:count},(_,i)=>fresh[(start+Math.floor(i*fresh.length/count))%fresh.length]);
  }
 };
}
export function writingCandidates(store,c,rotation){
 const pool=store.memory.writingPool(c);
 return store.writingIndex.select(c,pool,6,rotation).map(m=>({id:m.id,type:m.kind,title:m.title,excerpt:m.body.slice(0,260)}));
}
