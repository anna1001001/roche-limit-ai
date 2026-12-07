import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {executeTool,toolDefinitions} from '../server/space.mjs';
import {conversationMode} from '../server/modes.mjs';

async function fixture(t,provider=async()=>({text:'reply',model:'fixture'})){
 const store=openStore(':memory:'),server=createApp({store,apiKey:'fake',model:'fixture',provider});server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
 const base=`http://127.0.0.1:${server.address().port}`,token=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;
 const post=(path,data)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':token},body:JSON.stringify(data)});
 return {store,base,post,get:path=>fetch(base+path).then(r=>r.json()),chat:async(conversation='main',text='hello')=>{const id=randomUUID();await(await post('/api/chat',{id,conversation,text})).text();return id;}};
}

test('persona avatars are revisioned visual metadata, preserve legacy saves, follow mode selection and never enter prompts',async t=>{
 let received;const f=await fixture(t,async args=>{received=args;return{text:'OK',model:'fixture'};});
 const image='data:image/jpeg;base64,/9j/AA==',slot=(await f.get('/api/modes')).slots[0];
 let res=await f.post('/api/modes',{...slot,prompt:'TEST MODE',avatar:image});assert.equal(res.status,200);let saved=await res.json();
 assert.equal((await f.post('/api/conversation-mode',{conversation:'main',modeId:slot.id,revision:0,slotRevision:saved.revision})).status,200);
 assert.equal((await f.get('/api/conversations')).conversations.find(c=>c.id==='main').modeAvatar,image);
 await f.chat();assert.ok(!received.system.includes(image));assert.ok(!JSON.stringify(received.messages).includes(image));
 const {avatar,...legacy}=saved;res=await f.post('/api/modes',{...legacy,name:'renamed'});saved=await res.json();assert.equal(saved.avatar,image);
 assert.equal((await f.post('/api/modes',{...saved,avatar:'https://example.com/tracker.jpg'})).status,400);
 assert.equal((await f.post('/api/modes',{...saved,avatar:'x'.repeat(700001)})).status,400);
 res=await f.post('/api/modes',{...saved,avatar:''});assert.equal(res.status,200);assert.equal((await f.get('/api/conversation-mode?conversation=main')).modeAvatar,'');
});
test('five empty editable slots default to daily; invalid and unauthenticated mutations are rejected',async t=>{
 const f=await fixture(t),{slots}=await f.get('/api/modes');assert.equal(slots.length,5);assert.ok(slots.every(s=>!s.prompt&&s.revision===0));assert.equal((await f.get('/api/conversation-mode?conversation=main')).modeId,null);
 assert.equal((await f.post('/api/conversation-mode',{conversation:'main',modeId:'mode-1',revision:0,slotRevision:0})).status,400);
 for(const patch of [{id:'mode-6'},{name:''},{name:'a'.repeat(25)},{prompt:'x'.repeat(8001)},{revision:-1}])assert.equal((await f.post('/api/modes',{...slots[0],...patch})).status,400);
 assert.equal((await fetch(f.base+'/api/modes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(slots[0])})).status,403);
 assert.equal((await f.post('/api/conversation-mode',{conversation:'missing',modeId:null,revision:0})).status,404);
 assert.ok(!toolDefinitions().some(t=>/mode|persona|setting/.test(t.name)));assert.throws(()=>executeTool(f.store,'select_mode',{modeId:'mode-1'}),/没有授权/);
});
test('only the selected slot joins the prompt; switching preserves history, base identity and approved memories',async t=>{
 const calls=[],f=await fixture(t,async args=>{calls.push(args);return{text:'KEPT_REPLY',model:'fixture'};});
 await f.post('/api/settings',{persona:'BASE_UNCHANGED',companionName:'ONE_NAME',timestamps:false});f.store.memory.put('main',{kind:'canon',title:'fact',body:'APPROVED_STORY'});
 const {slots}=await f.get('/api/modes');for(const s of slots)await f.post('/api/modes',{...s,prompt:`SLOT_ONLY_${s.id}`});
 await f.chat('main','HISTORY_BEFORE_MODE');const revision=f.store.conversationRevision('main');assert.ok(!calls.at(-1).system.includes('BASE_UNCHANGED'));
 assert.equal(calls.at(-1).personaModeId,'');assert.equal(calls.at(-1).personaModeRevision,0);
 const changed=await f.post('/api/conversation-mode',{conversation:'main',modeId:'mode-1',revision:0,slotRevision:1});assert.equal(changed.status,200);assert.equal(f.store.conversationRevision('main'),revision);
 await f.chat('main','HISTORY_DURING_MODE');let sent=calls.at(-1);assert.ok(sent.system.includes('SLOT_ONLY_mode-1'));for(let i=2;i<=5;i++)assert.ok(!sent.system.includes(`SLOT_ONLY_mode-${i}`));
 assert.equal(sent.personaModeId,'mode-1');assert.equal(sent.personaModeName,(await f.get('/api/modes')).slots[0].name);assert.equal(sent.personaModeRevision,1);
 assert.ok(sent.system.includes('BASE_UNCHANGED'));assert.ok(JSON.stringify(sent.messages).includes('APPROVED_STORY'));assert.ok(JSON.stringify(sent.messages).includes('HISTORY_BEFORE_MODE'));
 const other=f.store.newConversation('other');await f.chat(other.id,'SECOND_WINDOW');assert.ok(!calls.at(-1).system.includes('SLOT_ONLY'));assert.ok(!calls.at(-1).system.includes('BASE_UNCHANGED'));assert.ok(!JSON.stringify(calls.at(-1)).includes('APPROVED_STORY'));assert.ok(!JSON.stringify(calls.at(-1).messages).includes('HISTORY_DURING_MODE'));
 assert.equal((await f.post('/api/conversation-mode',{conversation:'main',modeId:null,revision:1})).status,200);await f.chat('main','AFTER_OFF');sent=calls.at(-1);assert.ok(!sent.system.includes('SLOT_ONLY'));assert.ok(!sent.system.includes('BASE_UNCHANGED'));assert.ok(JSON.stringify(sent.messages).includes('HISTORY_DURING_MODE'));assert.ok(JSON.stringify(sent.messages).includes('KEPT_REPLY'));
 assert.equal(f.store.page().turns.length,3);assert.equal(f.store.preferences().timestamps,false);assert.equal(f.store.conversationPersona(other.id).name,'ONE_NAME');
});
test('slot and selection version conflicts protect multiple devices; emptying an active slot returns its windows to daily',async t=>{
 const f=await fixture(t),slot=(await f.get('/api/modes')).slots[0];const saved=await(await f.post('/api/modes',{...slot,prompt:'FIRST'})).json();
 assert.equal((await f.post('/api/modes',{...slot,prompt:'STALE'})).status,409);
 assert.equal((await f.post('/api/conversation-mode',{conversation:'main',modeId:'mode-1',revision:0,slotRevision:0})).status,409);
 await f.post('/api/conversation-mode',{conversation:'main',modeId:'mode-1',revision:0,slotRevision:1});assert.equal((await f.post('/api/conversation-mode',{conversation:'main',modeId:null,revision:0})).status,409);
 const other=f.store.newConversation('other');await f.post('/api/conversation-mode',{conversation:other.id,modeId:'mode-1',revision:0,slotRevision:1});
 await f.post('/api/modes',{...saved,prompt:''});for(const conversation of ['main',other.id])assert.equal((await f.get('/api/conversation-mode?conversation='+conversation)).modeId,null);
 assert.equal(f.store.preferences().modeSlots[1].revision,0);assert.equal(f.store.preferences().proactive,false);
});
test('in-flight replies retain their selected prompt across tool rounds; next replies use the edited slot',async t=>{
 let calls=0,release,entered;const waiting=new Promise(r=>entered=r),gate=new Promise(r=>release=r);const systems=[];
 const f=await fixture(t,async args=>{systems.push(args.system);if(calls++===0){entered();await gate;return{content:[{type:'tool_use',id:'read',name:'read_notes',input:{}}]};}return{text:'ok',model:'fixture'};});
 const slot=(await f.get('/api/modes')).slots[0];await f.post('/api/modes',{...slot,prompt:'ORIGINAL_MODE'});await f.post('/api/conversation-mode',{conversation:'main',modeId:'mode-1',revision:0,slotRevision:1});
 const pending=f.chat();await waiting;
 assert.equal((await f.post('/api/conversation-mode',{conversation:'main',modeId:null,revision:1})).status,409);
 await f.post('/api/modes',{...slot,revision:1,prompt:'UPDATED_MODE'});release();await pending;
 assert.ok(systems[0].includes('ORIGINAL_MODE'));assert.equal(systems[0],systems[1]);await f.chat();assert.ok(systems[2].includes('UPDATED_MODE'));assert.ok(!systems[2].includes('ORIGINAL_MODE'));
});
test('slot names, contents and per-window choices survive restart without enabling timestamps',()=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-modes-')),path=join(dir,'test.sqlite');let store=openStore(path);
 try{store.updatePreferences({persona:'KEEP_BASE',timestamps:false});store.saveModeSlot({id:'mode-1',name:'自定义名字',prompt:'MY_PROMPT',revision:0});store.selectMode('main','mode-1',0,1);store.close();store=openStore(path);assert.equal(conversationMode(store,'main').modeName,'自定义名字');assert.equal(store.preferences().modeSlots[0].prompt,'MY_PROMPT');assert.equal(store.preferences().persona,'KEEP_BASE');assert.equal(store.preferences().timestamps,false);assert.equal(store.exportData().preferences.modeSlots.length,5);}
 finally{store.close();if(resolve(dir).startsWith(resolve(tmpdir())+'\\'))rmSync(dir,{recursive:true,force:true});}
});
