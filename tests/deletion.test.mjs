import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {executeTool,toolDefinitions,validateEntry} from '../server/space.mjs';

test('user can permanently delete all five kinds, while notes first enter recoverable trash',async t=>{
  const store=openStore(':memory:'); const server=createApp({store,apiKey:'fake',model:'test',provider:async()=>({text:'ok',model:'test'})});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
  const base=`http://127.0.0.1:${server.address().port}`,csrf=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;
  const post=(data,token=csrf)=>fetch(base+'/api/entries/delete',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':token},body:JSON.stringify(data)});
  for(const kind of ['diary','photo','anniversary','note','calendar']) {
    let e=store.putEntry(kind,{title:'DELETE_ME',text:'ORIGINAL',author:'claude'});
    e=store.putEntry(kind,{...e.data,text:'LATEST'},e.id,e.revision);
    assert.equal((await post({id:e.id,revision:e.revision},'wrong')).status,403);
    assert.equal((await post({id:e.id,revision:1})).status,409); assert.ok(store.entry(e.id));
    for(const tool of [`delete_${kind}`,`remove_${kind}`,'delete_entry']) assert.throws(()=>executeTool(store,tool,{id:e.id},false,{}),/没有授权/);
    assert.equal((await post({id:e.id,revision:e.revision})).status,200);
    if(kind==='note'){assert.equal(store.entry(e.id).data.trashed,true);assert.ok(store.versions(e.id).length);await post({id:e.id,revision:store.entry(e.id).revision});}
    assert.equal(store.entry(e.id),null); assert.deepEqual(store.versions(e.id),[]); assert.equal((await post({id:e.id,revision:e.revision})).status,404);
  }
  assert.ok(!toolDefinitions().some(t=>/delete|remove/.test(t.name)));
  assert.ok(toolDefinitions().some(t=>t.name==='trash_note'));
  assert.throws(()=>executeTool(store,'write_calendar',{date:'2026-09-13',type:'todo',text:'change'}),/没有授权/);
  assert.throws(()=>executeTool(store,'write_photo',{}),/没有授权/);
  assert.throws(()=>executeTool(store,'write_anniversary',{}),/有效日期/);
  const note=store.putEntry('note',{text:'REMOVED_NOTE',color:'rose',author:'claude'}); await post({id:note.id,revision:note.revision});
  assert.ok(!JSON.stringify(executeTool(store,'read_notes',{})).includes('REMOVED_NOTE'));
});
test('photos stay user-write-only; both authors can write valid anniversaries',()=>{
  assert.throws(()=>validateEntry('anniversary',{title:'day',date:'2026-02-30',text:''}),/有效日期/);
  const d=validateEntry('anniversary',{title:'day',date:'2026-09-13',text:'hello',annual:true}); assert.equal(d.annual,true);
  assert.equal(validateEntry('anniversary',d,'claude').title,'day');
  assert.throws(()=>validateEntry('photo',{title:'photo',text:'',image:'data:image/svg+xml,anything'}),/有效的照片/);
  assert.throws(()=>validateEntry('photo',{title:'photo',text:'',image:'data:image/jpeg;base64,/9j/'},'claude'),/不支持/);
});
