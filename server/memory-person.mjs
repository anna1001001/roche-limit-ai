// Memory stage three, round two (docs/memory-stage3-design.md §4, ASTRA D35): a
// person's dossier, derived on demand from cards, names, User's alias groups,
// participant links and secret knowledge. It is never stored, never edited on
// its own and never a source of truth. A name in a card is a mention, not a role;
// a name only inside a quotation is shown as quoted; a name that may belong to
// more than one person is listed as ambiguous instead of being given to anyone.
import {ChatError} from './anthropic.mjs';
import {personName} from './memory-knowledge.mjs';
const fail=message=>{throw new ChatError(message);};
const norm=s=>String(s??'').normalize('NFKC').toLowerCase();
const turnOf=position=>position==null?null:Math.floor(position/10000000);

// Every occurrence of a name, with the boundaries namePosition uses: Latin names
// must stand alone; Chinese names match anywhere.
export function nameSpans(text,name){
 const t=norm(text),n=norm(name).trim();if(n.length<2)return [];
 if(!/[a-z0-9]/.test(n)){const out=[];for(let i=t.indexOf(n);i>=0;i=t.indexOf(n,i+1))out.push([i,i+n.length]);return out;}
 const escaped=n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'[\\s_-]+');
 return [...t.matchAll(new RegExp('(^|[^a-z0-9])('+escaped+')(?=$|[^a-z0-9])','g'))].map(m=>{const s=m.index+m[1].length;return [s,s+m[2].length];});
}
// Whether a position falls inside a quotation (「」『』“”‘’ or straight quotes).
export function insideQuote(text,at){
 const t=norm(text).slice(0,at);
 for(const [open,close] of [['「','」'],['『','』'],['“','”'],['‘','’']])if(t.lastIndexOf(open)>t.lastIndexOf(close))return true;
 return (t.match(/"/g)||[]).length%2===1;
}

export function createPersonDossier(db,{aliases,knowledge}){
 // People: entities with at least one active card, named by their identity card.
 const people=c=>db.prepare(`SELECT e.id,min(k.title) title FROM story_entities e JOIN story_card_entities l ON l.entity_id=e.id
  JOIN story_cards k ON k.id=l.card_id WHERE e.conversation=? AND k.conversation=e.conversation AND k.status='active' GROUP BY e.id`).all(c)
  .map(p=>({id:p.id,name:personName(p.title)||p.title})).sort((a,b)=>a.name.localeCompare(b.name,'zh')||a.id.localeCompare(b.id));
 // Each person's names: the registered identity names, plus the other names in
 // User's confirmed alias groups that contain one of them. A name owned by two
 // or more people is ambiguous.
 function names(c){
  const byEntity=new Map(people(c).map(p=>[p.id,new Set([norm(p.name)])]));
  for(const r of db.prepare('SELECT alias,entity_id FROM story_entity_aliases WHERE conversation=?').all(c)){
   const n=r.alias.replace(/^character\.identity\./,'').replace(/-/g,' ');if(byEntity.has(r.entity_id)&&n.length>=2)byEntity.get(r.entity_id).add(norm(n));}
  for(const g of aliases.active(c)){const terms=g.terms.filter(t=>t.tier!=='weak').map(t=>norm(t.term));
   for(const set of byEntity.values())if(terms.some(t=>set.has(t)))for(const t of terms)set.add(t);}
  const owners=new Map();for(const [id,set] of byEntity)for(const n of set){if(!owners.has(n))owners.set(n,new Set());owners.get(n).add(id);}
  return {byEntity,owners};
 }
 // How a card refers to one person, or null. A shorter name inside a longer
 // matched name belongs to the longer one ("Lily" inside "Lily Chen").
 function attribution(card,entityId,map){
  const text=card.title+'\n'+card.body,spans=[];
  for(const [id,set] of map.byEntity)for(const n of set)for(const [s,e] of nameSpans(text,n))spans.push({id,name:n,s,e});
  const kept=spans.filter(x=>!spans.some(y=>y.s<=x.s&&y.e>=x.e&&y.e-y.s>x.e-x.s));
  const mine=kept.filter(x=>x.id===entityId);if(!mine.length)return null;
  const sure=mine.filter(x=>map.owners.get(x.name).size===1);if(!sure.length)return {via:'ambiguous',names:[...new Set(mine.map(x=>x.name))]};
  return {via:sure.every(x=>insideQuote(text,x.s))?'quoted':'mention'};
 }
 const position=id=>db.prepare('SELECT min(s.position) p FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=? AND s.valid=1 AND s.turn_id IS NOT NULL').get(id)?.p??null;
 const byStory=(a,b)=>(a.position??Infinity)-(b.position??Infinity)||a.title.localeCompare(b.title,'zh');
 function dossier(c,entityId){
  const person=people(c).find(p=>p.id===entityId);if(!person)fail('这个人物不存在，或已经没有有效的卡。');
  const map=names(c),secrets=knowledge.secretCards(c),linked=knowledge.participantCards(c).get(entityId)||new Set();
  const roles=new Map(db.prepare("SELECT card_id,role FROM memory_card_people WHERE entity_id=? AND state='active'").all(entityId).map(r=>[r.card_id,r.role]));
  const identity=db.prepare("SELECT k.id,k.title,k.body FROM story_cards k JOIN story_card_entities l ON l.card_id=k.id WHERE l.entity_id=? AND k.status='active'").all(entityId);
  const own=new Set(identity.map(k=>k.id)),items=[];
  for(const k of db.prepare("SELECT id,kind,title,body FROM story_cards WHERE conversation=? AND status='active' AND fact_key<>'story.current_scene'").all(c)){
   if(own.has(k.id))continue;
   const role=linked.has(k.id)?roles.get(k.id)||null:null,at=attribution(k,entityId,map);if(!role&&!at)continue;
   const p=position(k.id);
   items.push({id:k.id,kind:k.kind,title:k.title,position:p,turn:turnOf(p),via:role?'participant':at.via,role,secret:secrets.has(k.id),...(at?.names?{names:at.names}:{})});
  }
  items.sort(byStory);
  const settled=items.filter(x=>x.via!=='ambiguous'),commitmentKinds=['plan','agreement'];
  const first=settled.find(x=>x.position!=null);
  // Secret knowledge, only where records exist; the dossier never creates any.
  const overview=knowledge.overview(c),know=[];
  for(const s of overview.secrets||[]){const p=s.people?.find(x=>x.entityId===entityId);if(!p)continue;
   const k=p.knowledge?.current,pr=p.promise?.current;if(k||pr)know.push({secretId:s.id,cardTitle:s.cardTitle,knowledge:k?{value:k.value,needsReview:Boolean(k.needsReview)}:null,promise:pr?{value:pr.value,needsReview:Boolean(pr.needsReview)}:null});}
  return {person:{id:person.id,name:person.name,names:[...map.byEntity.get(entityId)],ambiguousNames:[...map.byEntity.get(entityId)].filter(n=>map.owners.get(n).size>1)},
   identity,experiences:settled.filter(x=>!commitmentKinds.includes(x.kind)),commitments:settled.filter(x=>commitmentKinds.includes(x.kind)),ambiguous:items.filter(x=>x.via==='ambiguous'),knowledge:know,
   // Only the earliest record that exists now, not necessarily the first time in the story.
   earliest:first?{position:first.position,turn:first.turn,id:first.id}:null,
   counts:{experiences:settled.filter(x=>!commitmentKinds.includes(x.kind)).length,commitments:settled.filter(x=>commitmentKinds.includes(x.kind)).length,ambiguous:items.filter(x=>x.via==='ambiguous').length}};
 }
 // For Claude (recall_person, personView switch): a short timeline of titles and
 // turns within a budget. Secret cards are left out (their limits come from the
 // knowledge rules, not from this author's view), and so are ambiguous mentions.
 function recall(c,name,{limit=30,budget=3000}={}){
  const wanted=norm(String(name??'').trim());if(wanted.length<2)fail('请给出人物名字。');
  const map=names(c),owners=[...(map.owners.get(wanted)||[])];
  if(!owners.length)return {found:false,text:'没有找到这个名字的人物身份卡。'};
  if(owners.length>1)return {found:false,ambiguous:true,text:'这个名字对应不止一个人物，请用全名。'};
  const d=dossier(c,owners[0]);
  const rows=[...d.experiences,...d.commitments].filter(x=>!x.secret).sort(byStory);
  const line=x=>(x.turn==null?'位置不明':'第 '+x.turn+' 轮')+' · '+x.title+(x.via==='quoted'?'（引语中提到）':x.via==='participant'?'（'+x.role+'）':'');
  const lines=[d.person.name+'：现有记录 '+rows.length+' 条（按剧情顺序；“提到”不等于在场，需要细节用 recall_memory 查标题）'];
  let used=lines[0].length,shown=0;
  for(const x of rows){const l=line(x);if(shown>=limit||used+l.length+1>budget)break;lines.push(l);used+=l.length+1;shown++;}
  if(shown<rows.length)lines.push('另有 '+(rows.length-shown)+' 条未列出');
  return {found:true,person:d.person.name,shown,total:rows.length,text:lines.join('\n'),ids:rows.slice(0,shown).map(x=>x.id)};
 }
 // Every active card's people in one pass: unambiguous mentions (quoted ones
 // too) and participant links. Used by event-group suggestions.
 function peopleByCard(c){
  const map=names(c),links=knowledge.participantCards(c),out=new Map();
  for(const k of db.prepare("SELECT id,title,body FROM story_cards WHERE conversation=? AND status='active'").all(c)){
   const set=new Set();for(const id of map.byEntity.keys()){if(links.get(id)?.has(k.id)){set.add(id);continue;}const at=attribution(k,id,map);if(at&&at.via!=='ambiguous')set.add(id);}
   out.set(k.id,set);
  }
  return out;
 }
 // People named like the two leads (the companion and the user).
 const leads=(c,leadNames)=>{const wanted=new Set(leadNames.map(norm));return new Set(people(c).filter(p=>wanted.has(norm(p.name))).map(p=>p.id));};
 // Every registered or aliased name in the story (normalised).
 const allNames=c=>new Set([...names(c).owners.keys()]);
 return {people,dossier,recall,peopleByCard,leads,allNames};
}
