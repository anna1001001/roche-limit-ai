import {DatabaseSync,backup} from 'node:sqlite';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const cardFields='id conversation kind title body fact_key status locked reason revision created_at updated_at trashed_at'.split(' ');
const metaFields='activity protected origin salience plan_status priority effective_text plan_evidence anchor_source anchor_position time_json agreement_status'.split(' ');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const check=(ok,message)=>{if(!ok)throw Error(message);};
const rows=(db,table)=>db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
const present=(db,table)=>Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table));

// The human-reviewed plan is the only authority for membership and body text.
// Similarity scores are deliberately not accepted here as merge instructions.
export function applyReviewedMerges(db,{cards},plan,{commit=false}={}){
 const byN=new Map(cards.map(c=>[c.n,c]));
 const touched=new Set();
 const references=[['story_selection_jobs','card_id',null],['phone_saved_memory','card_id',null],['tool_receipts','entry_id',"action='remember'"]].filter(([table])=>present(db,table));
 const unchangedTables=['turns','conversations','story_current_state','story_current_state_versions','story_sources','story_scene_marks','story_runs','story_source_retries','story_dirty','phone_calls','phone_lines','entries'].filter(t=>present(db,t));
 const audit={createdAt:new Date().toISOString(),committed:commit,groups:[],unchangedTables:{},referencesChanged:0};
 db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
 try{
  for(const table of unchangedTables)audit.unchangedTables[table]=digest(rows(db,table));
  const beforeCounts=db.prepare('SELECT conversation,status,count(*) count FROM story_cards GROUP BY conversation,status ORDER BY conversation,status').all();
  const prepared=[];
  for(const p of plan.merges){
   check(p.members.length>=2&&p.members.includes(p.keep),'Invalid merge group');
   check(p.title.trim()&&p.title.length<=100&&p.body.trim()&&p.body.length<=1800,'Card text outside supported limits: '+p.keep);
   const members=p.members.map(n=>{
    const expected=byN.get(n);check(expected&&!touched.has(expected.id),'Unknown/repeated card: '+n);touched.add(expected.id);
    const card=db.prepare('SELECT * FROM story_cards WHERE id=?').get(expected.id);
    check(card&&cardFields.every(k=>card[k]===expected[k]),'Card changed since review: '+n);
    check(['active','review'].includes(card.status),'Ineligible card: '+n);
    const meta=db.prepare('SELECT * FROM story_card_lifecycle WHERE card_id=?').get(card.id);
    check(meta&&meta.revision===expected.lifecycle_revision&&metaFields.every(k=>meta[k]===expected[k]),'Lifecycle changed since review: '+n);
    const evidence=db.prepare('SELECT e.*,s.valid,s.turn_id,s.role,s.position,s.fingerprint FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE card_id=? ORDER BY e.source_id').all(card.id);
    const normalized=es=>es.map(e=>({source_id:e.source_id,quote:e.quote,valid:e.valid,turn_id:e.turn_id,role:e.role,position:e.position,fingerprint:e.fingerprint})).sort((a,b)=>a.source_id.localeCompare(b.source_id));
    check(digest(normalized(evidence))===digest(normalized(expected.evidence)),'Evidence changed since review: '+n);
    const entity=db.prepare('SELECT * FROM story_card_entities WHERE card_id=?').get(card.id)||null;
    return {n,card,meta,evidence,entity};
   });
   const keep=members.find(m=>m.n===p.keep),conversation=keep.card.conversation;
   check(members.every(m=>m.card.conversation===conversation),'Cross-story merge is forbidden');
   check(!members.some(m=>m.card.status==='review')||members.every(m=>m.card.status==='review')||p.decision,'A review card needs an explicit reviewed decision before absorption');
   const entities=new Set(members.map(m=>m.entity?.entity_id).filter(Boolean));
   check(entities.size<=1&&(!entities.size||keep.entity),'Entity identity must not change');
   const activity=p.activity||(members.some(m=>m.meta.activity==='pinned')?'pinned':keep.meta.activity);
   check(['normal','pinned','cold'].includes(activity),'Invalid activity');
   check(p.activity||!members.some(m=>m.meta.activity==='cold')||members.every(m=>m.meta.activity==='cold'),'Mixed cold/active group requires a reviewed activity decision');
   const collected=new Map();
   for(const m of members)for(const e of m.evidence){
    const source=db.prepare('SELECT * FROM story_sources WHERE id=?').get(e.source_id);
    check(source?.valid===1&&source.conversation===conversation&&source.body.includes(e.quote),'Invalid or stale original evidence: '+m.n);
    if(source.turn_id&&present(db,'turns')){
     const turn=db.prepare('SELECT * FROM turns WHERE id=?').get(source.turn_id);
     check(turn&&turn.conversation_id===conversation&&!turn[source.role+'_deleted']&&createHash('sha256').update(turn[source.role+'_text']||'').digest('hex')===source.fingerprint,'Original message changed before reconciliation: '+m.n);
    }
    if(!collected.has(e.source_id))collected.set(e.source_id,{source,quotes:new Set()});
    collected.get(e.source_id).quotes.add(e.quote);
   }
   check(collected.size<=16,'Merged evidence exceeds supported source count: '+p.keep);
   const evidence=[...collected].map(([source_id,{source,quotes}])=>{
    const starts=[...quotes].map(q=>source.body.indexOf(q)),ends=[...quotes].map((q,i)=>starts[i]+q.length);
    const quote=source.body.slice(Math.min(...starts),Math.max(...ends));
    check(quote.length<=1800&&[...quotes].every(q=>quote.includes(q)),'Evidence cannot be combined losslessly within supported limit: '+p.keep);
    return {source_id,quote};
   });
   const saliences=['routine','lasting','core'];
   const origin=['selection','manual'].includes(keep.meta.origin)?keep.meta.origin:members.find(m=>['selection','manual'].includes(m.meta.origin))?.meta.origin||keep.meta.origin;
   const metaPatch={activity,protected:Math.max(...members.map(m=>m.meta.protected)),origin,salience:saliences[Math.max(...members.map(m=>saliences.indexOf(m.meta.salience)))],priority:Math.max(...members.map(m=>m.meta.priority))};
   prepared.push({p,members,keep,evidence,metaPatch});
  }
  const at=new Date().toISOString();
  for(const {p,members,keep,evidence,metaPatch} of prepared){
   const group={keep:keep.card.id,n:p.keep,members:members.map(m=>m.card.id),decision:p.decision||null,note:p.note||null,before:members,rewired:[],after:null};
   for(const m of members){
    db.prepare('INSERT OR IGNORE INTO story_versions VALUES (?,?,?)').run(m.card.id,m.card.revision,JSON.stringify(m.card));
    db.prepare('INSERT OR IGNORE INTO story_lifecycle_versions VALUES (?,?,?,?,?)').run(m.card.id,m.meta.revision,JSON.stringify(m.meta),'人工复核重复记忆合并前快照',at);
   }
   // Housekeeping must not make an old scene look like the latest story event.
   // Revisions invalidate the memory cache; the audit records this edit's date.
   db.prepare('UPDATE story_cards SET title=?,body=?,locked=?,revision=revision+1 WHERE id=?').run(p.title,p.body,Math.max(...members.map(m=>m.card.locked)),keep.card.id);
   const keys=Object.keys(metaPatch);
   db.prepare(`UPDATE story_card_lifecycle SET ${keys.map(k=>k+'=?').join(',')},revision=revision+1 WHERE card_id=?`).run(...keys.map(k=>metaPatch[k]),keep.card.id);
   for(const e of evidence)db.prepare('INSERT INTO story_evidence VALUES (?,?,?) ON CONFLICT(card_id,source_id) DO UPDATE SET quote=excluded.quote').run(keep.card.id,e.source_id,e.quote);
   for(const m of members.filter(m=>m!==keep)){
    db.prepare("UPDATE story_cards SET status='archived',reason=?,revision=revision+1,updated_at=? WHERE id=?").run('重复整理：独有细节及原文来源已合并至 '+keep.card.id,at,m.card.id);
    db.prepare('INSERT OR IGNORE INTO story_suppressed VALUES (?,?)').run(m.card.conversation,m.card.body);
    for(const [table,column,where] of references){
     const found=db.prepare(`SELECT rowid,* FROM ${table} WHERE ${column}=?${where?' AND '+where:''}`).all(m.card.id);
     for(const row of found)group.rewired.push({table,column,row});
     audit.referencesChanged+=Number(db.prepare(`UPDATE ${table} SET ${column}=? WHERE ${column}=?${where?' AND '+where:''}`).run(keep.card.id,m.card.id).changes);
    }
   }
   group.after={card:db.prepare('SELECT * FROM story_cards WHERE id=?').get(keep.card.id),meta:db.prepare('SELECT * FROM story_card_lifecycle WHERE card_id=?').get(keep.card.id),evidence};
   for(const key of ['kind','fact_key','status','created_at','updated_at'])check(group.after.card[key]===keep.card[key],'Card identity or recency changed: '+key);
   check(group.after.meta.updated_at===keep.meta.updated_at,'Lifecycle recency changed');
   for(const m of members)for(const e of m.evidence)check(evidence.some(x=>x.source_id===e.source_id&&x.quote.includes(e.quote)),'Lost source quote');
   for(const key of ['anchor_source','anchor_position','time_json','plan_status','effective_text','plan_evidence','agreement_status'])check(group.after.meta[key]===keep.meta[key],'Timeline or plan state changed: '+key);
   audit.groups.push(group);
  }
  for(const table of unchangedTables)check(digest(rows(db,table))===audit.unchangedTables[table],'Unexpected write to '+table);
  check(db.prepare('PRAGMA quick_check').get().quick_check==='ok','SQLite integrity check failed');
  const fk=db.prepare('PRAGMA foreign_key_check').all();check(!fk.length,'Foreign key error');
  if(present(db,'story_cards_search'))db.exec("INSERT INTO story_cards_search(story_cards_search,rank) VALUES('integrity-check',1)");
  audit.beforeCounts=beforeCounts;
  audit.afterCounts=db.prepare('SELECT conversation,status,count(*) count FROM story_cards GROUP BY conversation,status ORDER BY conversation,status').all();
  audit.absorbed=prepared.reduce((n,g)=>n+g.members.length-1,0);
  const liveCount=counts=>counts.filter(r=>['active','review'].includes(r.status)).reduce((n,r)=>n+r.count,0);
  check(liveCount(audit.beforeCounts)-liveCount(audit.afterCounts)===audit.absorbed,'Unexpected active/review count change');
  audit.quickCheck='ok';audit.foreignKeys='ok';audit.fts='ok';
  db.exec(commit?'COMMIT':'ROLLBACK');
  return audit;
 }catch(error){db.exec('ROLLBACK');throw error;}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const [dbPath,auditDir,mode]=process.argv.slice(2);
 check(dbPath&&auditDir&&['preview','apply'].includes(mode),'Usage: node scripts/reviewed-memory-merge.mjs DATABASE AUDIT_DIRECTORY preview|apply');
 const snapshot=JSON.parse(fs.readFileSync(path.join(auditDir,'snapshot.json'),'utf8'));
 const plan=JSON.parse(fs.readFileSync(path.join(auditDir,'plan.json'),'utf8'));
 const db=new DatabaseSync(dbPath);
 try{
  if(mode==='apply')await backup(db,path.join(auditDir,'before-apply-'+Date.now()+'.sqlite'));
  const audit=applyReviewedMerges(db,snapshot,plan,{commit:mode==='apply'});
  fs.writeFileSync(path.join(auditDir,mode+'-'+Date.now()+'.json'),JSON.stringify(audit,null,2));
  console.log(JSON.stringify({groups:audit.groups.length,absorbed:audit.absorbed,committed:audit.committed,referencesChanged:audit.referencesChanged,quickCheck:audit.quickCheck,fts:audit.fts}));
 }finally{db.close();}
}
