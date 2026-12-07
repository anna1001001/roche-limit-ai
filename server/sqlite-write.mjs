// DatabaseSync waits briefly; longer contention yields the JS event loop.
export const SQLITE_BUSY_MS=60;
export function configureSQLite(db){db.exec(`PRAGMA busy_timeout=${SQLITE_BUSY_MS}; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;`);}
export function isSQLiteBusy(error){return [5,6].includes(Number(error?.errcode)&255)||/\bSQLITE_(BUSY|LOCKED)\b|database (?:is )?(?:locked|busy)/i.test(error?.message||'');}
export async function retrySQLite(operation,{attempts=5,delay=80,signal}={}){
 for(let attempt=0;;attempt++){
  signal?.throwIfAborted();
  try{return operation();}catch(error){if(!isSQLiteBusy(error)||attempt>=attempts-1)throw error;}
  await new Promise(resolve=>setTimeout(resolve,delay*(attempt+1)));
 }
}
// Only synchronous, rollback-safe database work belongs inside this boundary.
export function transaction(db,operation){
 db.exec('BEGIN IMMEDIATE');
 try{const result=operation();if(result?.then)throw new TypeError('Async work inside SQLite transaction');db.exec('COMMIT');return result;}
 catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
}
