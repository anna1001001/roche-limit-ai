// Review hypotheses, not facts. The caller rechecks scope/version after awaits.
const ordered = (pool,scores) => pool.map((h,i)=>({...h,rerankScore:scores[i]})).sort((a,b)=>b.rerankScore-a.rerankScore||a.id.localeCompare(b.id));
const contrast = /不是|并非|而是|不需要|不用|无需|不要|假如|如果|虽然|即使|除非|但是|只有|\b(?:unless|without|not|never|if)\b/iu;
export function reviewClauses(query){
 if(query.length>220||contrast.test(query))return [];
 const parts=[...new Set(query.split(/[，。！？；,!?;\n]+/u).map(x=>x.trim()).filter(x=>x.length>=4))];
 return parts.length>=2&&parts.length<=3?parts:[];
}
export function canExpandQuery(query){
 return query.length<=220&&!/[?？]|什么|为何|为什么|怎么|如何|哪|谁|几|多少|是否|能否|吗|么|不|没|未|无|别|取消|禁止|\b(?:what|why|how|where|when|who|which|not|never|no)\b/iu.test(query)&&!contrast.test(query);
}
// affordable(kind) says whether one more model call still fits the deadline;
// when it does not, review stops and abstains instead of failing outright.
export async function reviewSemanticCandidates({query,pool,candidates,score,expand,affordable=()=>true}){
 const raw=await score(query),complete=raw.documentsComplete||pool.map(()=>true);
 if(raw.queryComplete===false)return {candidates,state:'partial'};
 const first=ordered(pool,raw),best=first[0];
 const choose=(ranking,minimum,margin)=>ranking[0].rerankScore>=minimum&&ranking[0].rerankScore-ranking[1].rerankScore>=margin?ranking[0]:null;
 let winner=choose(first,-5,3),method='pair-review',support=raw,skipped=false;
 if(!winner){
  const combined=[...raw];
  for(const clause of reviewClauses(query)){
   if(!affordable('score')){skipped=true;break;}
   const view=await score(clause);if(view.queryComplete===false)continue;
   for(let i=0;i<combined.length;i++)combined[i]=Math.max(combined[i],view[i]);
  }
  // Partial clause evidence must not decide a replacement (ASTRA CX-010):
  // a review cut short by the deadline keeps the original candidates.
  if(skipped)return {candidates,state:'abstained',expanded:false,skipped:'time_budget'};
  const candidate=choose(ordered(pool,combined),-3,2);
  if(candidate&&raw[pool.findIndex(h=>h.id===candidate.id)]>=-6){winner=candidate;support=combined;method='clause-review';}
 }
 let expanded=false;
 // Hints are allowed only to corroborate the ORIGINAL pair scorer's winner,
 // when all first-pass choices were weak and the original statement is simple.
 // A hallucinated hint cannot nominate an unrelated card from elsewhere.
 if(!winner&&expand&&canExpandQuery(query)&&best.rerankScore>=-8&&best.score>=.45&&!candidates.some(c=>c.id===best.id)&&candidates.every(c=>raw[pool.findIndex(h=>h.id===c.id)]<=-8)){
  if(!affordable('expand'))skipped=true;else{
  // expanded means a usable hint was obtained and scored, not merely requested.
  const hint=await expand(query);
  if(typeof hint==='string'&&hint.length>=2&&hint.length<=240){expanded=true;
   const hints=await score(hint),confirmed=choose(ordered(pool,hints),-5,1.5);
   if(hints.queryComplete!==false&&confirmed?.id===best.id){winner=confirmed;support=hints;method='hint-confirmed';}
  }}
 }
 const budget=skipped?{skipped:'time_budget'}:{};
 if(!winner)return {candidates,state:'abstained',expanded,...budget};
 const rejected=candidates.filter(c=>{
  const i=pool.findIndex(h=>h.id===c.id);
  return c.id!==winner.id&&i>=0&&complete[i]===true&&raw[i]<-4&&winner.rerankScore-support[i]>=2;
 }).map(c=>c.id);
 const {chunk,...hit}=winner;
 const output=[{...hit,method:!candidates.length?'pair-rescue':method},...candidates.filter(c=>c.id!==hit.id&&!rejected.includes(c.id))].slice(0,8);
 const changed=rejected.length||!candidates.some(c=>c.id===hit.id);
 return {candidates:output,state:changed?(candidates.length?'corrected':'accepted'):'verified',rejected,expanded,...budget};
}
