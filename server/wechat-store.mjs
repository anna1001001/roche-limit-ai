import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {ChatError} from './anthropic.mjs';

// Separate database: never registered with story memory or its curator.
export function openWechat(path=':memory:'){
 if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});
 const db=new DatabaseSync(path),files=new Map(),root=path===':memory:'?null:join(dirname(path),'attachments');
 if(root)mkdirSync(root,{recursive:true});
 db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
 const definitions={
  messages:"seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,role TEXT NOT NULL,text TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL DEFAULT 'text',asset TEXT,quote TEXT,status TEXT NOT NULL DEFAULT 'queued',created_at TEXT NOT NULL",
  assets:"id TEXT PRIMARY KEY,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,kind TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '{}'",
  stickers:"id TEXT PRIMARY KEY,asset TEXT NOT NULL,label TEXT NOT NULL",
  memories:"id TEXT PRIMARY KEY,text TEXT NOT NULL,source TEXT NOT NULL REFERENCES messages(id),evidence TEXT NOT NULL"
 };
 // Keep the legacy schema AND rows intact: the previous release uses positional
 // INSERTs and unfiltered SELECTs. New stories live in side tables in this same DB.
 // Atomic DDL is safe to reopen after interruption; no legacy IDs/files are copied.
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec('CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  for(const [table,definition]of Object.entries(definitions)){
   db.exec('CREATE TABLE IF NOT EXISTS '+table+' ('+definition+')');
   db.exec('CREATE TABLE IF NOT EXISTS '+table+'_by_story ('+definition.replace('REFERENCES messages(id)','REFERENCES messages_by_story(id)')+',source_conversation TEXT NOT NULL)');
   db.exec('CREATE INDEX IF NOT EXISTS '+table+'_by_story_source ON '+table+'_by_story(source_conversation)');
  }db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
 // Preserve the pre-existing recovery semantics, separately from scope migration.
 for(const table of ['messages','messages_by_story'])db.exec("UPDATE "+table+" SET status='interrupted' WHERE status='pending'; UPDATE "+table+" SET status='unanswered' WHERE status='processing';");
 const config=key=>{const row=db.prepare('SELECT value FROM config WHERE key=?').get(key);return row?JSON.parse(row.value):null;};
 const writeConfig=(key,value)=>db.prepare('INSERT INTO config VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,JSON.stringify(value));
 function set(key,value){
  if(key==='source'){
   const old=config('source');if(old&&old!==value)throw new ChatError('微信原始来源不能更换。');
   if(typeof value!=='string'||!value)throw new ChatError('请选择有效的来源对话。');
  }return writeConfig(key,value);
 }
 function scoped(conversation){
  const c=conversation===undefined?config('source'):conversation;
  if(c!==null&&(typeof c!=='string'||!c))throw new ChatError('请选择有效的来源对话。');
  const legacy=c===config('source'),table=name=>name+(legacy?'':'_by_story');
  const filter=legacy?'':'source_conversation=? AND ',params=(...args)=>legacy?args:[c,...args];
  const scopedRow=row=>row?{...row,source_conversation:c}:null;
  const configKey=key=>legacy?key:'scope:'+c+':'+key;
  const get=id=>scopedRow(db.prepare('SELECT * FROM '+table('messages')+' WHERE '+filter+'id=?').get(...params(id)));
  const asset=id=>{const a=db.prepare('SELECT * FROM '+table('assets')+' WHERE '+filter+'id=?').get(...params(id));return a?{...a,source_conversation:c,detail:JSON.parse(a.detail),url:'/api/wechat/asset/'+a.id+(c?'?conversation='+encodeURIComponent(c):'')}:null;};
  const publicAsset=id=>{const a=asset(id);return a?{...a,detail:{duration:a.detail.duration}}:null;};
  const view=row=>row&&row.source_conversation===c?{...row,asset:row.asset?publicAsset(row.asset):null,quote:row.quote?(()=>{const q=get(row.quote);return q?{id:q.id,role:q.role,text:q.text,kind:q.kind,asset:q.asset?publicAsset(q.asset):null}:null;})():null}:null;
  const requireMessage=id=>{const m=get(id);if(!m)throw new ChatError('消息不属于当前微信。');return m;};
  const requireMemory=id=>{const m=db.prepare('SELECT * FROM '+table('memories')+' WHERE '+filter+'id=?').get(...params(id));if(!m)throw new ChatError('记忆不属于当前微信。');return m;};
  const insert=(name,columns,values)=>{
   if(!legacy){columns=[...columns,'source_conversation'];values=[...values,c];}
   return db.prepare('INSERT INTO '+table(name)+'('+columns.join(',')+') VALUES ('+columns.map(()=>'?').join(',')+')').run(...values);
  };
  const add=(role,{id=randomUUID(),text='',kind='text',asset:aid=null,quote=null,status=role==='user'?'queued':'complete'}={})=>{
   const old=db.prepare('SELECT * FROM messages WHERE id=?').get(id),existing=old?{...old,source_conversation:config('source')}:db.prepare('SELECT * FROM messages_by_story WHERE id=?').get(id);
   if(existing){if(existing.source_conversation!==c)throw new ChatError('消息不属于当前微信。');return existing;}
   if(quote&&!get(quote))throw new ChatError('引用的消息不属于当前微信。');if(aid&&!asset(aid))throw new ChatError('附件不属于当前微信。');
   insert('messages',['id','role','text','kind','asset','quote','status','created_at'],[id,role,text,kind,aid,quote,status,new Date().toISOString()]);return get(id);
  };
  return {get,view,add,asset,
   config:key=>config(configKey(key)),set:(key,value)=>{if(key==='source')throw new ChatError('微信原始来源不能更换。');return writeConfig(configKey(key),value);},
   saveAsset({name,mime,kind,bytes,detail={}}){const id=randomUUID();if(root)writeFileSync(join(root,id),bytes);else files.set(id,bytes);insert('assets',['id','name','mime','size','kind','detail'],[id,name,mime,bytes.length,kind,JSON.stringify(detail)]);return asset(id);},
   bytes(id){if(!asset(id))throw new ChatError('文件不存在。');return root?readFileSync(join(root,id)):files.get(id);},
   update(id,text,status){requireMessage(id);db.prepare('UPDATE '+table('messages')+' SET text=?,status=? WHERE id=?').run(text,status,id);},
   page(before=Number.MAX_SAFE_INTEGER){const rows=db.prepare('SELECT * FROM '+table('messages')+' WHERE '+filter+'seq<? ORDER BY seq DESC LIMIT 81').all(...params(before));return {messages:rows.slice(0,80).reverse().map(scopedRow).map(view),hasMore:rows.length>80};},
   recent(){return db.prepare('SELECT * FROM '+table('messages')+" WHERE "+filter+"status IN ('complete','queued') ORDER BY seq DESC LIMIT 70").all(...params()).reverse().map(scopedRow);},
   queued(){return db.prepare('SELECT * FROM '+table('messages')+" WHERE "+filter+"role='user' AND status='queued' ORDER BY seq").all(...params()).map(scopedRow);},
   unanswered(){return db.prepare('SELECT id FROM '+table('messages')+" WHERE "+filter+"status='unanswered' ORDER BY seq").all(...params());},
   mark(ids,status){for(const id of ids)requireMessage(id);for(const id of ids)db.prepare('UPDATE '+table('messages')+' SET status=? WHERE id=?').run(status,id);},
   search(query){return db.prepare('SELECT id,role,text,kind FROM '+table('messages')+" WHERE "+filter+"text LIKE ? ESCAPE '\\' AND status IN ('complete','queued') ORDER BY seq DESC LIMIT 30").all(...params('%'+query.replace(/[\\%_]/g,'\\$&')+'%'));},
   memories(){return db.prepare('SELECT * FROM '+table('memories')+' WHERE '+filter+'1 ORDER BY rowid DESC LIMIT 200').all(...params()).map(scopedRow);},
   remember({text,source,evidence}){const row=get(source);if(typeof text!=='string'||!text.trim()||text.length>800||typeof evidence!=='string'||!evidence.trim()||!row?.text.includes(evidence))throw new ChatError('微信记忆需要有效的消息原文依据。');const old=db.prepare('SELECT id FROM '+table('memories')+' WHERE '+filter+'text=? AND source=?').get(...params(text.trim(),source));if(old)return old;const id=randomUUID();insert('memories',['id','text','source','evidence'],[id,text.trim(),source,evidence]);return {id,saved:true};},
   forget(id){requireMemory(id);db.prepare('DELETE FROM '+table('memories')+' WHERE id=?').run(id);},
   editMemory(id,text){requireMemory(id);if(typeof text!=='string'||!text.trim()||text.length>800)throw new ChatError('记忆需要 1–800 字。');db.prepare('UPDATE '+table('memories')+' SET text=? WHERE id=?').run(text.trim(),id);},
   stickers(){return db.prepare('SELECT * FROM '+table('stickers')+' WHERE '+filter+'1 ORDER BY rowid').all(...params()).map(s=>({...s,source_conversation:c,asset:publicAsset(s.asset)}));},
   addSticker(aid,label){if(asset(aid)?.kind!=='image'||typeof label!=='string'||!label.trim()||label.length>100)throw new ChatError('请选择图片并填写 1–100 字的表情含义。');const id=randomUUID();insert('stickers',['id','asset','label'],[id,aid,label.trim()]);return {id};}
  };
 }
 const result={db,config,set,scope:scoped,close(){db.close();}};
 // Missing scope always means the immutable original source.
 for(const key of Object.keys(scoped()))if(!['config','set'].includes(key))result[key]=(...args)=>scoped()[key](...args);
 return result;
}
