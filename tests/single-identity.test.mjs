import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {once} from 'node:events';
import {openStore} from '../server/store.mjs';import {createApp} from '../server/app.mjs';import {systemPrompt,executeTool} from '../server/space.mjs';
test('legacy migration keeps companion history and latest prompt, uses global avatar, archives foreign history without mixing it',()=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-identity-')),path=join(dir,'old.sqlite');let store=openStore(path);
 store.updatePreferences({companionName:'奥里安',companionAvatar:'LATEST_AVATAR',persona:'STALE_PROMPT',proactive:true,proactiveConversation:'foreign'});
 store.begin('companion-turn','OUR_HISTORY');store.complete('companion-turn','OUR_REPLY','test',null);store.close();
 const db=new DatabaseSync(path),p=JSON.parse(db.prepare('SELECT value FROM preferences').get().value);delete p.singleIdentityVersion;db.prepare('UPDATE preferences SET value=?').run(JSON.stringify(p));
 db.exec('CREATE TABLE personas (id TEXT PRIMARY KEY,data TEXT)');db.prepare('INSERT INTO personas VALUES (?,?)').run('original',JSON.stringify({prompt:'LATEST_PERSONA_PROMPT',avatar:'OLD_AVATAR'}));db.prepare('INSERT INTO personas VALUES (?,?)').run('foreign',JSON.stringify({prompt:'FOREIGN_PROMPT'}));
 db.prepare('UPDATE conversations SET persona_json=? WHERE id=?').run(JSON.stringify({characterId:'original',startSeq:0,name:'OLD_NAME',avatar:'OLD_AVATAR'}),'main');
 db.prepare('INSERT INTO conversations (id,title,created_at,persona_json) VALUES (?,?,?,?)').run('foreign','old role',new Date().toISOString(),JSON.stringify({characterId:'foreign'}));
 db.prepare("INSERT INTO turns (id,user_text,assistant_text,status,created_at,conversation_id) VALUES ('foreign-turn','FOREIGN_HISTORY','FOREIGN_REPLY','complete',?,'foreign')").run(new Date().toISOString());db.close();
 store=openStore(path);
 try{
  assert.equal(store.preferences().persona,'LATEST_PERSONA_PROMPT');assert.equal(store.conversationPersona('main').avatar,'LATEST_AVATAR');assert.equal(store.conversationPersona('main').name,'奥里安');assert.equal(store.hasConversation('foreign'),false);assert.equal(store.preferences().proactive,false);assert.equal(store.get('companion-turn').user_text,'OUR_HISTORY');assert.equal(store.get('foreign-turn').user_text,'FOREIGN_HISTORY');
  store.setConversationDeleted('foreign',false);const current=store.begin('new-turn','NEW');const foreignCurrent=store.begin('foreign-new','RESTART','foreign');
  assert.ok(!JSON.stringify(store.context(foreignCurrent)).includes('FOREIGN_HISTORY'));assert.ok(JSON.stringify(store.context(current)).includes('OUR_HISTORY'));
  store.putEntry('memory',{text:'VISIBLE',status:'approved',characterId:'original'});store.putEntry('memory',{text:'EXPLICIT_SHARED',status:'approved',characterId:'shared'});store.putEntry('memory',{text:'HIDDEN_FOREIGN',status:'approved',characterId:'foreign'});store.putEntry('note',{text:'HIDDEN_NOTE',characterId:'foreign'});
  const prompt=systemPrompt(store,store.preferences());assert.ok(!prompt.includes('VISIBLE'));assert.ok(!prompt.includes('EXPLICIT_SHARED'));assert.ok(!prompt.includes('HIDDEN_FOREIGN'));assert.equal(executeTool(store,'read_notes',{}).notes.length,0);
  store.updatePreferences({persona:'USER_UPDATED'});store.close();store=openStore(path);assert.equal(store.preferences().persona,'USER_UPDATED');
  const check=new DatabaseSync(path,{readOnly:true});assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE name='personas'").get(),undefined);check.close();
 }finally{store.close();if(resolve(dir).startsWith(resolve(tmpdir())+'\\'))rmSync(dir,{recursive:true,force:true});}
});
test('one global identity updates every isolated conversation and multi-persona APIs are removed',async t=>{
 const store=openStore(':memory:'),seen=[];const server=createApp({store,apiKey:'fake',model:'test',provider:async args=>{seen.push(args);return{text:'reply',model:'test'};}});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
 const base=`http://127.0.0.1:${server.address().port}`,csrf=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;const post=(path,data)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(data)});
 const second=store.newConversation('second');await post('/api/settings',{companionName:'PERSONA_UPDATED',persona:'GLOBAL_SETTING'});
 for(const id of ['main',second.id]){const p=await fetch(base+`/api/messages?conversation=${id}`).then(r=>r.json());assert.deepEqual(Object.keys(p.persona),['startSeq']);const persona=store.conversationPersona(id);assert.equal(persona.name,'PERSONA_UPDATED');assert.equal(persona.basePrompt,'GLOBAL_SETTING');}
 assert.equal((await fetch(base+'/api/personas')).status,404);assert.equal((await post('/api/personas',{})).status,404);assert.equal((await post('/api/conversation-persona',{})).status,404);assert.equal((await post('/api/conversations',{personaId:'foreign'})).status,400);
});
