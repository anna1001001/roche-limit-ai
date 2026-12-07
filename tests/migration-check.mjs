// Read-only snapshot of the real database; all migrations run on a disposable copy.
import {DatabaseSync} from 'node:sqlite';import {openStore} from '../server/store.mjs';
import {mkdtempSync,rmSync,readdirSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';import assert from 'node:assert/strict';
for(const directory of ['public','server'])for(const file of readdirSync(directory))if(/\.(?:js|mjs)$/.test(file))execFileSync(process.execPath,['--check',join(directory,file)],{stdio:'pipe'});
const temp=mkdtempSync(join(tmpdir(),'roche-migration-')),path=join(temp,'copy.sqlite');
const source=new DatabaseSync(resolve('data/roche-limit.sqlite'),{readOnly:true});source.prepare('VACUUM INTO ?').run(path);source.close();
function fingerprint(db,sql){return createHash('sha256').update(JSON.stringify(db.prepare(sql).all())).digest('hex');}
const sql='SELECT id,user_text,assistant_text FROM turns ORDER BY seq',cards='SELECT id,title,body,status FROM story_cards ORDER BY id';
let db=new DatabaseSync(path),before=fingerprint(db,sql),beforeCards=fingerprint(db,cards);db.close();
try{const store=openStore(path);const at=performance.now();for(const c of store.conversations())store.memory.reconcile(c.id);const duration=performance.now()-at;store.close();db=new DatabaseSync(path);assert.equal(fingerprint(db,sql),before);assert.equal(fingerprint(db,cards),beforeCards);assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');console.log(JSON.stringify({syntax:'all public/server modules passed',migration:'copy passed',storyTextUnchanged:true,cardsUnchanged:true,migrationMs:Math.round(duration),entities:db.prepare('SELECT count(*) n FROM story_entities').get().n}));db.close();}finally{rmSync(temp,{recursive:true,force:true});}
