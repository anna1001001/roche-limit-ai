// Memory stage three, round three (docs/memory-stage3-design.md §3, ASTRA D36):
// event groups. A group ties related, separate experiences together; members
// keep their own text. The system only suggests groups (locally, no model);
// a group takes effect when User confirms it, and she can make her own. The
// read hint (eventGroups switch) is neutral: it says how many related
// records can be looked up, never "this happened N times before".
import {randomUUID,createHash} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
const now=()=>new Date().toISOString();
const fail=message=>{throw new ChatError(message);};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const groupKinds=['event','detail','feeling','state'];
const turnOf=position=>position==null?null:Math.floor(position/10000000);
// Common function characters: a pair containing one says nothing about a theme.
const plain=new Set([...'的了在是和与及跟说不自让被把对向后前时也都就还又着过上下中里到去来个这那他她我你们并而但却才只很太将要会能可已再更最从给为以于其所之得地着呢吗吧啊么些每各该当如若因由此其别没无有一二三两几第次场天晚早今明昨刚何']);
// Terms of a title: Latin words of three letters or more and Chinese character
// pairs without function characters; names are passed in to be left out.
export function titleTerms(title,names=new Set()){
 const t=String(title??'').normalize('NFKC').toLowerCase(),out=new Set((t.match(/[a-z][a-z0-9'-]{2,}/g)||[]).filter(w=>!names.has(w)));
 for(const w of t.match(/[㐀-鿿]+/g)||[])for(let i=0;i<w.length-1;i++){const pair=w.slice(i,i+2);if(!plain.has(pair[0])&&!plain.has(pair[1])&&![...names].some(n=>n.includes(pair)))out.add(pair);}
 return out;
}
// The longest phrase all titles share, with people's names taken out first
// (the person is not the theme) and Latin words kept whole; trimmed of function
// characters. Empty when nothing useful is shared.
export function sharedPhrase(titles,names=new Set(),common=()=>false){
 const strip=x=>{let t=String(x).normalize('NFKC').toLowerCase();for(const n of [...names].sort((a,b)=>b.length-a.length))t=t.split(n).join('｜');return t;};
 const [first,...rest]=titles.map(strip),latin=ch=>/[a-z0-9]/.test(ch||'');let best='';
 // The phrase occurs in t without cutting a Latin word at either end.
 const whole=(t,p)=>{for(let i=t.indexOf(p);i>=0;i=t.indexOf(p,i+1))if(!(latin(p[0])&&latin(t[i-1]))&&!(latin(p.at(-1))&&latin(t[i+p.length])))return true;return false;};
 for(let i=0;i<first.length;i++){if(latin(first[i])&&latin(first[i-1]))continue;
  for(let j=first.length;j>i+best.length;j--){if(latin(first[j-1])&&latin(first[j]))continue;const p=first.slice(i,j).trim();
   if(p.length>best.length&&!p.includes('｜')&&rest.every(x=>whole(x,p))&&!common(p))best=p;}}
 best=best.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu,'');while(best&&plain.has(best[0]))best=best.slice(1);while(best&&plain.has(best.at(-1)))best=best.slice(0,-1);
 return best.length>=(/^[a-z0-9 ]+$/.test(best)?3:2)?best.slice(0,40):'';
}

export function createEventGroups(db,{dossiers,knowledge,protagonists}){
 db.exec(`CREATE TABLE IF NOT EXISTS memory_event_groups(
  id TEXT PRIMARY KEY,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  title TEXT NOT NULL,state TEXT NOT NULL,origin TEXT NOT NULL,member_key TEXT NOT NULL,revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS memory_event_groups_state ON memory_event_groups(conversation,state);
 CREATE TABLE IF NOT EXISTS memory_event_group_members(
  group_id TEXT NOT NULL REFERENCES memory_event_groups(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL REFERENCES story_cards(id) ON DELETE CASCADE,added_at TEXT NOT NULL,PRIMARY KEY(group_id,card_id));
 CREATE INDEX IF NOT EXISTS memory_event_group_members_card ON memory_event_group_members(card_id);`);
 const group=(c,id)=>db.prepare('SELECT * FROM memory_event_groups WHERE id=? AND conversation=?').get(id,c);
 const memberIds=id=>db.prepare('SELECT card_id FROM memory_event_group_members WHERE group_id=?').all(id).map(r=>r.card_id);
 const keyOf=ids=>digest([...ids].sort());
 const position=id=>db.prepare('SELECT min(s.position) p FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=? AND s.valid=1 AND s.turn_id IS NOT NULL').get(id)?.p??null;
 const card=(c,id)=>db.prepare('SELECT id,kind,title,status,fact_key FROM story_cards WHERE id=? AND conversation=?').get(id,c);
 // Members that count now: active cards of this story, in story order.
 function members(c,g,{secrets=knowledge.secretCards(c),cut=null}={}){
  return memberIds(g.id).map(id=>card(c,id)).filter(Boolean).map(k=>({...k,position:position(k.id)})).map(k=>({...k,turn:turnOf(k.position),
   counts:k.status==='active'&&!secrets.has(k.id)&&(cut==null||knowledge.cardWrittenBefore(k.id,cut))}))
   .sort((a,b)=>(a.position??Infinity)-(b.position??Infinity));
 }
 const view=(c,g)=>{const list=members(c,g);return {id:g.id,title:g.title,state:g.state,origin:g.origin,revision:g.revision,createdAt:g.created_at,
  members:list.map(m=>({id:m.id,title:m.title,turn:m.turn,status:m.status,counts:m.counts})),effective:g.state==='active'&&list.filter(m=>m.counts).length>=2};};
 const touch=(g,patch={})=>{const keys=Object.keys(patch);db.prepare(`UPDATE memory_event_groups SET ${keys.map(k=>k+'=?,').join('')}revision=revision+1,updated_at=? WHERE id=?`).run(...keys.map(k=>patch[k]),now(),g.id);};
 const checkTitle=t=>{t=String(t??'').trim();if(!t||t.length>40)fail('组名不能为空，也不能超过 40 字。');return t;};
 const usable=(c,id)=>{const k=card(c,id);if(!k||k.status!=='active'||!groupKinds.includes(k.kind)||k.fact_key.startsWith('character.identity.'))fail('只能把有效的经历、细节、感受或状态卡加入事件组。');return k;};
 // ---- Suggestions (local). Two cards are linked when their titles share a
 // distinctive term (in 2–6 titles) and they name a person other than the two
 // leads. Possible duplicates are left to the merge suggestions instead.
 function suggest(c){
  const secrets=knowledge.secretCards(c),people=dossiers.peopleByCard(c),leads=dossiers.leads(c,protagonists());
  const cards=db.prepare(`SELECT id,title FROM story_cards WHERE conversation=? AND status='active' AND kind IN (${groupKinds.map(()=>'?').join(',')}) AND fact_key NOT LIKE 'character.identity.%'`).all(c,...groupKinds).filter(k=>!secrets.has(k.id));
  // Names are left out of themes: registered names, their single Latin words, and the two leads.
  const names=new Set([...dossiers.allNames(c)].flatMap(n=>[n,...n.split(/\s+/).filter(w=>/^[a-z]{3,}$/.test(w))]).concat(protagonists().map(n=>String(n).normalize("NFKC").toLowerCase()))),terms=new Map(cards.map(k=>[k.id,titleTerms(k.title,names)])),df=new Map();
  for(const set of terms.values())for(const t of set)df.set(t,(df.get(t)||0)+1);
  const byTerm=new Map();for(const k of cards)for(const t of terms.get(k.id))if(df.get(t)>=2&&df.get(t)<=6){if(!byTerm.has(t))byTerm.set(t,[]);byTerm.get(t).push(k.id);}
  const duplicate=new Set(db.prepare("SELECT a_id,b_id FROM memory_merge_candidates WHERE conversation=? AND state IN ('open','later')").all(c).map(r=>[r.a_id,r.b_id].sort().join(':')));
  const parent=new Map(cards.map(k=>[k.id,k.id])),find=x=>{while(parent.get(x)!==x)x=parent.get(x);return x;},shared=new Map();
  for(const [t,ids] of byTerm)for(let i=0;i<ids.length;i++)for(let j=i+1;j<ids.length;j++){
   const a=ids[i],b=ids[j];if(duplicate.has([a,b].sort().join(':')))continue;
   if(![...(people.get(a)||[])].some(p=>!leads.has(p)&&people.get(b)?.has(p)))continue;
   // A bridge card must not join unrelated themes transitively. Every member
   // needs a common distinctive term and the same non-lead person.
   const joined=cards.filter(k=>find(k.id)===find(a)||find(k.id)===find(b)).map(k=>k.id);
   if(![...terms.get(a)].some(term=>df.get(term)<=6&&joined.every(id=>terms.get(id).has(term))))continue;
   if(![...(people.get(a)||[])].some(p=>!leads.has(p)&&joined.every(id=>people.get(id)?.has(p))))continue;
   parent.set(find(a),find(b));for(const id of [a,b]){if(!shared.has(id))shared.set(id,new Map());shared.get(id).set(t,(shared.get(id).get(t)||0)+1);}
  }
  const components=new Map();for(const k of cards){if(!shared.has(k.id))continue;const r=find(k.id);if(!components.has(r))components.set(r,[]);components.get(r).push(k.id);}
  const known=new Set(db.prepare('SELECT member_key FROM memory_event_groups WHERE conversation=?').all(c).map(r=>r.member_key));
  const active=db.prepare("SELECT id FROM memory_event_groups WHERE conversation=? AND state='active'").all(c).map(g=>new Set(memberIds(g.id)));
  // At most twenty wait at once, however often this runs (the weekly digest refreshes it).
  let added=db.prepare("SELECT count(*) n FROM memory_event_groups WHERE conversation=? AND state='suggested'").get(c).n;const at=now(),lowered=cards.map(k=>String(k.title).normalize('NFKC').toLowerCase());
  for(const ids of components.values()){
   if(ids.length<2||ids.length>8||added>=20)continue;const key=keyOf(ids);if(known.has(key))continue;
   if(active.some(set=>ids.every(id=>set.has(id))))continue;
   const counts=new Map();for(const id of ids)for(const [t,n] of shared.get(id))counts.set(t,(counts.get(t)||0)+n);
   // A phrase found in more than six titles is too common to name a theme (a lead's name, a stock word).
   const title=sharedPhrase(ids.map(id=>cards.find(k=>k.id===id).title).filter(Boolean),names,p=>lowered.filter(t=>t.includes(p)).length>6)||[...counts].sort((a,b)=>b[1]-a[1]||b[0].length-a[0].length||a[0].localeCompare(b[0]))[0][0];
   const id=randomUUID();db.prepare('INSERT INTO memory_event_groups VALUES (?,?,?,?,?,?,?,?,?)').run(id,c,title,'suggested','local',key,1,at,at);
   for(const cardId of ids)db.prepare('INSERT INTO memory_event_group_members VALUES (?,?,?)').run(id,cardId,at);added++;
  }
  return db.prepare("SELECT count(*) n FROM memory_event_groups WHERE conversation=? AND state='suggested'").get(c).n;
 }
 // ---- The read hint (eventGroups switch): for each confirmed group with a
 // delivered member, the number of its other records that count now, and up
 // to three of their titles. At a story cut the group name is left out, since
 // a name chosen later may give away how things end (ASTRA D36).
 function hint(c,{delivered=new Set(),cut=null,budget=500,cost=x=>JSON.stringify(x).length}={}){
  const trace={groups:[],related:0};if(!delivered.size)return {item:null,trace};
  const secrets=knowledge.secretCards(c),lines=[];
  const ids=[...new Set(db.prepare(`SELECT m.group_id FROM memory_event_group_members m JOIN memory_event_groups g ON g.id=m.group_id WHERE g.conversation=? AND g.state='active' AND m.card_id IN (${[...delivered].map(()=>'?').join(',')})`).all(c,...delivered).map(r=>r.group_id))];
  const item=list=>({id:'event-groups',kind:'context',fact_key:'story.event_groups',title:'相关记录（事件组，按需查）',body:list.join('\n')});
  for(const id of ids){const g=group(c,id),list=members(c,g,{secrets,cut}).filter(m=>m.counts);
   if(list.length<2||!list.some(m=>delivered.has(m.id)))continue;
   const others=list.filter(m=>!delivered.has(m.id));if(!others.length)continue;
   let line='';for(let n=Math.min(3,others.length);n>=0;n--){
    const candidate=(cut==null?'「'+g.title+'」':'同一组')+'：还有 '+others.length+' 条有效关联记录可查'+(n?'（'+others.slice(0,n).map(m=>m.title).join('、')+(others.length>n?'…':'')+'）':'')+'。这不代表发生过几次。用 recall_memory 的 group_id='+g.id+' 查阅；同组不代表角色知情。';
    if(cost(item([...lines,candidate]))<=budget){line=candidate;break;}
   }
   if(!line)continue;lines.push(line);trace.groups.push({id:g.id,revision:g.revision,related:others.length});trace.related+=others.length;
  }
  return {item:lines.length?item(lines):null,trace};
 }
 return {
  suggest,hint,
  readable(c,id,{cut=null}={}){
   const g=group(c,id);if(!g||g.state!=='active')fail('当前故事没有这个已确认事件组。');
   return {id:g.id,title:cut==null?g.title:'同一组',members:members(c,g,{cut}).filter(m=>m.counts)};
  },
  overview(c){
   const rows=db.prepare("SELECT * FROM memory_event_groups WHERE conversation=? AND state IN ('active','suggested') ORDER BY state='suggested',updated_at DESC LIMIT 100").all(c).map(g=>view(c,g));
   return {groups:rows.filter(g=>g.state==='active'),suggestions:rows.filter(g=>g.state==='suggested')};
  },
  decide(c,{id,revision,decision,title}={}){
   const g=group(c,id);if(!g)fail('事件组不存在。');if(g.revision!==revision)fail('事件组已变化，请刷新后重试。');if(g.state!=='suggested')fail('这条建议已经处理过了。');
   if(decision==='dismiss'){touch(g,{state:'dismissed'});return view(c,group(c,id));}
   if(decision!=='confirm')fail('未知的处理方式。');
   const t=checkTitle(title??g.title);if(members(c,g).filter(m=>m.counts).length<2)fail('这组里有效的卡不到两张，不能确认。');
   touch(g,{state:'active',title:t});return view(c,group(c,id));
  },
  create(c,{title,cardIds=[]}={}){
   const t=checkTitle(title),ids=[...new Set(cardIds.map(String))];if(!ids.length||ids.length>30)fail('请选 1 到 30 张卡。');for(const id of ids)usable(c,id);
   const id=randomUUID(),at=now();db.prepare('INSERT INTO memory_event_groups VALUES (?,?,?,?,?,?,?,?,?)').run(id,c,t,'active','anna',keyOf(ids),1,at,at);
   for(const cardId of ids)db.prepare('INSERT INTO memory_event_group_members VALUES (?,?,?)').run(id,cardId,at);return view(c,group(c,id));
  },
  update(c,{id,revision,action,cardId,title}={}){
   const g=group(c,id);if(!g)fail('事件组不存在。');if(g.revision!==revision)fail('事件组已变化，请刷新后重试。');if(g.state!=='active'&&!(g.state==='suggested'&&action==='remove'))fail('只能修改已生效的事件组，或移出建议组成员。');
   if(action==='rename')touch(g,{title:checkTitle(title)});
   else if(action==='add'){usable(c,String(cardId));if(memberIds(id).length>=30)fail('一组最多 30 张卡。');db.prepare('INSERT OR IGNORE INTO memory_event_group_members VALUES (?,?,?)').run(id,String(cardId),now());touch(g,{member_key:g.origin==='local'?g.member_key:keyOf(memberIds(id))});}
   else if(action==='remove'){
    // Keep the original suggestion fingerprint: refreshing must not undo User's exclusions.
    const renamed=g.state==='suggested'&&title!==undefined?{title:checkTitle(title)}:{};
    if(!memberIds(id).includes(String(cardId)))fail('这张卡已经不在组里，请刷新后重试。');
    db.prepare('DELETE FROM memory_event_group_members WHERE group_id=? AND card_id=?').run(id,String(cardId));
    touch(g,{...renamed,member_key:g.origin==='local'?g.member_key:keyOf(memberIds(id))});
   }
   else if(action==='dissolve')touch(g,{state:'dissolved'});
   else fail('未知的事件组操作。');
   return view(c,group(c,id));
  }
 };
}
