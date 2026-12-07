import {ChatError} from './anthropic.mjs';

export const writingKinds=Object.freeze(['diary','note']);

// Delivery receipts, not literary material. Keep receipts when a work is later
// deleted so a retry cannot recreate it. Purging its story removes the receipt.
export function installWritingSlots(db){
 db.exec(`CREATE TABLE IF NOT EXISTS writing_slot_items (
  slot TEXT NOT NULL REFERENCES evening_writing(day) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('diary','note')),
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY(slot,kind)
 )`);
 return {
  pending(slot){const saved=new Set(db.prepare('SELECT kind FROM writing_slot_items WHERE slot=?').all(slot).map(r=>r.kind));return writingKinds.filter(k=>!saved.has(k));},
  save(slot,conversation,kind,write){
   if(!writingKinds.includes(kind))throw new ChatError('写作时段或故事已失效。');
   db.exec('SAVEPOINT scheduled_writing');
   try{
    const task=db.prepare("SELECT w.* FROM evening_writing w JOIN conversations c ON c.id=w.conversation_id AND c.deleted=0 WHERE w.day=?").get(slot);
    if(task?.outcome!=='started'||task.conversation_id!==conversation)throw new ChatError('写作时段或故事已失效。');
    if(!this.pending(slot).includes(kind))throw new ChatError('本时段该项已经保存，不再重复写入。');
    const result=write();
    const entry=db.prepare('SELECT kind,data FROM entries WHERE id=?').get(result?.id||'');
    if(!result?.saved||entry?.kind!==kind||JSON.parse(entry.data).sourceConversation!==conversation)throw new ChatError('写作保存未确认。');
    db.prepare('INSERT INTO writing_slot_items(slot,kind,conversation_id,entry_id,saved_at) VALUES(?,?,?,?,?)').run(slot,kind,conversation,result.id,new Date().toISOString());
    db.exec('RELEASE scheduled_writing');return result;
   }catch(error){db.exec('ROLLBACK TO scheduled_writing; RELEASE scheduled_writing');throw error;}
  }
 };
}
