import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
const richId='00000000-0000-4000-8000-000000000001';

async function fixture(t,{file=false,provider}={}){
 const directory=file?mkdtempSync(join(tmpdir(),'roche-message-sync-')):null;
 const path=directory?join(directory,'test.sqlite'):':memory:';
 const store=openStore(path);
 store.updatePreferences({model:'fixture',proactive:false,eveningWritingEnabled:false,spaceReviewConversation:'fixture-disabled'});
 store.memory.enable('main',false);store.statistics.enable('main',false);
 const app=createApp({store,apiKey:'fixture-not-real',model:'fixture',provider:provider||(async()=>{throw Error('No model call is allowed');})});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+app.address().port;
 t.after(async()=>{app.closeAllConnections();await new Promise(resolve=>app.close(resolve));store.close();if(directory)rmSync(directory,{recursive:true,force:true});});
 return {store,path,base,get:url=>fetch(base+url),json:async url=>{const response=await fetch(base+url);assert.equal(response.status,200);return response.json();}};
}
function richTurn(store,id=richId){
 const attachment={kind:'bundle',items:[
  {kind:'image',image:'data:image/jpeg;base64,/9j/2Q=='},
  {kind:'pdf',name:'sample.pdf',data:Buffer.from('%PDF-1.4\nfixture\n%%EOF').toString('base64')},
  {kind:'text',name:'全文.txt',text:'全文开头\n'+'本地虚构材料'.repeat(2000)+'\n全文末尾'},
 ]};
 const turn=store.begin(id,'fixture user','main',false,'data:image/jpeg;base64,/9j/2Q==',attachment);
 store.saveThinking(id,turn.revision,[{round:0,text:'fixture summary'}]);
 store.saveMonologue(id,turn.revision,[{round:0,text:'fixture monologue',complete:true}]);
 store.complete(id,'fixture reply','fixture','end_turn');return store.get(id);
}
function assertLean(turn){
 for(const field of ['persona_json','thinking_json','monologue_json'])assert.equal(Object.hasOwn(turn,field),false);
 assert.equal(JSON.stringify(turn).includes('base64,'),false);
 const attachments=JSON.parse(turn.attachment_json||'null');
 for(const item of attachments?.items||[]){assert.equal(Object.hasOwn(item,'data'),false);assert.equal(Object.hasOwn(item,'text'),false);}
}
test('browser pages, history, search and replay omit internal snapshots and attachment payloads',async t=>{
 const f=await fixture(t);richTurn(f.store);
 for(const url of ['/api/messages','/api/messages/context?conversation=main&id='+richId,'/api/messages/search?conversation=main&q=fixture']){
  const data=await f.json(url);assert.equal(data.turns.length,1);assertLean(data.turns[0]);
 }
 const page=await f.json('/api/messages');assert.deepEqual(Object.keys(page.persona),['startSeq']);
 const status=await f.json('/api/status');
 const replay=await fetch(f.base+'/api/chat',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':status.csrfToken},body:JSON.stringify({id:richId,conversation:'main',text:'ignored replay'})});
 assert.equal(replay.status,200);
 assertLean((await replay.json()).turn);
});
test('unchanged polling does not read message pages, parse all usage, or reload entries',async t=>{
 const f=await fixture(t);richTurn(f.store);
 const counts={page:0,usage:0,entries:0};
 for(const key of Object.keys(counts)){const original=f.store[key].bind(f.store);f.store[key]=(...args)=>{counts[key]++;return original(...args);};}
 const first=await f.json('/api/messages');await f.json('/api/status');await f.json('/api/updates');const before={...counts};
 for(let i=0;i<3;i++){
  const data=await f.json('/api/messages?version='+first.version);assert.equal(data.unchanged,true);assert.equal(Object.hasOwn(data,'turns'),false);assert.ok(Buffer.byteLength(JSON.stringify(data))<200);
  await f.json('/api/status');await f.json('/api/updates');
 }
 assert.deepEqual(counts,before);
 f.store.begin('another','another fixture');f.store.complete('another','new reply','fixture','end_turn');
 const changed=await f.json('/api/messages?version='+first.version);assert.equal(changed.unchanged,undefined);assert.equal(changed.turns.length,2);
});
test('another SQLite connection invalidates version and budget cache without relying on lengths',async t=>{
 const f=await fixture(t,{file:true});richTurn(f.store);
 const first=await f.json('/api/messages');await f.json('/api/status');
 const other=new DatabaseSync(f.path);try{other.prepare('UPDATE turns SET assistant_text=? WHERE id=?').run('revised reply',richId);}finally{other.close();}
 const changed=await f.json('/api/messages?version='+first.version);assert.notEqual(changed.version,first.version);assert.equal(changed.turns[0].assistant_text,'revised reply');
});
test('private attachments return exact bytes with revalidation and reject stale/deleted/wrong-story access',async t=>{
 const f=await fixture(t);const raw=richTurn(f.store),turn=(await f.json('/api/messages')).turns[0];const items=JSON.parse(turn.attachment_json).items;
 const image=await f.get(turn.attached_image);assert.equal(image.headers.get('content-type'),'image/jpeg');assert.deepEqual(Buffer.from(await image.arrayBuffer()),Buffer.from('/9j/2Q==','base64'));
 const text=await f.get(items[2].url),etag=text.headers.get('etag');assert.equal(text.headers.get('cache-control'),'private, no-cache');assert.equal(await text.text(),JSON.parse(raw.attachment_json).items[2].text);
 const same=await fetch(f.base+items[2].url,{headers:{'if-none-match':etag}});assert.equal(same.status,304);assert.equal(await same.text(),'');
 const pdf=await f.get(items[1].url);assert.equal(pdf.headers.get('content-type'),'application/pdf');assert.equal(await pdf.text(),'%PDF-1.4\nfixture\n%%EOF');
 const other=f.store.newConversation('fixture other').id;
 assert.equal((await f.get(items[2].url.replace('conversation=main','conversation='+other))).status,404);
 assert.equal((await f.get(items[2].url.replace('revision=1','revision=2'))).status,409);
 assert.equal((await f.get(items[2].url.replace('attachments/2','attachments/99'))).status,404);
 assert.equal((await fetch(f.base+items[2].url,{headers:{'sec-fetch-site':'cross-site'}})).status,403);
 f.store.changeMessage(richId,'user','delete',undefined,raw.revision);
 assert.equal((await f.get(items[2].url)).status,409);
 const deleted=(await f.json('/api/messages')).turns[0];assert.equal(deleted.attachment_json,'');assert.equal(deleted.attached_image,'');
});
test('details load complete stored snapshots and changing same-revision stream updates changes their ETag',async t=>{
 const f=await fixture(t);const raw=f.store.begin('pending','fixture');
 f.store.saveThinking('pending',raw.revision,[{round:0,text:'first summary'}]);
 const turn=(await f.json('/api/messages')).turns[0];assert.equal(turn.hasThinking,true);assertLean(turn);
 const first=await f.get(turn.detailUrl),etag=first.headers.get('etag');assert.equal(JSON.parse((await first.json()).thinking_json).blocks[0].text,'first summary');
 f.store.saveThinking('pending',raw.revision,[{round:0,text:'longer summary'}]);
 const second=await fetch(f.base+turn.detailUrl,{headers:{'if-none-match':etag}});assert.equal(second.status,200);assert.notEqual(second.headers.get('etag'),etag);assert.equal(JSON.parse((await second.json()).thinking_json).blocks[0].text,'longer summary');
});
test('accepted and completed stream views remain lean while model context retains the original attachment',async t=>{
 let captured,calls=0;
 const f=await fixture(t,{provider:async options=>{calls++;captured=options.messages;options.onThinking('fixture streamed summary',0);options.onDelta('fixture streamed reply');return {text:'fixture streamed reply',model:'fixture',reason:'end_turn'};}});
 const status=await f.json('/api/status'),text='full attachment for model';
 const response=await fetch(f.base+'/api/chat',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':status.csrfToken},body:JSON.stringify({id:'00000000-0000-4000-8000-000000000002',conversation:'main',text:'fixture prompt',attachment:{kind:'text',name:'source.txt',text}})});
 assert.equal(response.status,200);
 const events=(await response.text()).trim().split('\n').map(JSON.parse);assert.equal(events.at(-1).type,'done');
 for(const event of events.filter(event=>event.turn))assertLean(event.turn);
 assert.ok(JSON.stringify(captured).includes(text));assert.equal(calls,1);
});
