import test from 'node:test';
import assert from 'node:assert/strict';
import {createViewportDiagnostics} from '../server/viewport-diagnostics.mjs';
test('viewport diagnostics default to disabled and accept only bounded numeric geometry',()=>{
 const off=createViewportDiagnostics({enabled:()=>false});assert.equal(off.add({session:'12345678',records:[{event:'focusin',iw:400}]}),0);
 const d=createViewportDiagnostics({enabled:()=>true});
 assert.equal(d.add({session:'fixture-123',records:[{event:'focusin',iw:400,ih:800,focus:'chat',page:'chat',app:[0,0,400,800],text:'PRIVATE',token:'SECRET',ua:'PRIVATE',inputValue:'PRIVATE',top:Infinity}]}),1);
 const all=d.snapshot();assert.equal(all.records[0].iw,400);assert.deepEqual(all.records[0].app,[0,0,400,800]);assert.ok(!/PRIVATE|SECRET|Infinity/.test(JSON.stringify(all)));
 assert.equal(d.add({session:'bad session',records:[{event:'focusin'}]}),0);
 assert.equal(d.add({session:'fixture-123',records:[{event:'private story text'}]}),0);
});
test('viewport capture is bounded and disabling stops writes without touching app storage',()=>{
 let enabled=true;const d=createViewportDiagnostics({enabled:()=>enabled,limit:3});
 for(let i=0;i<6;i++)d.add({session:'fixture-123',records:[{event:'poll',t:i}]});assert.equal(d.snapshot().records.length,3);
 enabled=false;assert.equal(d.add({session:'fixture-123',records:[{event:'poll'}]}),0);assert.equal(d.status().enabled,false);
});
test('diagnostic endpoint requires CSRF and never calls the model or writes messages',async t=>{
 const {openStore}=await import('../server/store.mjs'),{createApp}=await import('../server/app.mjs');
 const store=openStore(':memory:');store.updatePreferences({eveningWritingEnabled:false});let calls=0;
 const d=createViewportDiagnostics({enabled:()=>true}),app=createApp({store,viewportDiagnostics:d,provider:async()=>{calls++;throw Error('unexpected');}});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(async()=>{app.closeAllConnections();await new Promise(r=>app.close(r));store.close();});const base='http://127.0.0.1:'+app.address().port;
 const payload={session:'fixture-123',records:[{event:'focusin',iw:390,inputValue:'PRIVATE'}]};
 assert.equal((await fetch(base+'/api/viewport-diagnostics',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})).status,403);
 const token=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;
 const result=await fetch(base+'/api/viewport-diagnostics',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':token},body:JSON.stringify(payload)}).then(r=>r.json());assert.equal(result.accepted,1);
 const snapshot=await fetch(base+'/api/viewport-diagnostics?records=1').then(r=>r.json());assert.equal(snapshot.records.length,1);assert.ok(!JSON.stringify(snapshot).includes('PRIVATE'));assert.equal(calls,0);assert.equal(store.page().turns.length,0);
});

test('reading diagnostics retain safe scroll and focus geometry but reject content',()=>{
 const d=createViewportDiagnostics({enabled:()=>true});
 d.add({session:'reading-123',records:[{event:'message-scroll',messageTop:1200,messageHeight:400,messageExtent:9000,focusIndex:4,focusRect:[0,12,30,30],hidden:true,clipboardAvailable:false,focusKind:'button',text:'PRIVATE',messageText:'PRIVATE'}]});
 const r=d.snapshot().records[0];assert.equal(r?.messageTop,1200);assert.equal(r.hidden,true);assert.equal(r.clipboardAvailable,false);assert.equal(r.focusKind,'button');assert.equal(r.focusIndex,4);assert.deepEqual(r.focusRect,[0,12,30,30]);assert.ok(!JSON.stringify(r).includes('PRIVATE'));
});
