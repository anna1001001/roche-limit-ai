import {rankScopedCards,nameMentioned,namePosition} from './memory-ranking.mjs';
import {randomUUID} from 'node:crypto';
import {sceneRetrievalLimits} from './scene-retrieval.mjs';
// Original turns and evidence remain authoritative; search indexes are rebuildable.
export function installMemoryIndex(db){
 db.exec(`CREATE TABLE IF NOT EXISTS story_entities(id TEXT PRIMARY KEY,conversation TEXT NOT NULL,name TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS story_entity_aliases(conversation TEXT NOT NULL,alias TEXT NOT NULL,entity_id TEXT NOT NULL REFERENCES story_entities(id),PRIMARY KEY(conversation,alias));
 CREATE TABLE IF NOT EXISTS story_card_entities(card_id TEXT PRIMARY KEY REFERENCES story_cards(id) ON DELETE CASCADE,entity_id TEXT NOT NULL REFERENCES story_entities(id));
 CREATE TABLE IF NOT EXISTS story_dirty(conversation TEXT,turn_id TEXT,PRIMARY KEY(conversation,turn_id));
 CREATE TABLE IF NOT EXISTS story_sync(conversation TEXT PRIMARY KEY,boundary INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS story_source_turn ON story_sources(conversation,turn_id,valid);
 CREATE INDEX IF NOT EXISTS story_card_scope ON story_cards(conversation,status,kind);
 CREATE INDEX IF NOT EXISTS story_evidence_source ON story_evidence(source_id);
 CREATE TRIGGER IF NOT EXISTS story_turn_insert AFTER INSERT ON turns BEGIN INSERT OR IGNORE INTO story_dirty VALUES(new.conversation_id,new.id); END;
 CREATE TRIGGER IF NOT EXISTS story_turn_update AFTER UPDATE OF user_text,assistant_text,status,user_deleted,assistant_deleted ON turns BEGIN INSERT OR IGNORE INTO story_dirty VALUES(new.conversation_id,new.id); END;
 CREATE TRIGGER IF NOT EXISTS story_turn_delete AFTER DELETE ON turns BEGIN INSERT OR IGNORE INTO story_dirty VALUES(old.conversation_id,old.id); END;`);
 for(const [table,columns] of [['story_cards','title,body,fact_key'],['story_sources','body']]){
  const index=table+'_search',fresh=!db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(index),names=columns.split(',');
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${index} USING fts5(${columns},content='${table}',content_rowid='rowid',tokenize='trigram');
   CREATE TRIGGER IF NOT EXISTS ${index}_insert AFTER INSERT ON ${table} BEGIN INSERT INTO ${index}(rowid,${columns}) VALUES(new.rowid,${names.map(n=>'new.'+n)}); END;
   CREATE TRIGGER IF NOT EXISTS ${index}_delete AFTER DELETE ON ${table} BEGIN INSERT INTO ${index}(${index},rowid,${columns}) VALUES('delete',old.rowid,${names.map(n=>'old.'+n)}); END;
   CREATE TRIGGER IF NOT EXISTS ${index}_update AFTER UPDATE OF ${columns} ON ${table} BEGIN
    INSERT INTO ${index}(${index},rowid,${columns}) VALUES('delete',old.rowid,${names.map(n=>'old.'+n)});
    INSERT INTO ${index}(rowid,${columns}) VALUES(new.rowid,${names.map(n=>'new.'+n)}); END;`);
  if(fresh)db.exec(`INSERT INTO ${index}(${index}) VALUES('rebuild')`);
 }
 // Exact normalized aliases only: no fuzzy merging or deletion of existing cards.
 for(const r of db.prepare("SELECT c.id,c.conversation,c.title FROM story_cards c LEFT JOIN story_card_entities e ON e.card_id=c.id WHERE c.fact_key LIKE 'character.identity.%' AND e.card_id IS NULL").all())linkEntity(db,r.conversation,r.id,r.title);
}
export function linkEntity(db,conversation,cardId,title){
 const alias=identityKey(title),known=db.prepare('SELECT entity_id FROM story_entity_aliases WHERE conversation=? AND alias=?').get(conversation,alias);
 let entity=db.prepare('SELECT entity_id FROM story_card_entities WHERE card_id=?').get(cardId)?.entity_id||known?.entity_id;
 if(!entity){entity=randomUUID();db.prepare('INSERT INTO story_entities VALUES (?,?,?)').run(entity,conversation,title);}
 if(known&&known.entity_id!==entity)throw Error('人物姓名与另一位人物重合，请先检查身份卡。');
 db.prepare('INSERT OR IGNORE INTO story_entity_aliases VALUES (?,?,?)').run(conversation,alias,entity);
 db.prepare('INSERT OR IGNORE INTO story_card_entities VALUES (?,?)').run(cardId,entity);return entity;
}
export function retrievalTerms(query){
 const normalized=String(query).normalize('NFKC').toLowerCase();
 const words=normalized.match(/[a-z0-9_-]+|[\u3400-\u9fff]+/g)||[];
 const latin=[],han=[];
 for(const w of words){if(/^[\u3400-\u9fff]+$/.test(w)){if(w.length>2){for(let i=0;i<w.length-1;i++){if(i+3<=w.length)han.push(w.slice(i,i+3));han.push(w.slice(i,i+2));}}else han.push(w);}else latin.push(w);}
 // Preserve named Latin phrases anywhere in mixed-language narration; sample
 // Chinese fragments across the whole message instead of truncating its prefix.
 const phrases=normalized.match(/[a-z0-9_-]+(?:[ \t]+[a-z0-9_-]+){1,3}/g)||[];
 const spread=(values,n)=>{const unique=[...new Set(values)];return unique.length<=n?unique:Array.from({length:n},(_,i)=>unique[Math.round(i*(unique.length-1)/(n-1))]);};
 return [...new Set([...spread(phrases,8),...spread(latin,24),...spread(han,40)])];
}
const sceneNoise=new Set(['继续','然后','然后呢','接着','接下来','下去','继续写','好吧','好的','那个','这个','我们','他们','她们','自己','不是','就是','已经','没有','什么','the','a','an','and','or','to','of','in','on','at','for','with','as','is','was','were','are','be','been','it','that','this','he','she','they','we','you','i','my','his','her','our','your','said','then']);
function retrievalGroups(query,{db,conversation}={}){
 if(query?.kind!=='scene-retrieval')return [{name:'query',weight:1,terms:retrievalTerms(query||'')}];
 // A registered name can coincide with a stopword (e.g. An). Preserve such
 // exact current-user aliases only; incidental scene/assistant noise stays out.
 const knownAlias=db&&conversation?db.prepare('SELECT 1 FROM story_entity_aliases WHERE conversation=? AND alias=?'):null;
 const spread=(terms,n)=>terms.length<=n?terms:Array.from({length:n},(_,i)=>terms[Math.round(i*(terms.length-1)/(n-1))]);
 return [['user',8],['scene',2],['assistant',1]].map(([name,weight])=>{
  const terms=retrievalTerms(query[name]||'').filter(term=>!sceneNoise.has(term)||(name==='user'&&knownAlias?.get(conversation,identityKey(term))));
  return {name,weight,terms:name==='user'?terms:spread(terms,sceneRetrievalLimits.auxiliaryTerms)};
 }).filter(group=>group.terms.length);
}
export const hasRetrievalQuery=(query,options)=>Boolean(query?.entities?.length)||retrievalGroups(query,options).some(group=>group.terms.length);
// Registered people (active identity cards) named in recent texts (spec 6.2):
// texts are given most recent first, and within one text the person mentioned
// last comes first. One entry per person with all their aliases; anyone the
// user already named, by any alias, is left out. Unlimited here: the ranking
// drops uninformative names first and then applies its limit (CX-012).
export function mentionedEntities(db,c,texts,{exclude=''}={}){
 const people=new Map();
 for(const r of db.prepare(`SELECT DISTINCT a.alias,a.entity_id FROM story_entity_aliases a JOIN story_card_entities l ON l.entity_id=a.entity_id
  JOIN story_cards c ON c.id=l.card_id WHERE a.conversation=? AND c.conversation=a.conversation AND c.status='active'`).all(c)){
  const name=r.alias.replace(/^character\.identity\./,'').replace(/-/g,' ');if(name.length<2)continue;
  if(!people.has(r.entity_id))people.set(r.entity_id,{id:r.entity_id,names:[]});people.get(r.entity_id).names.push(name);
 }
 const named=new Set([...people.values()].filter(p=>p.names.some(n=>nameMentioned(exclude,n))).map(p=>p.id)),found=new Map();
 for(const text of texts){
  const here=[...people.values()].filter(p=>!named.has(p.id)&&!found.has(p.id)).map(p=>({p,at:Math.max(...p.names.map(n=>namePosition(text||'',n)))})).filter(x=>x.at>=0);
  for(const {p} of here.sort((a,b)=>b.at-a.at||a.p.id.localeCompare(b.p.id)))found.set(p.id,p);
 }
 return [...found.values()];
}
export function indexedCards(db,c,q,limit=80,{includeCold=true,plansOnly=false,onCandidates,onEntities,storyAliases,participants}={}){
 return rankScopedCards(db,c,q,limit,{includeCold,plansOnly,onCandidates,onEntities,identityKey,storyAliases,participants});
}
export function identityKey(title){
 const name=String(title).normalize('NFKC').split(/[:：|（(]/u)[0].replace(/\s*(?:的)?(?:人物)?(?:身份|职位|角色)(?:卡)?\s*$/u,'').trim();
 return 'character.identity.'+name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'').slice(0,90);
}
