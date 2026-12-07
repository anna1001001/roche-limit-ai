import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore} from '../server/store.mjs';
import {openWechat} from '../server/wechat-store.mjs';
import {createApp} from '../server/app.mjs';
import {createReviewSession} from '../server/space-review.mjs';

async function fixture(t){
 const store=openStore(':memory:'),db=openWechat(),a=store.newConversation('First story').id,b=store.newConversation('Second story').id;db.set('source',a);
 store.updatePreferences({eveningWritingEnabled:false,spaceReviewEnabled:false,proactive:false});
 const app=createApp({store,wechatDb:db,provider:async()=>{throw Error('No model calls in routing checks');}});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 t.after(async()=>{app.closeAllConnections();await new Promise(r=>app.close(r));store.close();});
 const base='http://127.0.0.1:'+app.address().port,token=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;
 const get=p=>fetch(base+p),post=(p,v)=>fetch(base+p,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':token},body:JSON.stringify(v)});
 return {store,db,a,b,get,post};
}

test('artifact browse scopes exact story, all and unassigned; editing cannot silently reassign legacy sources',async t=>{
 const f=await fixture(t),a=f.store.putEntry('note',{text:'A ONLY',color:'mint',author:'user',sourceConversation:f.a}),b=f.store.putEntry('note',{text:'B ONLY',color:'mint',author:'user',sourceConversation:f.b});
 f.store.putEntry('note',{text:'UNASSIGNED',color:'mint',author:'user'});
 for(const [scope,expected] of [[f.a,['A ONLY']],[f.b,['B ONLY']],['unassigned',['UNASSIGNED']],['all',['A ONLY','B ONLY','UNASSIGNED']]]){
  const data=await f.get('/api/entries?kind=note&conversation='+scope).then(r=>r.json());assert.deepEqual(data.entries.map(e=>e.data.text).sort(),expected.sort());
 }
 const created=await f.post('/api/entries',{kind:'note',conversation:f.b,data:{text:'new',color:'mint'}}).then(r=>r.json());assert.equal(created.data.sourceConversation,f.b);
 const edited=await f.post('/api/entries',{kind:'note',id:a.id,revision:a.revision,conversation:f.b,data:{text:'edited',color:'mint',sourceConversation:f.b}}).then(r=>r.json());assert.equal(edited.data.sourceConversation,f.a);
 assert.equal(f.store.entry(b.id).data.text,'B ONLY');
 assert.ok((await f.get('/api/entries?kind=note&conversation=does-not-exist')).status>=400);
 assert.ok((await f.post('/api/entries',{kind:'note',conversation:'does-not-exist',data:{text:'bad',color:'mint'}})).status>=400);
});

test('WeChat HTTP scopes attachments, messages, quotes, memories and mutation IDs',async t=>{
 const f=await fixture(t),file=await f.post('/api/wechat/upload',{conversation:f.a,name:'fixture.txt',data:Buffer.from('A attachment').toString('base64')}).then(r=>r.json());assert.ok(file.id);
 assert.equal((await f.get(file.url)).status,200);
 assert.ok((await f.get('/api/wechat/asset/'+file.id+'?conversation='+f.b)).status>=400);
 const id=randomUUID();assert.equal((await f.post('/api/wechat',{conversation:f.a,id,text:'A private text',asset:file.id})).status,200);
 const a=await f.get('/api/wechat?conversation='+f.a).then(r=>r.json()),b=await f.get('/api/wechat?conversation='+f.b).then(r=>r.json());
 assert.equal(a.binding.id,f.a);assert.equal(b.binding.id,f.b);assert.ok(a.messages.some(m=>m.id===id));assert.equal(b.messages.length,0);
 assert.ok((await f.post('/api/wechat',{conversation:f.b,id:randomUUID(),quote:id,text:'bad quote'})).status>=400);
 assert.ok((await f.post('/api/wechat',{conversation:f.b,id:randomUUID(),asset:file.id})).status>=400);
 assert.ok((await f.get('/api/wechat?conversation=does-not-exist')).status>=400);
 assert.ok((await f.get('/api/wechat/memories?conversation=does-not-exist')).status>=400);
 assert.ok((await f.post('/api/wechat/stickers',{conversation:f.b,asset:file.id,label:'bad'})).status>=400);
 assert.equal(f.store.memory.list(f.a).length,0);assert.equal(f.store.page(undefined,f.a).turns.length,0);
});

test('writing settings can independently enable a story without changing legacy paused preferences',async t=>{
 const f=await fixture(t),before=f.store.preferences().eveningWritingEnabled;
 const initial=await f.get('/api/writing-invitations').then(r=>r.json());assert.ok(initial.schedules.length>=2);assert.ok(initial.schedules.every(s=>!s.enabled));
 const result=await f.post('/api/writing-invitations',{conversation:f.b,enabled:true,hours:[5,18]}).then(r=>r.json());assert.equal(result.schedule.conversation,f.b);assert.deepEqual(result.schedule.hours,[5,18]);assert.equal(result.schedule.enabled,true);
 const next=await f.get('/api/writing-invitations').then(r=>r.json());assert.equal(next.schedules.find(s=>s.conversation===f.a).enabled,false);assert.equal(f.store.preferences().eveningWritingEnabled,before);
 assert.ok((await f.post('/api/writing-invitations',{conversation:'missing',enabled:true,hours:[6]})).status>=400);
 assert.ok((await f.post('/api/writing-invitations',{conversation:f.a,enabled:true,hours:[24]})).status>=400);
});

test('background overview cannot bypass story-scoped notes',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());const a=store.newConversation('A').id,b=store.newConversation('B').id;
 for(const [sourceConversation,text] of [[a,'A-ONLY'],[b,'B-PRIVATE'],[null,'UNASSIGNED-PRIVATE']])store.putEntry('note',{text,color:'mint',sourceConversation});
 const overview=createReviewSession(store,a).execute('review_space');assert.equal(overview.notes.total,1);assert.equal(overview.notes.items[0].text,'A-ONLY');assert.doesNotMatch(JSON.stringify(overview),/B-PRIVATE|UNASSIGNED-PRIVATE/);
});
