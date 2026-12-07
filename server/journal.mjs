import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
export const journalCatalog=JSON.parse(readFileSync(new URL('./journal-entries.json',import.meta.url),'utf8'));
export function validateJournalEntry(e){
 if(!e||!/^[a-z0-9-]{1,90}$/.test(e.id)||!['feature','fix','decision','experiment','release'].includes(e.kind)||!['implemented','partial','planned','retired'].includes(e.status))throw Error('日志类型或标识无效');
 if(e.date!==null&&(!/^\d{4}-\d{2}-\d{2}$/.test(e.date)||new Date(e.date).toISOString().slice(0,10)!==e.date))throw Error('日志日期无效');
 for(const k of ['title','summary','why','validation','area'])if(typeof e[k]!=='string'||!e[k].trim()||e[k].length>5000)throw Error('日志缺少 '+k);
 for(const k of ['changes','evidence'])if(!Array.isArray(e[k])||!e[k].length||e[k].some(v=>typeof v!=='string'||v.length>3000))throw Error('日志缺少 '+k);
 return e;
}
export function createJournal(db,entries=journalCatalog){
 db.exec(`CREATE TABLE IF NOT EXISTS journal_revisions(seq INTEGER PRIMARY KEY AUTOINCREMENT,entry_id TEXT NOT NULL,revision INTEGER NOT NULL,recorded_at TEXT NOT NULL,digest TEXT NOT NULL,document TEXT NOT NULL,UNIQUE(entry_id,revision));
 CREATE INDEX IF NOT EXISTS journal_entry ON journal_revisions(entry_id,revision);`);
 function sync(items){
  const ids=new Set();for(const e of items){validateJournalEntry(e);if(ids.has(e.id))throw Error('日志标识重复');ids.add(e.id);}
  db.exec('BEGIN IMMEDIATE');try{for(const e of items){const document=JSON.stringify(e),digest=createHash('sha256').update(document).digest('hex'),old=db.prepare('SELECT revision,digest FROM journal_revisions WHERE entry_id=? ORDER BY revision DESC LIMIT 1').get(e.id);if(old?.digest===digest)continue;db.prepare('INSERT INTO journal_revisions(entry_id,revision,recorded_at,digest,document) VALUES(?,?,?,?,?)').run(e.id,(old?.revision||0)+1,new Date().toISOString(),digest,document);}db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
 }
 const unpack=r=>({...JSON.parse(r.document),seq:r.seq,revision:r.revision,recordedAt:r.recorded_at});
 function all(){return db.prepare('SELECT * FROM journal_revisions WHERE seq IN (SELECT max(seq) FROM journal_revisions GROUP BY entry_id)').all().map(unpack).sort((a,b)=>(b.date||'').localeCompare(a.date||'')||b.seq-a.seq);}
 sync(entries);
 return {sync,
  list({q='',kind='',status='',before=Number.MAX_SAFE_INTEGER,limit=30}={}){
   const latest=all(),needle=q.toLocaleLowerCase();let rows=latest.filter(e=>(!kind||e.kind===kind)&&(!status||e.status===status)&&(!needle||JSON.stringify(e).toLocaleLowerCase().includes(needle)));
   if(before!==Number.MAX_SAFE_INTEGER){const index=rows.findIndex(e=>e.seq===before);rows=index<0?[]:rows.slice(index+1);}
   return {entries:rows.slice(0,limit),hasMore:rows.length>limit,total:latest.length,matched:latest.filter(e=>(!kind||e.kind===kind)&&(!status||e.status===status)&&(!needle||JSON.stringify(e).toLocaleLowerCase().includes(needle))).length,version:journalCatalog.find(e=>e.id==='roche-journal')?.version||'',undated:latest.filter(e=>!e.date).length};
  },
  history(id){return db.prepare('SELECT * FROM journal_revisions WHERE entry_id=? ORDER BY revision DESC').all(id).map(unpack);},
  export(){return {format:'roche-journal-v1',exportedAt:new Date().toISOString(),entries:all(),revisions:db.prepare('SELECT * FROM journal_revisions ORDER BY seq').all().map(unpack)};}
 };
}
