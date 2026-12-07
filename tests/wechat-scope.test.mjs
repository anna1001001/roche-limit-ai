import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../server/store.mjs';
import {openWechat} from '../server/wechat-store.mjs';
import {createWechat} from '../server/wechat.mjs';

function fixture(t,provider=async()=>({text:'OK'})){
 const store=openStore(':memory:'),db=openWechat(),a=store.newConversation('First story').id,b=store.newConversation('Second story').id;db.set('source',a);
 store.updatePreferences({persona:'BASE-IDENTITY',connection:'subscription',model:'fixture',eveningWritingEnabled:false,spaceReviewEnabled:false});
 const slot=store.saveModeSlot({...store.preferences().modeSlots[0],prompt:'SHARED-PERSONA'});
 for(const c of [a,b])store.selectMode(c,slot.id,0,slot.revision);
 const chat=createWechat({store,db,provider,settings:()=>store.preferences(),ready:()=>true,delay:60000});
 t.after(()=>{chat.close();db.close();store.close();});return {store,db,a,b,chat};
}
test('same Persona stories keep messages, assets, quotes, stickers and memories scoped by conversation ID',async t=>{
 const {db,a,b,chat}=fixture(t),id=randomUUID();chat.send({conversation:a,id,text:'ONLY-STORY-A'});
 assert.equal(chat.state(undefined,b).messages.length,0);assert.equal(chat.state().binding.id,a);
 const da=chat.scope(a),dbb=chat.scope(b),asset=await chat.upload({conversation:a,name:'secret.txt',data:Buffer.from('ASSET-A').toString('base64')});
 const memory=da.remember({text:'MEMORY-A',source:id,evidence:'ONLY-STORY-A'});
 assert.equal(dbb.asset(asset.id),null);assert.throws(()=>dbb.bytes(asset.id));assert.deepEqual(dbb.memories(),[]);
 assert.throws(()=>chat.send({conversation:b,id:randomUUID(),text:'cross quote',quote:id}));
 assert.throws(()=>chat.send({conversation:b,id:randomUUID(),asset:asset.id}));
 assert.throws(()=>chat.send({conversation:b,id,text:'duplicate cross story'}));
 assert.throws(()=>dbb.remember({text:'cross memory',source:id,evidence:'ONLY-STORY-A'}));
 assert.throws(()=>dbb.editMemory(memory.id,'cross edit'));assert.throws(()=>dbb.forget(memory.id));
 const sticker=da.stickers()[0];assert.throws(()=>chat.send({conversation:b,id:randomUUID(),sticker:sticker.id}));
 assert.equal(db.config('source'),a);assert.equal(da.get(id).text,'ONLY-STORY-A');
 assert.match(asset.url,new RegExp('conversation='+a));
});
test('scoped model history, retrieval and delayed replies remain with captured story; retry touches only that story',async t=>{
 let release,started,calls=0;const gate=new Promise(r=>release=r),start=new Promise(r=>started=r),requests=[];
 const f=fixture(t,async req=>{requests.push(req);if(++calls===1){started();await gate;return {text:'REPLY-A'};}if(calls===2)throw Error('fail B');return {text:'REPLY-B'};});
 f.store.memory.put(f.a,{kind:'event',title:'STORY-A',body:'SOURCE-A'});f.store.memory.put(f.b,{kind:'event',title:'STORY-B',body:'SOURCE-B'});
 const a=randomUUID(),b=randomUUID();f.chat.send({conversation:f.a,id:a,text:'INPUT-A'});const run=f.chat.run(f.a);await start;
 f.chat.send({conversation:f.b,id:b,text:'INPUT-B'});assert.equal(f.chat.state(undefined,f.b).messages.length,1);release();await run;
 assert.match(JSON.stringify(requests[0].messages),/SOURCE-A/);assert.doesNotMatch(JSON.stringify(requests[0].messages),/SOURCE-B|INPUT-B/);
 assert.ok(f.chat.state(undefined,f.a).messages.some(m=>m.text==='REPLY-A'));assert.ok(!f.chat.state(undefined,f.b).messages.some(m=>m.text==='REPLY-A'));
 await f.chat.run(f.b);assert.equal(f.chat.scope(f.b).get(b).status,'unanswered');f.chat.retry(f.a);assert.equal(f.chat.scope(f.b).get(b).status,'unanswered');
 f.chat.retry(f.b);await f.chat.run(f.b);assert.match(JSON.stringify(requests.at(-1).messages),/SOURCE-B/);assert.doesNotMatch(JSON.stringify(requests.at(-1).messages),/INPUT-A|REPLY-A|SOURCE-A/);
 assert.deepEqual(f.chat.scope(f.a).config('lastRecall').messageIds,[a]);assert.deepEqual(f.chat.scope(f.b).config('lastRecall').messageIds,[b]);
 assert.equal(f.store.page(undefined,f.a).turns.length,0);assert.equal(f.store.page(undefined,f.b).turns.length,0);
});
test('default identity is valid; explicit missing or deleted stories cannot fall back to legacy',async t=>{
 let req;const f=fixture(t,async a=>{req=a;return {text:'base reply'};}),c=f.store.newConversation('No Persona').id;
 f.chat.send({conversation:c,id:randomUUID(),text:'default'});await f.chat.run(c);assert.equal(req.personaModeId,'');assert.doesNotMatch(JSON.stringify(req.system),/BASE-IDENTITY|SHARED-PERSONA/);
 assert.equal(f.chat.state(undefined,c).binding.id,c);assert.equal(f.chat.state(undefined,c).binding.personaId,null);
 for(const id of ['',null,'missing']){assert.throws(()=>f.chat.state(undefined,id));assert.throws(()=>f.chat.scope(id));assert.throws(()=>f.chat.retry(id));await assert.rejects(f.chat.upload({conversation:id,name:'x.txt',data:'eA=='}));}
 f.store.setConversationDeleted(f.a,true);
 assert.throws(()=>f.chat.send({id:randomUUID(),text:'no fallback'}));assert.throws(()=>f.chat.state(undefined,f.a));assert.equal(f.db.config('source'),f.a);
});
test('two nonlegacy stories stay separate and the previous release sees only legacy records',async t=>{
 const f=fixture(t),c=f.store.newConversation('Third story').id,b=f.chat.scope(f.b),third=f.chat.scope(c);
 const old=f.db.add('assistant',{text:'LEGACY'}),fresh=b.add('user',{text:'SECOND-STORY',status:'complete'});third.add('user',{text:'THIRD-STORY',status:'complete'});
 b.remember({text:'ONLY-SECOND',source:fresh.id,evidence:'SECOND-STORY'});const asset=await f.chat.upload({conversation:f.b,name:'only-b.txt',data:'Yg=='});
 assert.equal(third.get(fresh.id),null);assert.equal(third.asset(asset.id),null);assert.deepEqual(third.search('SECOND'),[]);assert.deepEqual(third.memories(),[]);
 assert.deepEqual(f.db.db.prepare('SELECT id,text FROM messages').all().map(r=>({...r})),[{id:old.id,text:'LEGACY'}]);assert.equal(f.db.db.prepare('SELECT COUNT(*) AS n FROM memories').get().n,0);assert.equal(f.db.db.prepare('SELECT id FROM assets WHERE id=?').get(asset.id),undefined);
 f.store.renameConversation(f.b,'New title');assert.equal(f.chat.state(undefined,f.b).binding.title,'New title');assert.equal(b.get(fresh.id).text,'SECOND-STORY');assert.equal(f.db.config('source'),f.a);assert.throws(()=>f.db.set('source',f.b));
});
test('deleting a story during generation prevents late replies and scoped tool writes',async t=>{
 let release,started,request;const gate=new Promise(r=>release=r),start=new Promise(r=>started=r);const f=fixture(t,async req=>{request=req;started();await gate;return {text:'MUST-NOT-ARRIVE'};});
 const id=randomUUID();f.chat.send({conversation:f.b,id,text:'SECOND-STORY'});const running=f.chat.run(f.b);await start;f.store.setConversationDeleted(f.b,true);
 await assert.rejects(request.labExecute('remember_wechat',{text:'new memory',source:id,evidence:'SECOND-STORY'}));
 await assert.rejects(request.labExecute('recall_memory',{query:'SECOND'}));release();await running;
 assert.equal(f.db.scope(f.b).get(id).status,'unanswered');assert.deepEqual(f.db.scope(f.b).memories(),[]);assert.ok(!f.db.scope(f.b).page().messages.some(m=>m.text==='MUST-NOT-ARRIVE'));assert.throws(()=>f.chat.retry(f.b));
});
test('legacy migration adds scope only, preserves old columns and files, and is idempotent on reopen',t=>{
 const dir=mkdtempSync(join(tmpdir(),'wechat-scope-')),path=join(dir,'wechat.sqlite'),raw=new DatabaseSync(path);
 raw.exec(`CREATE TABLE config(key TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,role TEXT NOT NULL,text TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL DEFAULT 'text',asset TEXT,quote TEXT,status TEXT NOT NULL DEFAULT 'queued',created_at TEXT NOT NULL);CREATE TABLE assets(id TEXT PRIMARY KEY,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,kind TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '{}');CREATE TABLE stickers(id TEXT PRIMARY KEY,asset TEXT NOT NULL,label TEXT NOT NULL);CREATE TABLE memories(id TEXT PRIMARY KEY,text TEXT NOT NULL,source TEXT NOT NULL REFERENCES messages(id),evidence TEXT NOT NULL);`);
 raw.prepare('INSERT INTO config VALUES (?,?)').run('source',JSON.stringify('old-source'));raw.prepare('INSERT INTO config VALUES (?,?)').run('lastRecall',JSON.stringify({messageIds:['old-message']}));
 raw.exec(`INSERT INTO assets VALUES ('old-asset','old.txt','text/plain',3,'text','{}');INSERT INTO messages VALUES (7,'old-message','user','OLD-CONTENT','text','old-asset',NULL,'complete','2020-01-01');INSERT INTO memories VALUES ('old-memory','OLD-MEMORY','old-message','OLD');INSERT INTO stickers VALUES ('old-sticker','old-asset','OLD-LABEL');`);
 const tables=['messages','assets','stickers','memories'],snap=Object.fromEntries(tables.map(table=>[table,raw.prepare('SELECT * FROM '+table).all()]));raw.close();
 let db=openWechat(path);writeFileSync(join(dir,'attachments','old-asset'),'old');
 assert.equal(db.scope('new-source').page().messages.length,0);const newMessage=db.scope('new-source').add('user',{text:'NEW-STORY-CONTENT',status:'complete'});
 for(let n=0;n<2;n++){
  for(const table of tables){const columns=Object.keys(snap[table][0]);assert.deepEqual(db.db.prepare('SELECT '+columns.join(',')+' FROM '+table).all(),snap[table]);}
  assert.equal(db.scope('old-source').page().messages[0].id,'old-message');assert.deepEqual(db.scope('new-source').page().messages.map(m=>m.id),[newMessage.id]);assert.equal(db.bytes('old-asset').toString(),'old');
  assert.deepEqual(db.scope('old-source').config('lastRecall'),{messageIds:['old-message']});assert.equal(db.scope('new-source').config('lastRecall'),null);
  db.close();if(n===0){
   // The previous release used positional INSERTs. Its original schema must remain writable.
   const old=new DatabaseSync(path);old.exec("INSERT INTO assets VALUES ('rollback-asset','rollback.txt','text/plain',0,'text','{}');DELETE FROM assets WHERE id='rollback-asset';INSERT INTO stickers VALUES ('rollback-sticker','old-asset','rollback');DELETE FROM stickers WHERE id='rollback-sticker';INSERT INTO memories VALUES ('rollback-memory','rollback','old-message','OLD');DELETE FROM memories WHERE id='rollback-memory';");old.close();db=openWechat(path);
  }
 }
});
