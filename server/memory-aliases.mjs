// Story aliases (spec 3.1, ASTRA alias contract CC007 §5). User's decision
// (2026-10-24): when she says in chat that two names mean the same thing,
// Claude records it from her own words and it takes effect at once; she can
// revoke it on the Memory page. New tables only: story_entity_aliases (people,
// written by old code with a three-column VALUES) is never altered.
import {createHash,randomUUID} from 'node:crypto';
import {namePosition,aliasWeights} from './memory-ranking.mjs';
import {ChatError} from './anthropic.mjs';

export {aliasWeights};
export const aliasWeightsVersion='a1';
const limits={sets:3,terms:8,termsPerSet:6};
const tiers=['explicit','strong','weak'];
const now=()=>new Date().toISOString();
const hash=s=>createHash('sha256').update(String(s)).digest('hex');
export const normalizeAlias=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
const fail=message=>{throw new ChatError(message);};

export function createMemoryAliases(db){
 db.exec(`CREATE TABLE IF NOT EXISTS memory_alias_sets(
  id TEXT PRIMARY KEY,
  conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  canonical TEXT NOT NULL,origin TEXT NOT NULL,state TEXT NOT NULL,
  revision INTEGER NOT NULL,confirmed_revision INTEGER,evidence TEXT NOT NULL,
  created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS memory_alias_terms(set_id TEXT NOT NULL REFERENCES memory_alias_sets(id) ON DELETE CASCADE,term TEXT NOT NULL,tier TEXT NOT NULL,PRIMARY KEY(set_id,term));
 CREATE TABLE IF NOT EXISTS memory_alias_events(set_id TEXT NOT NULL REFERENCES memory_alias_sets(id) ON DELETE CASCADE,revision INTEGER NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS memory_alias_scope ON memory_alias_sets(conversation,state);`);
 const terms=id=>db.prepare('SELECT term,tier FROM memory_alias_terms WHERE set_id=? ORDER BY CASE tier WHEN \'explicit\' THEN 0 WHEN \'strong\' THEN 1 ELSE 2 END,term').all(id);
 const event=(id,revision,action,actor)=>db.prepare('INSERT INTO memory_alias_events VALUES (?,?,?,?,?)').run(id,revision,action,actor,now());
 // Evidence is User's message: it must still exist unedited in this story.
 // An edit or deletion (also by older code during a rollback) withdraws it.
 const evidenceValid=(c,e)=>{const t=db.prepare('SELECT user_text,user_deleted FROM turns WHERE id=? AND conversation_id=?').get(e.turn,c);
  return Boolean(t&&!t.user_deleted&&hash(t.user_text)===e.fingerprint&&t.user_text.includes(e.quote));};
 // Each statement links exactly the names submitted with it (ASTRA A2): a name
 // counts only through a still-valid statement that linked it, and names are
 // connected only through such statements, so a stale link can neither revive
 // a name nor join two unrelated statements. Entries written before `terms`
 // existed are rebuilt from the stored rows (ASTRA L1): every name row was
 // added by one statement, so a name in such an entry's quote counts only
 // when no other statement of the set could have added it. A name its quote
 // merely mentions, or one another statement may have added, links nothing.
 const linked=(evidence,list)=>{
  const could=evidence.map(e=>new Set(Array.isArray(e.terms)?e.terms:list.filter(t=>namePosition(e.quote,t.term)>=0).map(t=>t.term)));
  return evidence.map((e,i)=>Array.isArray(e.terms)?e.terms:[...could[i]].filter(t=>could.every((other,j)=>j===i||!other.has(t))));
 };
 // cut (evaluation only, a story position): a statement said in a turn at or after it does not count yet.
 const saidBefore=(c,e,cut)=>cut==null||(db.prepare('SELECT seq FROM turns WHERE id=? AND conversation_id=?').get(e.turn,c)?.seq??Infinity)*10000000<cut;
 const sets=(c,{cut=null}={})=>db.prepare('SELECT * FROM memory_alias_sets WHERE conversation=? ORDER BY created_at,id').all(c).map(s=>{
  const evidence=JSON.parse(s.evidence),all=terms(s.id),links=linked(evidence,all),valid=links.filter((_,i)=>evidenceValid(c,evidence[i])&&saidBefore(c,evidence[i],cut));
  const supported=new Set(valid.flat()),list=all.map(t=>({...t,supported:supported.has(t.term)}));
  // Connected groups of names over valid statements only.
  const parent=new Map([...supported].map(t=>[t,t])),find=t=>{while(parent.get(t)!==t)t=parent.get(t);return t;};
  for(const group of valid)for(const t of group.slice(1))parent.set(find(t),find(group[0]));
  const byRoot=new Map();for(const t of list.filter(x=>x.supported)){const r=find(t.term);if(!byRoot.has(r))byRoot.set(r,[]);byRoot.get(r).push(t);}
  const usable=s.state==='active'&&s.confirmed_revision===s.revision;
  // A group works when it has an explicit name and at least one other name.
  const components=usable?[...byRoot.values()].filter(g=>g.length>=2&&g.some(t=>t.tier==='explicit')):[];
  return {...s,evidence,terms:list,valid:valid.length===evidence.length,components,effective:components.length>0};});
 // Each working group expands on its own (its id carries the group number).
 const active=(c,options)=>sets(c,options).flatMap(s=>s.components.map((g,i)=>({...s,id:s.components.length>1?s.id+'#'+i:s.id,setId:s.id,terms:g})));
 // Position of the first mention, with the same boundaries as namePosition.
 const firstPosition=(text,term)=>{const t=normalizeAlias(text);if(!/[a-z0-9]/.test(term))return t.indexOf(term);
  const m=new RegExp('(^|[^a-z0-9])('+term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'[\\s_-]+')+')(?=$|[^a-z0-9])').exec(t);return m?m.index+m[1].length:-1;};
 // A revoked relation between two names stays revoked whatever the tiers,
 // order or label; another object sharing only a description is fine (A1).
 const revokedLink=(all,candidate)=>all.some(s=>{if(s.state!=='revoked')return false;const common=s.terms.filter(t=>candidate.has(t.term));
  return common.length>=2&&common.some(t=>t.tier==='explicit'||candidate.get(t.term)==='explicit');});
 const version=c=>hash(active(c).map(s=>s.id+':'+s.revision+':'+s.terms.map(t=>t.term).join(',')).join('|')).slice(0,16);
 return {
  list:sets,active,version,
  // input: {terms:[{term,tier}], canonical?, quote}; turn: User's current message.
  record(c,input,turn){
   if(!turn||turn.conversation_id!==c||turn.user_deleted)fail('别名只能来自 User 本轮的消息。');
   const quote=String(input?.quote||'');if(!quote.trim()||quote.length>300||!turn.user_text.includes(quote))fail('quote 必须逐字引用 User 本轮的消息。');
   const given=Array.isArray(input?.terms)?input.terms:[];if(given.length<2||given.length>limits.termsPerSet)fail('一组别名需要 2 到 6 个说法。');
   const list=[...new Map(given.map(x=>[normalizeAlias(x?.term),{term:normalizeAlias(x?.term),tier:x?.tier}])).values()];
   for(const x of list){if(x.term.length<2||x.term.length>40)fail('每个说法 2 到 40 个字。');if(!tiers.includes(x.tier))fail('级别只能是 explicit、strong 或 weak。');
    if(namePosition(quote,x.term)<0)fail('每个说法都必须出现在 User 的原话里：'+x.term);}
   if(list.length<2||!list.some(x=>x.tier==='explicit'))fail('至少需要一个明确别名（explicit）和另一个说法。');
   // Judge the whole sentence the quote sits in, so trimming the quote cannot
   // drop a "不要记" or a negation (ASTRA A4). A hypothetical, an example or a
   // "don't record" sentence ("不要把…记成…", "…是错误示例", ASTRA L2) is not an
   // alias; neither is a negation between two names ("PS5 不是索尼游戏机") or
   // after both ("…不是同一个东西"). An affirmation after the negation ("不是旧
   // 那台，就是…") still is one.
   const at=turn.user_text.indexOf(quote),boundary=/[。！？!?\n；;]/u;
   let from=at;while(from>0&&!boundary.test(turn.user_text[from-1]))from--;
   let to=at+quote.length;while(to<turn.user_text.length&&!boundary.test(turn.user_text[to]))to++;
   const sentence=turn.user_text.slice(from,to);
   if(/不要记|别记|不用记|不必记|假如|如果|假设|比如说|打个比方|错误示例|反例|举个例子|举例/u.test(sentence)||/(?:不要|别|不用|不必)把.*?(?:记成|记为|记作|当成|当作)/u.test(sentence))
    fail('这句话是假设或举例，或说了不要记，不能记成别名。');
   for(const a of list)for(const b of list){const pa=firstPosition(sentence,a.term),pb=firstPosition(sentence,b.term);if(pa<0||pb<=pa)continue;
    const between=normalizeAlias(sentence).slice(pa+a.term.length,pb),neg=between.search(/并不是|不是|并非|不算|不等于|不同于|不叫|别把/u);
    if(neg>=0&&!/就是|也就是|而是|其实是|才是|叫做|叫/u.test(between.slice(neg+2)))fail('原话里这两个说法是否定关系，不能记成别名。');}
   const last=Math.max(...list.map(x=>{const p=firstPosition(sentence,x.term);return p<0?-1:p+x.term.length;}));
   const tail=normalizeAlias(sentence).slice(last).split(/[，,]/u)[0];
   if(/(不是|并非|不算|不再是)(同一|一回事|一个|一样)|不一样|不相同|两回事/u.test(tail))fail('原话里这两个说法是否定关系，不能记成别名。');
   const explicit=new Set(list.filter(x=>x.tier==='explicit').map(x=>x.term)),all=sets(c),proposed=new Map(list.map(x=>[x.term,x.tier]));
   // A revoked mapping is never revived by repeating it; User restores it herself.
   const refused='这个别名 User 撤销过；需要她在记忆页恢复。';
   if(revokedLink(all,proposed))fail(refused);
   const evidence={turn:turn.id,quote,fingerprint:hash(turn.user_text),terms:list.map(x=>x.term)};
   const existing=all.find(s=>s.state==='active'&&s.terms.some(t=>t.tier==='explicit'&&explicit.has(t.term)));
   if(existing&&revokedLink(all,new Map([...existing.terms.map(t=>[t.term,t.tier]),...proposed])))fail(refused);
   const result=(id,revision,extra={})=>{const s=sets(c).find(x=>x.id===id);return {id,revision,state:s.state,effective:s.effective,effectiveTerms:s.components.flat().map(t=>t.term),...extra};};
   db.exec('SAVEPOINT memory_alias');
   try{
    let id,revision;
    if(existing){
     const have=new Map(existing.terms.map(t=>[t.term,t.tier])),rank=t=>tiers.indexOf(t);
     const added=list.filter(x=>!have.has(x.term)||rank(x.tier)<rank(have.get(x.term)));
     if(!added.length&&existing.evidence.some(e=>e.turn===turn.id)){db.exec('RELEASE memory_alias');return result(existing.id,existing.revision,{unchanged:true});}
     if(have.size+list.filter(x=>!have.has(x.term)).length>limits.termsPerSet)fail('这组别名已经很多了，请先在记忆页整理。');
     for(const x of added)db.prepare('INSERT INTO memory_alias_terms VALUES (?,?,?) ON CONFLICT(set_id,term) DO UPDATE SET tier=excluded.tier').run(existing.id,x.term,x.tier);
     id=existing.id;revision=existing.revision+1;
     db.prepare('UPDATE memory_alias_sets SET revision=?,confirmed_revision=?,evidence=?,updated_at=? WHERE id=?').run(revision,revision,JSON.stringify([...existing.evidence,evidence]),now(),id);
     event(id,revision,'extend','anna-statement');
    }else{
     id=randomUUID();revision=1;const canonical=normalizeAlias(input.canonical)||list.find(x=>x.tier==='explicit').term;
     db.prepare('INSERT INTO memory_alias_sets VALUES (?,?,?,?,?,?,?,?,?,?)').run(id,c,canonical.slice(0,40),'anna-statement','active',1,1,JSON.stringify([evidence]),now(),now());
     for(const x of list)db.prepare('INSERT INTO memory_alias_terms VALUES (?,?,?)').run(id,x.term,x.tier);
     event(id,1,'record','anna-statement');
    }
    db.exec('RELEASE memory_alias');return result(id,revision);
   }catch(e){db.exec('ROLLBACK TO memory_alias; RELEASE memory_alias');throw e;}
  },
  setState(c,{id,revision,state}){
   if(!['revoked','active'].includes(state))fail('无效的别名操作。');
   const s=db.prepare('SELECT * FROM memory_alias_sets WHERE id=? AND conversation=?').get(id,c);if(!s)fail('别名不存在。');if(s.revision!==revision)fail('别名已变化，请刷新后重试。');
   // Restoring is User re-confirming this exact version.
   db.prepare('UPDATE memory_alias_sets SET state=?,revision=?,confirmed_revision=?,updated_at=? WHERE id=?').run(state,revision+1,state==='active'?revision+1:s.confirmed_revision,now(),id);
   event(id,revision+1,state==='active'?'restore':'revoke','anna');
  },
  // One hop from User's current words. Untriggered = no change at all.
  expand(c,userText,contextTexts=[],{cut=null}={}){
   const user=normalizeAlias(userText),pool=active(c,{cut}),context=contextTexts.filter(Boolean).join('\n');
   const trig=pool.map(s=>({s,hits:s.terms.filter(t=>t.tier!=='weak'&&namePosition(user,t.term)>=0)})).filter(x=>x.hits.length);
   const owners=term=>pool.filter(s=>s.terms.some(t=>t.term===term&&t.tier!=='weak'));
   const ambiguous=new Set(),kept=[],namedNow=new Set(trig.filter(x=>x.hits.some(t=>t.tier==='explicit')).map(x=>x.s.id));
   for(const x of trig){
    if(namedNow.has(x.s.id)){kept.push(x);continue;}
    // Strong descriptions shared by several sets: a name User says in this
    // message decides first (A3); only then the recent scene; else ambiguous.
    const shared=x.hits.filter(t=>owners(t.term).length>1);
    if(!shared.length){kept.push(x);continue;}
    const rivals=[...new Set(shared.flatMap(t=>owners(t.term)))];
    if(rivals.some(s=>s.id!==x.s.id&&namedNow.has(s.id)))continue;
    const named=rivals.filter(s=>s.terms.some(t=>t.tier==='explicit'&&namePosition(context,t.term)>=0));
    if(named.length===1&&named[0].id===x.s.id)kept.push(x);else shared.forEach(t=>ambiguous.add(t.term));
   }
   // Order by where User's sentence first mentions each set; stable on ties.
   const first=x=>Math.min(...x.hits.map(t=>namePosition(user,t.term)).filter(p=>p>=0));
   let budget=limits.terms;const groups=[];
   for(const x of kept.sort((a,b)=>first(a)-first(b)||a.s.id.localeCompare(b.s.id)).slice(0,limits.sets)){
    const more=x.s.terms.filter(t=>t.tier!=='weak'&&namePosition(user,t.term)<0).slice(0,budget);budget-=more.length;
    if(more.length)groups.push({id:x.s.id,revision:x.s.revision,terms:more.map(t=>({term:t.term,tier:t.tier}))});
   }
   return {version:version(c),weights:aliasWeightsVersion,groups,ambiguous:ambiguous.size};
  }
 };
}
