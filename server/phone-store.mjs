import {randomUUID} from 'node:crypto';
export function installCalls(db){
 db.exec(`CREATE TABLE IF NOT EXISTS phone_calls(id TEXT PRIMARY KEY,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,started TEXT NOT NULL,ended TEXT,status TEXT NOT NULL,heartbeat INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS phone_lines(id TEXT PRIMARY KEY,call_id TEXT NOT NULL REFERENCES phone_calls(id) ON DELETE CASCADE,seq INTEGER NOT NULL,role TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,playback TEXT NOT NULL DEFAULT 'not_played',created TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS phone_lines_call ON phone_lines(call_id,seq);
 CREATE TABLE IF NOT EXISTS phone_audio(id TEXT PRIMARY KEY REFERENCES phone_lines(id) ON DELETE CASCADE,audio BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS phone_saved_memory(line_id TEXT PRIMARY KEY REFERENCES phone_lines(id) ON DELETE CASCADE,card_id TEXT NOT NULL);`);
 if(!db.prepare('PRAGMA table_info(phone_calls)').all().some(c=>c.name==='trashed'))db.exec('ALTER TABLE phone_calls ADD COLUMN trashed INTEGER NOT NULL DEFAULT 0');
 db.prepare("UPDATE phone_calls SET status='interrupted',ended=? WHERE status='active'").run(new Date().toISOString());
 db.prepare("UPDATE phone_lines SET status='interrupted' WHERE status='pending'").run();
 return {
  get:id=>db.prepare('SELECT * FROM phone_calls WHERE id=?').get(id),
  list:(c,trash=false)=>db.prepare('SELECT * FROM phone_calls WHERE conversation=? AND trashed=? ORDER BY started DESC LIMIT 100').all(c,trash?1:0),
  start(c){const id=randomUUID();db.prepare("INSERT INTO phone_calls(id,conversation,started,ended,status,heartbeat) VALUES (?,?,?,NULL,'active',?)").run(id,c,new Date().toISOString(),Date.now());return this.get(id);},
  trash(id,trashed){db.prepare('UPDATE phone_calls SET trashed=? WHERE id=?').run(trashed?1:0,id);},
  favorite(id){const line=this.line(id),call=line&&this.get(line.call_id);if(!call||call.trashed||!this.hasAudio(id))throw Error('这段录音不可收藏');const existing=db.prepare('SELECT id FROM phone_favorites WHERE line_id=?').get(id);if(existing)return existing;const key=randomUUID();db.prepare('INSERT INTO phone_favorites(id,line_id,conversation,transcript,audio,created_at) VALUES(?,?,?,?,?,?)').run(key,id,call.conversation,line.text,this.audio(id),new Date().toISOString());return {id:key};},
  isFavorite:id=>Boolean(db.prepare('SELECT 1 FROM phone_favorites WHERE line_id=?').get(id)),
  beat:id=>db.prepare("UPDATE phone_calls SET heartbeat=? WHERE id=? AND status='active'").run(Date.now(),id),
  end(id,status='ended'){db.prepare("UPDATE phone_calls SET status=?,ended=? WHERE id=? AND status='active'").run(status,new Date().toISOString(),id);},
  stale:()=>db.prepare("SELECT id FROM phone_calls WHERE status='active' AND heartbeat<?").all(Date.now()-60000),
  lines:id=>db.prepare('SELECT * FROM phone_lines WHERE call_id=? ORDER BY seq').all(id),
  line:id=>db.prepare('SELECT * FROM phone_lines WHERE id=?').get(id),
  add(call,role,text,status='complete',id=randomUUID()){db.prepare("INSERT INTO phone_lines(id,call_id,seq,role,text,status,created) VALUES (?,?,(SELECT coalesce(max(seq),0)+1 FROM phone_lines WHERE call_id=?),?,?,?,?)").run(id,call,call,role,text,status,new Date().toISOString());return this.line(id);},
  update:(id,text,status)=>db.prepare('UPDATE phone_lines SET text=?,status=? WHERE id=?').run(text,status,id),
  playback:(id,value)=>db.prepare('UPDATE phone_lines SET playback=? WHERE id=?').run(value,id),
  audio(id,bytes){if(bytes)db.prepare('INSERT OR REPLACE INTO phone_audio VALUES (?,?)').run(id,bytes);return db.prepare('SELECT audio FROM phone_audio WHERE id=?').get(id)?.audio;},
  hasAudio:id=>Boolean(db.prepare('SELECT 1 FROM phone_audio WHERE id=?').get(id)),
  saved:id=>db.prepare('SELECT card_id FROM phone_saved_memory WHERE line_id=?').get(id)?.card_id,
  saveMemory(work){db.exec('SAVEPOINT phone_memory');try{const result=work();db.exec('RELEASE phone_memory');return result;}catch(error){db.exec('ROLLBACK TO phone_memory; RELEASE phone_memory');throw error;}},
  markSaved:(id,card)=>db.prepare('INSERT INTO phone_saved_memory VALUES (?,?)').run(id,card),
  summary(c){const call=db.prepare("SELECT status,started,ended FROM phone_calls WHERE conversation=? AND status!='active' AND trashed=0 ORDER BY started DESC LIMIT 1").get(c);return call&&Date.now()-Date.parse(call.ended)<86400000?call:null;},
 };
}
