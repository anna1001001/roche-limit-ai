// Keep per-message counts, so paging a million-character story never scans its text again.
// SQLite length counts Unicode code points. Count visible message text and punctuation,
// excluding whitespace, transport separators, deleted messages and background triggers.
export function installCharacterCounts(db){
 const count=column=>{let text=`replace(coalesce(${column},''),'<|message_break|>','')`;for(const code of [9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279])text=`replace(${text},char(${code}),'')`;return `length(${text})`;};
 const values=prefix=>`${prefix}id,${prefix}conversation_id,CASE WHEN ${prefix}user_deleted=1 OR ${prefix}proactive=1 THEN 0 ELSE ${count(prefix+'user_text')} END,CASE WHEN ${prefix}assistant_deleted=1 THEN 0 ELSE ${count(prefix+'assistant_text')} END`;
 db.exec(`CREATE TABLE IF NOT EXISTS turn_text_counts(turn_id TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,conversation TEXT NOT NULL,user_count INTEGER NOT NULL,assistant_count INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS turn_text_counts_scope ON turn_text_counts(conversation);
 CREATE TRIGGER IF NOT EXISTS turn_text_counts_insert AFTER INSERT ON turns BEGIN INSERT OR REPLACE INTO turn_text_counts SELECT ${values('new.')}; END;
 CREATE TRIGGER IF NOT EXISTS turn_text_counts_update AFTER UPDATE OF user_text,assistant_text,user_deleted,assistant_deleted,proactive,conversation_id ON turns BEGIN INSERT OR REPLACE INTO turn_text_counts SELECT ${values('new.')}; END;
 CREATE TRIGGER IF NOT EXISTS turn_text_counts_delete AFTER DELETE ON turns BEGIN DELETE FROM turn_text_counts WHERE turn_id=old.id; END;
 INSERT OR IGNORE INTO turn_text_counts SELECT ${values('t.')} FROM turns t WHERE NOT EXISTS(SELECT 1 FROM turn_text_counts n WHERE n.turn_id=t.id);`);
 return conversation=>db.prepare('SELECT coalesce(sum(user_count+assistant_count),0) total FROM turn_text_counts WHERE conversation=?').get(conversation).total;
}
