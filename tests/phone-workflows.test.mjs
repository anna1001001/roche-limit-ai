import test from 'node:test';import assert from 'node:assert/strict';import {once} from 'node:events';import {randomUUID} from 'node:crypto';import {openStore} from '../server/store.mjs';import {createApp} from '../server/app.mjs';
async function fixture(t,provider){const store=openStore(':memory:'),server=createApp({store,apiKey:'test-secret-never-export',model:'test',provider});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});const base=`http://127.0.0.1:${server.address().port}`,csrf=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;return{store,base,post:(path,data)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(data)})};}
test('stop generation preserves received text and releases the conversation',async t=>{
 const f=await fixture(t,async({onDelta,signal})=>{onDelta('PARTIAL_REPLY');await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));});
 const id=randomUUID(),stream=await f.post('/api/chat',{id,text:'hello'});
 assert.equal((await f.post('/api/chat/stop',{id,conversation:'other'})).status,409);
 assert.equal((await f.post('/api/chat/stop',{id,conversation:'main'})).status,200);await stream.text();assert.equal(f.store.get(id).assistant_text,'PARTIAL_REPLY');assert.equal(f.store.get(id).stop_reason,'user_stopped');assert.equal((await fetch(f.base+'/api/status').then(r=>r.json())).activeId,null);
});
test('chat images reach the provider only in their conversation and disappear with user message deletion',async t=>{
 let received;const f=await fixture(t,async args=>{received=args.messages;return{text:'reply',model:'test'};});
 const id=randomUUID(),image='data:image/jpeg;base64,/9j/';await(await f.post('/api/chat',{id,text:'PICTURE_QUESTION',image})).text();assert.equal(received[0].content[0].type,'image');assert.equal(received[0].content[0].source.data,'/9j/');
 const c=f.store.newConversation('other');await(await f.post('/api/chat',{id:randomUUID(),text:'OTHER',conversation:c.id})).text();assert.ok(!JSON.stringify(received).includes('image'));
 await f.post('/api/messages',{id,conversation:'main',role:'user',action:'delete',revision:1});assert.equal(f.store.get(id).attached_image,'');
 const exported=await fetch(f.base+'/api/export').then(r=>r.json());assert.ok(!JSON.stringify(exported).includes('test-secret-never-export'));assert.ok(!JSON.stringify(exported).includes('PICTURE_QUESTION'));assert.ok(!JSON.stringify(exported.turns).includes('/9j/'));assert.equal(exported.entries.filter(e=>e.kind==='photo').length,1);assert.equal(exported.entries.find(e=>e.kind==='photo').data.image,image);
});
test('continuous calendar writes validate before mutation and note pinning preserves model authorship',async t=>{
 const f=await fixture(t,async()=>({text:'ok',model:'test'}));
 assert.equal((await f.post('/api/calendar/range',{from:'2026-09-29',to:'2026-10-02',data:{type:'period',text:''}})).status,200);assert.equal(f.store.entries('calendar').length,4);
 assert.equal((await f.post('/api/calendar/range',{from:'2026-09-29',to:'2026-10-02',data:{type:'wrong',text:''}})).status,400);assert.equal(f.store.entries('calendar').length,4);
 const n=f.store.putEntry('note',{text:'model note',author:'claude',color:'rose'});assert.equal((await f.post('/api/entries/pin',{id:n.id,revision:1,pinned:true})).status,200);assert.equal(f.store.entry(n.id).data.author,'claude');assert.equal(f.store.entry(n.id).data.pinned,true);assert.equal((await f.post('/api/entries/pin',{id:n.id,revision:1,pinned:false})).status,409);
 f.store.putEntry('anniversary',{title:'near',date:'2020-10-05',annual:true});f.store.putEntry('anniversary',{title:'past',date:'2020-10-05',annual:false});
 const reminders=await fetch(f.base+'/api/reminders?today=2026-10-01').then(r=>r.json());assert.ok(reminders.entries.some(e=>e.data.title==='near'));assert.ok(!reminders.entries.some(e=>e.data.title==='past'));
});
