import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createStoryMemory} from '../server/story-memory.mjs';
import {applyReviewedMerges} from '../scripts/reviewed-memory-merge.mjs';

function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY,deleted INTEGER DEFAULT 0,persona_json TEXT DEFAULT '{}');
 INSERT INTO conversations(id) VALUES('story');
 CREATE TABLE turns(id TEXT PRIMARY KEY,conversation_id TEXT,seq INTEGER,user_text TEXT,assistant_text TEXT,status TEXT,user_deleted INTEGER,assistant_deleted INTEGER,created_at TEXT);
 CREATE TABLE phone_saved_memory(line_id TEXT PRIMARY KEY,card_id TEXT NOT NULL);`);
 const memory=createStoryMemory(db);memory.reconcile('story');
 db.prepare('INSERT INTO story_sources VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('source','story',null,'import','甲方的独有细节。另一段乙方的细节。','fixture',1,1,'2026-10-07T00:00:00Z',null,1);
 const a=memory.put('story',{kind:'plan',title:'原计划',body:'甲方的独有细节。',key:'first',evidence:[{source:'source',quote:'甲方的独有细节。'}]});
 const b=memory.put('story',{kind:'event',title:'同一事件',body:'另一段乙方的细节。',key:'second',evidence:[{source:'source',quote:'乙方的细节。'}]});
 db.prepare("UPDATE story_card_lifecycle SET plan_status='completed',effective_text='用户确认已完成',activity='pinned',protected=1 WHERE card_id=?").run(a.id);
 db.prepare('INSERT INTO phone_saved_memory VALUES(?,?)').run('line',b.id);
 db.exec("UPDATE story_cards SET updated_at='2026-09-01T00:00:00Z'; UPDATE story_card_lifecycle SET updated_at='2026-09-02T00:00:00Z'");
 const cards=db.prepare('SELECT c.*,l.activity,l.protected,l.origin,l.salience,l.plan_status,l.priority,l.effective_text,l.plan_evidence,l.anchor_source,l.anchor_position,l.time_json,l.agreement_status,l.revision lifecycle_revision FROM story_cards c JOIN story_card_lifecycle l ON l.card_id=c.id ORDER BY c.rowid').all().map((c,i)=>({...c,n:i+1,evidence:db.prepare('SELECT e.*,s.valid,s.turn_id,s.role,s.position,s.fingerprint FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE card_id=?').all(c.id)}));
 const plan={merges:[{members:[1,2],keep:1,title:'合并记忆',body:'甲方的独有细节。另一段乙方的细节。'}]};
 return {db,cards,plan,a,b};
}
test('reviewed merge preserves both source quotes, archives originals, keeps completion and anchor, rewires references',()=>{
 const f=fixture();try{
  const result=applyReviewedMerges(f.db,{cards:f.cards},f.plan,{commit:true});
  assert.equal(result.absorbed,1);assert.equal(result.referencesChanged,1);
  assert.equal(f.db.prepare('SELECT status FROM story_cards WHERE id=?').get(f.b.id).status,'archived');
  assert.equal(f.db.prepare('SELECT body FROM story_cards WHERE id=?').get(f.b.id).body,f.b.body);
  const meta=f.db.prepare('SELECT * FROM story_card_lifecycle WHERE card_id=?').get(f.a.id);
  assert.equal(meta.plan_status,'completed');assert.equal(meta.effective_text,'用户确认已完成');assert.equal(meta.activity,'pinned');assert.equal(meta.anchor_position,f.cards[0].anchor_position);
  assert.equal(meta.updated_at,'2026-09-02T00:00:00Z');
  const merged=f.db.prepare('SELECT * FROM story_cards WHERE id=?').get(f.a.id);
  assert.equal(merged.updated_at,'2026-09-01T00:00:00Z');assert.equal(merged.revision,f.cards[0].revision+1);
  assert.equal(f.db.prepare('SELECT quote FROM story_evidence WHERE card_id=?').get(f.a.id).quote,'甲方的独有细节。另一段乙方的细节。');
  assert.equal(f.db.prepare('SELECT card_id FROM phone_saved_memory').get().card_id,f.a.id);
  assert.equal(f.db.prepare('SELECT count(*) n FROM story_versions').get().n,2);
  assert.equal(f.db.prepare('SELECT count(*) n FROM story_lifecycle_versions').get().n,2);
 }finally{f.db.close();}
});
test('preview rolls back all card, evidence, lifecycle and reference changes',()=>{
 const f=fixture();try{
  applyReviewedMerges(f.db,{cards:f.cards},f.plan);
  assert.equal(f.db.prepare('SELECT body FROM story_cards WHERE id=?').get(f.a.id).body,f.a.body);
  assert.equal(f.db.prepare('SELECT status FROM story_cards WHERE id=?').get(f.b.id).status,'active');
  assert.equal(f.db.prepare('SELECT card_id FROM phone_saved_memory').get().card_id,f.b.id);
  assert.equal(f.db.prepare('SELECT count(*) n FROM story_versions').get().n,0);
 }finally{f.db.close();}
});
test('editing a reviewed card or its lifecycle makes the whole transaction fail safely',()=>{
 for(const table of ['story_cards','story_card_lifecycle']){const f=fixture();try{
  f.db.exec(`UPDATE ${table} SET revision=revision+1`);
  assert.throws(()=>applyReviewedMerges(f.db,{cards:f.cards},f.plan,{commit:true}),/changed since review/);
  assert.equal(f.db.prepare("SELECT count(*) n FROM story_cards WHERE status='archived'").get().n,0);
 }finally{f.db.close();}}
});
test('source invalidation and silent evidence loss are rejected',()=>{
 const f=fixture();try{
  f.db.exec('UPDATE story_sources SET valid=0');
  assert.throws(()=>applyReviewedMerges(f.db,{cards:f.cards},f.plan,{commit:true}),/Evidence changed/);
  assert.equal(f.db.prepare('SELECT card_id FROM phone_saved_memory').get().card_id,f.b.id);
 }finally{f.db.close();}
});
test('mixed cold and pinned settings require a reviewed explicit choice',()=>{
 const f=fixture();try{
  f.db.prepare("UPDATE story_card_lifecycle SET activity='cold' WHERE card_id=?").run(f.b.id);f.cards[1].activity='cold';
  assert.throws(()=>applyReviewedMerges(f.db,{cards:f.cards},f.plan,{commit:true}),/Mixed cold/);
  f.plan.merges[0].activity='pinned';f.plan.merges[0].decision='用户选择重点保留';
  assert.equal(applyReviewedMerges(f.db,{cards:f.cards},f.plan,{commit:true}).absorbed,1);
 }finally{f.db.close();}
});
