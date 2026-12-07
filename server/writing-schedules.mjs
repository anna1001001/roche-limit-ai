import {ChatError} from './anthropic.mjs';
import {validateWritingSchedule} from './task-policy.mjs';

// Keep the original preferences and delivery rows intact for rollback. Only
// this additive metadata records the one-time migration to story schedules.
export function installWritingSchedules(db,store){
 db.exec(`CREATE TABLE IF NOT EXISTS writing_schedules (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  hours TEXT NOT NULL DEFAULT '[0,6,12,18]',starts_at TEXT NOT NULL DEFAULT ''
 ); CREATE TABLE IF NOT EXISTS writing_schedule_migration (id INTEGER PRIMARY KEY CHECK(id=1),legacy_conversation TEXT);`);
 if(!db.prepare('SELECT id FROM writing_schedule_migration WHERE id=1').get()){
  db.exec('BEGIN IMMEDIATE');
  try{
   // Recheck under the lock so opening two stores cannot repeat the migration.
   if(!db.prepare('SELECT id FROM writing_schedule_migration WHERE id=1').get()){
    const settings=store.preferences();
    const saved=db.prepare('SELECT conversation_id FROM evening_writing WHERE conversation_id IS NOT NULL ORDER BY last_at DESC,day DESC LIMIT 1').get()?.conversation_id;
    const target=settings.writingConversation||saved||store.writingTarget(),conversation=target&&store.hasConversation(target)?target:null;
    if(conversation)db.prepare('INSERT OR IGNORE INTO writing_schedules(conversation_id,enabled,starts_at) VALUES(?,?,?)').run(conversation,Number(settings.eveningWritingEnabled!==false),settings.writingStartsAt||'');
    db.prepare('INSERT INTO writing_schedule_migration(id,legacy_conversation) VALUES(1,?)').run(conversation);
   }
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 return {
  writingSchedule(conversation){
   if(!store.hasConversation(conversation))return null;
   const row=db.prepare('SELECT * FROM writing_schedules WHERE conversation_id=?').get(conversation);
   return {conversation,enabled:row?.enabled===1,hours:row?JSON.parse(row.hours):[0,6,12,18],startsAt:row?.starts_at||''};
  },
  writingSchedules(){return db.prepare('SELECT id FROM conversations WHERE deleted=0 ORDER BY created_at,id').all().map(c=>this.writingSchedule(c.id));},
  updateWritingSchedule(conversation,input){
   const current=this.writingSchedule(conversation);if(!current)throw new ChatError('请选择有效故事。');
   const schedule={...current,...validateWritingSchedule(input)};
   db.prepare('INSERT INTO writing_schedules(conversation_id,enabled,hours,starts_at) VALUES(?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET enabled=excluded.enabled,hours=excluded.hours').run(conversation,Number(schedule.enabled),JSON.stringify(schedule.hours),schedule.startsAt);
   return this.writingSchedule(conversation);
  },
  writingSlotKey(slot,conversation){
   const legacy=store.eveningWriting(slot);
   return legacy?.conversation_id===conversation?slot:slot+'@'+encodeURIComponent(conversation);
  }
 };
}
