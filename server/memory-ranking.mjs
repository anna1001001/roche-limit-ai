// Local lexical retrieval. No model, synonym assertions, or persisted facts.
// Score against the eligible story corpus BEFORE limiting candidates. Chinese
// word segmentation avoids counting every overlapping fragment as new evidence.
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase();
const stop=new Set(('的 了 是 在 和 与 及 就 都 也 又 还 很 更 最 但 而 这 那 个 一个 一些 什么 怎么 为什么 这样 那样 这个 那个 这些 那些 我 你 他 她 它 我们 你们 他们 她们 自己 已经 没有 不是 就是 可以 可能 应该 觉得 知道 说 说道 时候 事情 东西 真的 不知道 观察 不少 特别 喜欢 真心 还真 又是 做的 会说 的是 你要 一下 起来 还是 而且 但是 因为 所以 如果 然后 接着 继续 然后呢 好的 好吧 嗯 啊 吧 呢 吗 哦 the a an and or to of in on at for with as is was were are be been it that this he she they we you i my his her our your said then').split(/\s+/));
export function memoryWords(text){
 const parts=[...segmenter.segment(normalize(text))],words=[];let singles='';
 const flush=()=>{if(singles.length>=2&&singles.length<=8)words.push(singles);singles='';};
 for(const p of parts){const x=p.segment;if(p.isWordLike&&!stop.has(x)&&/^\p{Script=Han}$/u.test(x)){singles+=x;continue;}flush();if(p.isWordLike&&!stop.has(x)&&!/^\d+$/.test(x))words.push(x);}
 flush();return [...new Set(words)];
}
// Registered names: Han names as substrings; Latin names on Latin boundaries,
// so "lina" matches "lina推门" but not "carolina".
// Returns the position of the LAST mention (later = more recent), or -1.
export function namePosition(text,name){
 const t=normalize(text),n=normalize(name).trim();if(n.length<2)return -1;
 if(!/[a-z0-9]/.test(n))return t.lastIndexOf(n);
 const escaped=n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'[\\s_-]+');
 let last=-1;for(const m of t.matchAll(new RegExp('(^|[^a-z0-9])('+escaped+')(?=$|[^a-z0-9])','g')))last=m.index+m[1].length;return last;
}
export const nameMentioned=(text,name)=>namePosition(text,name)>=0;
// Present or mentioned people (stage1, spec 6.2): stronger than incidental
// reply-tail words, capped well below an explicit match on the user's words.
// The limit applies AFTER filtering, so a filtered name frees its slot (CX-012).
const entityWeight=.6,entityCap=1,alwaysPresent=.3,entityHintLimit=6;
const queryTermLimit=96,longQueryMin=48,namedSubjectWeight=8,namedPinWeight=1.5;
// Story alias weights, version a1 (fixed; changed only with a new version).
export const aliasWeights=Object.freeze({explicit:.8,strong:.5});
const caches=new WeakMap();
function documents(db,rows){
 let cache=caches.get(db);if(!cache){cache=new Map();caches.set(db,cache);}
 // Bound process-local derived data; closed connections can be garbage collected.
 if(cache.size>10000)cache.clear();
 return rows.map(r=>{
  const signature=JSON.stringify([r.title,r.body,r.fact_key,r.effective_text]);let d=cache.get(r.id);
  if(!d||d.signature!==signature){const title=normalize(r.title),body=normalize(r.body+' '+(r.effective_text||''));
   d={signature,title,body,titleWords:new Set(memoryWords(title)),words:new Set(memoryWords(title+' '+body))};cache.set(r.id,d);}
  return {r,...d};
 });
}
export function rankScopedCards(db,c,q,limit,{includeCold=true,plansOnly=false,onCandidates,onEntities,identityKey,storyAliases,participants}){
 const rows=db.prepare(`SELECT c.*,m.effective_text,m.activity AS retrieval_activity FROM story_cards c LEFT JOIN story_card_lifecycle m ON m.card_id=c.id
 WHERE c.conversation=? AND c.status='active'
 ${includeCold?'':"AND coalesce(m.activity,'normal')<>'cold' AND (c.kind<>'agreement' OR coalesce(m.agreement_status,'')<>'ended')"}
 ${plansOnly?"AND c.kind='plan' AND m.plan_status IN ('pending','in_progress','needs_review')":''}
 AND NOT EXISTS(SELECT 1 FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=c.id AND (s.valid=0 OR s.conversation<>c.conversation))
 ORDER BY c.rowid`).all(c);
 const docs=documents(db,rows),aliases=db.prepare('SELECT a.alias,e.card_id FROM story_entity_aliases a JOIN story_card_entities e ON e.entity_id=a.entity_id WHERE a.conversation=?').all(c);
 const aliasMap=new Map();for(const a of aliases){if(!aliasMap.has(a.alias))aliasMap.set(a.alias,new Set());aliasMap.get(a.alias).add(a.card_id);}
 const scene=q?.kind==='scene-retrieval';
 // Explicit registered names survive long-query sampling. Only names from
 // eligible identity cards in this story count; recent-scene hints stay separate.
 const eligible=new Set(docs.map(d=>d.r.id));
 const registered=[...aliasMap].filter(([,ids])=>[...ids].some(id=>eligible.has(id)))
  .map(([key])=>key.replace(/^character\.identity\./,'').replace(/-/g,' '));
 const explicitNames=new Set(registered.filter(name=>nameMentioned(scene?q.user:q,name)));
 const labels=[...new Set(docs.flatMap(d=>[...d.titleWords]))].filter(t=>t.length>=2&&/^[\p{Script=Han}]+$/u.test(t));
 const groups=(scene?[['user',q.user,1],['scene',q.scene,.12],['assistant',q.assistant,.06]]:[['user',q,1]]).map(([name,text,weight])=>{
  // Preserve registered aliases even when a name is a grammatical stopword.
  const raw=[...segmenter.segment(normalize(text))].filter(x=>x.isWordLike).map(x=>x.segment);
  // Existing title words also act as a local dictionary: an unfamiliar place
  // name joined to “旧信” must not disappear because ICU segmented it differently.
  const names=name==='user'?[...explicitNames].slice(0,queryTermLimit):[];
  const terms=[...new Set([...memoryWords(text),...labels.filter(t=>normalize(text).includes(t)),...raw.filter(t=>aliasMap.has(identityKey(t)))])];
  const rest=terms.filter(t=>!names.includes(t)),room=Math.max(0,queryTermLimit-names.length);
  const sampled=rest.length<=room?rest:room>1?Array.from({length:room},(_,i)=>rest[Math.round(i*(rest.length-1)/(room-1))]):rest.slice(0,room);
  return {name,weight,terms:terms.length+names.filter(t=>!terms.includes(t)).length<=queryTermLimit?[...new Set([...names,...terms])]:[...names,...sampled]};
 }).filter(g=>g.terms.length);
 // A name found in most cards (an always-present lead) cannot tell them apart.
 // One person = all their aliases, scored once (CX-012). Names that match no card
 // or most cards are dropped before the limit, so the next person moves up.
 // participants (stage two): cards a person is linked to with a role count as
 // naming them. People the user names this turn (q.named) come first; their
 // names already match as query words, so they add only those links (P-NAME).
 const people=scene?[...(participants?(q.named||[]).map(e=>({...e,linkedOnly:true})):[]),...(q.entities||[])]:[];
 const entityNames=people.map(e=>{const names=[...new Set(e.names.map(normalize))];
  const hits=new Set(docs.filter(d=>participants?.get(e.id)?.has(d.r.id)||!e.linkedOnly&&names.some(n=>nameMentioned(d.title+' '+d.body,n)||aliasMap.get(identityKey(n))?.has(d.r.id))).map(d=>d.r.id));
  return {id:e.id,names,hits};
 }).filter(e=>e.hits.size&&e.hits.size/docs.length<=alwaysPresent).slice(0,entityHintLimit);
 if(scene&&q.entities)onEntities?.(entityNames.map(e=>e.id));
 const terms=[...new Set(groups.flatMap(g=>g.terms))];
 const termAliases=new Map(terms.map(t=>[t,aliasMap.get(identityKey(t))]));
 const match=(d,t)=>d.words.has(t)||termAliases.get(t)?.has(d.r.id)||(explicitNames.has(t)&&nameMentioned(d.title+' '+d.body,t))||(/^[\p{Script=Han}]+$/u.test(t)&&t.length>=2&&(d.title.includes(t)||d.body.includes(t)));
 const df=new Map(terms.map(t=>[t,docs.reduce((n,d)=>n+Number(Boolean(match(d,t))),0)]));
 const idf=t=>Math.log(1+(docs.length+.5)/((df.get(t)||0)+.5));
 const user=groups.find(g=>g.name==='user');
 const aliasesOnly=Boolean(user?.terms.length)&&user.terms.every(t=>aliasMap.has(identityKey(t)));
 // Story aliases (one hop, already resolved): each group counts like one of the
 // user's own words, scaled by tier, once per group however many terms match.
 const aliasGroups=(storyAliases?.groups||[]).map(g=>({id:g.id,terms:g.terms.map(t=>{const term=normalize(t.term),hits=new Set(docs.filter(d=>nameMentioned(d.title+' '+d.body,term)).map(d=>d.r.id));
  return {term,weight:aliasWeights[t.tier]||0,hits,idf:Math.log(1+(docs.length+.5)/(hits.size+.5))};}).filter(t=>t.weight&&t.hits.size)})).filter(g=>g.terms.length);
 const ranked=docs.flatMap(d=>{
  const contributions=new Map();let auxiliary=0;
  const shape=title=>(title?4/(1+.12*d.titleWords.size):1)/(1+.25*Math.log(1+d.words.size/40));
  for(const g of groups){let score=0;for(const t of g.terms){if(!match(d,t))continue;
   // Titles are concise labels; long cards do not win just by mentioning more
   // incidental words. Negations and full source text are retained unchanged.
   // In long narration a named supporting person is a stronger subject signal
   // than incidental scenery. Common leads do not receive this multiplier.
   // Her existing pin modestly strengthens that explicit match, never an
   // unrelated pin. Coverage selection below still balances multiple subjects.
   const named=explicitNames.has(t)&&(df.get(t)||0)/docs.length<=alwaysPresent;
   const title=d.titleWords.has(t)||d.title.includes(t),value=idf(t)*shape(title)*(named&&g.terms.length>=longQueryMin?namedSubjectWeight*(d.r.retrieval_activity==='pinned'?namedPinWeight:1):1);
   score+=value;if(g.name==='user')contributions.set(t,value);
  }if(g.name!=='user')auxiliary+=g.weight*score/Math.max(1,g.terms.length);}
  for(const g of aliasGroups){const best=Math.max(0,...g.terms.filter(t=>t.hits.has(d.r.id)).map(t=>t.weight*t.idf*shape(d.title.includes(t.term))));if(best)contributions.set('alias:'+g.id,best);}
  const userScore=[...contributions.values()].reduce((a,b)=>a+b,0),exactAliases=(user?.terms||[]).filter(t=>aliasMap.get(identityKey(t))?.has(d.r.id)).length;
  let entity=0;for(const e of entityNames)if(e.hits.has(d.r.id))entity+=Math.log(1+(docs.length+.5)/(e.hits.size+.5))*(e.names.some(n=>d.title.includes(n))?2:1)/(1+.25*Math.log(1+d.words.size/40));
  entity=entityNames.length?Math.min(entityCap,entityWeight*entity/entityNames.length):0;
  return userScore||auxiliary||entity?[{d,contributions,userScore,exactAliases,entity,score:userScore+Math.min(.5,auxiliary)+entity}]:[];
 });
 // Coverage-aware selection: several paraphrases of one topic cannot consume
 // all early slots while a second explicit subject is left out.
 const covered=new Map(),ordered=[];
 while(ranked.length&&ordered.length<limit){
  const marginal=x=>.15*x.userScore+.85*Math.max(0,...[...x.contributions].map(([t,v])=>v/(1+(covered.get(t)||0))))+x.score-x.userScore;
  let best=0,bestValue=marginal(ranked[0]);
  for(let i=1;i<ranked.length;i++){const a=ranked[i],b=ranked[best],value=marginal(a);
   if(((aliasesOnly?a.exactAliases-b.exactAliases:0)||value-bestValue||a.exactAliases-b.exactAliases||a.score-b.score)>0){best=i;bestValue=value;}}
  const [x]=ranked.splice(best,1);ordered.push(x);for(const t of x.contributions.keys())covered.set(t,(covered.get(t)||0)+1);
 }
 onCandidates?.(ordered.map((x,i)=>({id:x.d.r.id,revision:x.d.r.revision,rank:i+1,score:x.score,userScore:x.userScore,exactAliases:x.exactAliases,matchedTerms:x.contributions.size,entity:x.entity,algorithm:'segmented-corpus-names-v2'})));
 return ordered.map(x=>x.d.r);
}
