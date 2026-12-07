import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {converse,executeTool,systemPrompt} from '../server/space.mjs';
import {memoryUpdateGroups} from '../server/updates.mjs';

test('successful execution survives a restart, remains scoped and describes current entry revision without body replay',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-receipt-'));
 let store=openStore(join(dir,'test.sqlite'));t.after(()=>{store.close();assert.ok(dir.startsWith(join(tmpdir(),'roche-receipt-')));rmSync(dir,{recursive:true,force:true});});const first=store.begin(undefined,'请写一篇随笔');let n=0;
 await converse({store,settings:store.preferences(),conversation:'main',sourceTurnId:first.id,model:'fixture',messages:store.context(first),provider:async()=>n++?{text:'写好了'}:{content:[{type:'tool_use',name:'write_piece',id:'d',input:{title:'测试随笔',text:'BODY_NOT_IN_RECEIPT_'.repeat(40)}}]}});
 store.complete(first.id,'写好了','fixture',null);const diary=store.entries('diary')[0];store.logActivity('PRIVATE_ACTIVITY_SENTINEL','success','secret');store.close();
 store=openStore(join(dir,'test.sqlite'));const next=store.begin(undefined,'刚才写过吗？');
 const settings={...store.preferences(),conversation:'main',sourceTurnId:next.id};let prompt=systemPrompt(store,settings);
 assert.ok(prompt.includes(diary.id));assert.match(prompt,/success/);assert.ok(!prompt.includes('BODY_NOT_IN_RECEIPT'));assert.ok(!prompt.includes('PRIVATE_ACTIVITY_SENTINEL'));
 store.putEntry('diary',{...diary.data,title:'更新后的标题'},diary.id,1);prompt=systemPrompt(store,settings);assert.match(prompt,/更新后的标题/);assert.match(prompt,/"revision":2/);
 const other=store.newConversation('another'),turn=store.begin(undefined,'另一个窗口',other.id);assert.deepEqual(store.toolReceipts(turn.id),[]);
 store.deleteEntry(diary.id,2);assert.equal(store.toolReceipts(next.id)[0].current,'removed');assert.ok(!systemPrompt(store,settings).includes('更新后的标题'));
});
test('edits and deletions do not reintroduce discarded tool receipts; regeneration keeps unchanged-source receipts',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());const a=store.begin(undefined,'original');store.recordToolReceipt(a.id,'read_diary','success',{});store.complete(a.id,'read','fixture',null);
 const b=store.begin(undefined,'later');store.recordToolReceipt(b.id,'read_notes','success',{});store.complete(b.id,'yes','fixture',null);
 assert.equal(store.toolReceipts(a.id).length,1);store.regenerate(a.id,a.revision);assert.equal(store.toolReceipts(a.id).length,1);
 store.changeMessage(a.id,'user','edit','replacement',store.get(a.id).revision);assert.deepEqual(store.toolReceipts(a.id),[]);assert.equal(store.get(b.id),undefined);
 store.recordToolReceipt(a.id,'read_calendar','success',{});assert.equal(store.toolReceipts(a.id).length,1);
 store.changeMessage(a.id,'user','delete','',store.get(a.id).revision);assert.deepEqual(store.toolReceipts(a.id),[]);
});
test('cross-turn duplicate writes reuse live entries, honor edits and preserve distinct content',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());const s={conversation:'main'},a=executeTool(store,'write_note',{color:'rose',text:'晚安  世界'},false,s);
 const b=executeTool(store,'write_note',{text:'晚安 世界',color:'mint'},false,s);assert.equal(a.id,b.id);assert.equal(b.duplicate,true);assert.equal(store.entries('note').length,1);
 executeTool(store,'edit_note',{id:a.id,revision:1,text:'早安'},false,s);assert.equal(executeTool(store,'write_note',{color:'rose',text:'晚安 世界'},false,s).duplicate,undefined);
 const d={title:'随笔',text:'一段感受'};const d1=executeTool(store,'write_piece',d,false,s);assert.equal(executeTool(store,'write_piece',{text:d.text,title:d.title},false,s).id,d1.id);
 executeTool(store,'write_piece',{...d,text:'另一段感受'},false,s);assert.equal(store.entries('diary').length,2);
 const ann={title:'生日',date:'1990-11-30',annual:true,text:'原备注'};const ann1=executeTool(store,'write_anniversary',ann,false,s);assert.equal(executeTool(store,'write_anniversary',{...ann,text:'不能覆盖'},false,s).id,ann1.id);assert.equal(store.entry(ann1.id).data.text,'原备注');
});
test('failed camera receipt remains a technical error, and no image payload is retained',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());const turn=store.begin(undefined,'拍一张');let n=0;
 await converse({store,settings:store.preferences(),conversation:'main',sourceTurnId:turn.id,model:'fixture',messages:store.context(turn),camera:async()=>{throw Error('device unavailable');},provider:async()=>n++?{text:'没有拍成'}:{content:[{type:'tool_use',name:'camera_snapshot',id:'c',input:{}}]}});
 assert.equal(store.toolReceipts(turn.id)[0].outcome,'failed');store.recordToolReceipt(turn.id,'read_album','success',[{type:'image',source:{data:'DO_NOT_REPLAY'}}]);assert.ok(!JSON.stringify(store.toolReceipts(turn.id)).includes('DO_NOT_REPLAY'));
});
test('memory category updates distinguish approved cards, core, drafts and archive transitions',()=>{
 const e={id:'m',kind:'memory',revision:1,data:{type:'card',status:'approved',sourceTurnId:'x'}};
 const a=memoryUpdateGroups([e]);assert.ok(a.card);assert.equal(a.core,'');assert.equal(a.draft,'');
 const b=memoryUpdateGroups([{...e,revision:2,data:{...e.data,status:'draft'}}]);assert.ok(b.draft);assert.equal(b.card,'');assert.equal(b.archived,'');
});
