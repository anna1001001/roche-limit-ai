import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
for(const connection of ['api','subscription','apipod'])test('continue is transient system control on '+connection,async t=>{
 const store=openStore(':memory:');store.updatePreferences({connection,model:'test',eveningWritingEnabled:false,spaceReviewEnabled:false});t.after(()=>store.close());
 const first=store.begin(undefined,'开始一个故事','main');store.complete(first.id,'第一段。','test',null);const anchor=store.get(first.id);let sent,calls=0;
 const server=createApp({store,apiKey:'test',apipodCredentials:{has:()=>true,get:()=> 'test'},provider:async a=>{if(a.purpose==='chat'){calls++;sent=a;}a.onDelta?.('下一段。');return{text:'下一段。',model:'test',reason:'end_turn'};}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});const base='http://127.0.0.1:'+server.address().port,csrf=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;
 const post=body=>fetch(base+'/api/chat',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(body)});
 const id=randomUUID(),input={id,conversation:'main',continue:true,anchorId:anchor.id,anchorRevision:anchor.revision},response=await post(input);assert.equal(response.status,200);const events=(await response.text()).trim().split('\n').map(JSON.parse);assert.ok(events.some(e=>e.type==='done'),JSON.stringify(events));
 assert.match(JSON.stringify(sent.system),/系统续写事件/);assert.match(JSON.stringify(sent.messages),/控制事件/);const saved=store.get(id);assert.equal(saved.user_text,'');assert.equal(saved.continuation,1);assert.equal(saved.assistant_text,'下一段。');
 const duplicate=await post(input);await duplicate.text();assert.equal(calls,1);const stale=await post({...input,id:randomUUID()});assert.equal(stale.status,409);
 const next=store.begin(undefined,'现在我说话','main'),history=store.context(next);assert.ok(!JSON.stringify(history).includes('控制事件'));assert.ok(history.some(m=>m.role==='assistant'&&m.content.includes('下一段')));
 store.memory.reconcile('main');assert.ok(!JSON.stringify(store.memory.original('main','控制事件')).includes('用户点击了'));
});
