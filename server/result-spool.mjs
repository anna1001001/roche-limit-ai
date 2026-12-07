import {mkdirSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync,readFileSync,readdirSync,unlinkSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isSQLiteBusy,retrySQLite,transaction} from './sqlite-write.mjs';

// Private completed results, beside the private DB. Never served as static files.
// The SQL receipt and effect commit together; an undeleted file is safe to replay.
export function createResultSpool(db,path,handlers){
 const directory=path===':memory:'?null:resolve(path+'.results'),volatile=new Map(),inFlight=new Set();
 db.exec('CREATE TABLE IF NOT EXISTS result_receipts(id TEXT PRIMARY KEY,kind TEXT NOT NULL,state TEXT NOT NULL,created_at TEXT NOT NULL)');
 if(directory)mkdirSync(directory,{recursive:true,mode:0o700});
 function stage(kind,payload){
  const entry={id:randomUUID(),kind,payload,createdAt:new Date().toISOString()};
  if(!directory){volatile.set(entry.id,entry);return entry;}
  const temporary=join(directory,entry.id+'.tmp'),final=join(directory,entry.id+'.json');
  const fd=openSync(temporary,'wx',0o600);
  try{writeFileSync(fd,JSON.stringify(entry));fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(temporary,final);return entry;
 }
 function apply(entry){
  const result=transaction(db,()=>{
   const receipt=db.prepare('SELECT state FROM result_receipts WHERE id=?').get(entry.id);if(receipt)return {alreadySaved:true,stale:receipt.state==='stale'};
   if(!handlers[entry.kind])throw Error('Unknown recoverable result kind');
   const value=handlers[entry.kind](entry.payload);
   db.prepare('INSERT INTO result_receipts VALUES (?,?,?,?)').run(entry.id,entry.kind,value?.stale?'stale':'saved',entry.createdAt);
   return value;
  });
  try{if(directory){if(result?.stale)renameSync(join(directory,entry.id+'.json'),join(directory,entry.id+'.stale'));else unlinkSync(join(directory,entry.id+'.json'));}else volatile.delete(entry.id);}catch{/* SQL receipt protects replay after cleanup failure. */}
  return result;
 }
 const pending=()=>directory?readdirSync(directory).filter(name=>/^[\da-f-]{36}\.json$/.test(name)).sort():[...volatile.keys()];
 function quarantine(entry){if(directory)renameSync(join(directory,entry.id+'.json'),join(directory,entry.id+'.rejected'));else volatile.delete(entry.id);}
 const storageFailure=error=>isSQLiteBusy(error)||error?.code==='ERR_SQLITE_ERROR'||['ENOSPC','EIO','EPERM','EACCES'].includes(error?.code);
 return {
  stage,apply,
  discardConversation(conversation){
   if(directory){for(const name of readdirSync(directory).filter(n=>/^[\da-f-]{36}\.(?:json|stale|rejected)$/.test(n))){try{const entry=JSON.parse(readFileSync(join(directory,name),'utf8'));if(entry.payload?.conversation===conversation)unlinkSync(join(directory,name));}catch{}}}
   else for(const [id,entry] of volatile)if(entry.payload?.conversation===conversation)volatile.delete(id);
  },
  async commit(kind,payload){const entry=stage(kind,payload);inFlight.add(entry.id);try{return await retrySQLite(()=>apply(entry));}catch(error){if(!storageFailure(error)){quarantine(entry);throw error;}error.resultPending=true;error.resultId=entry.id;throw error;}finally{inFlight.delete(entry.id);}},
  // Usage callbacks are synchronous. A lock may defer their writes, not generation.
  submit(kind,payload){const entry=stage(kind,payload);try{return apply(entry);}catch(error){if(!isSQLiteBusy(error))throw error;return {pending:true};}},
  recover(limit=12){let saved=0,stale=0,blocked=0;for(const name of pending().filter(name=>!inFlight.has(directory?name.slice(0,-5):name)).slice(0,limit)){
   let entry;
   try{entry=directory?JSON.parse(readFileSync(join(directory,name),'utf8')):volatile.get(name);if(entry?.id!==(directory?name.slice(0,-5):name))throw Error('Invalid result identity');const value=apply(entry);saved++;if(value?.stale)stale++;}
   catch(error){blocked++;if(isSQLiteBusy(error))break;if(!storageFailure(error)){if(directory)renameSync(join(directory,name),join(directory,name+'.rejected'));else volatile.delete(name);}}
  }return {saved,stale,blocked,pending:pending().length};},
  status(){return {pending:pending().length,durable:Boolean(directory)};}
 };
}
