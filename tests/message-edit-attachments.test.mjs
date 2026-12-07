import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {toMessageView,attachmentResource} from '../server/message-view.mjs';
import {BREAK,splitReply} from '../public/burst.js';
import {streamReply} from '../server/anthropic.mjs';
import {cachePlan} from '../server/cache-plan.mjs';
const image='data:image/jpeg;base64,/9j/AA==';
const file=(text='FILE_BODY')=>({kind:'text',name:'fixture.txt',text});
const pdf={kind:'pdf',name:'fixture.pdf',data:Buffer.from('%PDF-1.4\nfixture').toString('base64')};
const items=turn=>JSON.parse(turn.assistant_attachment_json||'{"items":[]}').items;
function fixture(t){const store=openStore(':memory:');store.updatePreferences({model:'fixture',proactive:false,eveningWritingEnabled:false,spaceReviewConversation:'fixture-disabled'});store.memory.enable('main',false);store.statistics.enable('main',false);t.after(()=>store.close());return store;}
function completed(store,id='first',attachment){store.begin(id,'USER_TEXT','main',false,'',attachment);return store.complete(id,'ASSISTANT_TEXT','fixture','end_turn');}
function edit(s,t,role,text,attachments,segment){return s.changeMessage(t.id,role,'edit',text,t.revision,segment,attachments);}
function snapshot(s){const data=s.exportData();delete data.createdAt;return createHash('sha256').update(JSON.stringify(data,(k,v)=>k==='exportedAt'?undefined:v)).digest('hex');}
async function httpFixture(t){const store=fixture(t);let calls=0;const app=createApp({store,apiKey:'fixture-only',model:'fixture',provider:async()=>{calls++;throw Error('Editing must not invoke a model');}});await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(async()=>{app.closeAllConnections();await new Promise(r=>app.close(r));});const base='http://127.0.0.1:'+app.address().port,csrf=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;return {store,get:path=>fetch(base+path),calls:()=>calls,post:input=>fetch(base+'/api/messages',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(input)})};}

test('user edits retain omitted attachments, explicitly clear, migrate legacy and accept attachment-only',t=>{
 const s=fixture(t);let a=completed(s,'one',file());
 a=edit(s,a,'user','CHANGED',undefined);assert.equal(JSON.parse(a.attachment_json).text,'FILE_BODY');
 a=edit(s,a,'user','CHANGED',[]);assert.equal(a.attachment_json,'');
 let b=s.begin('two','USER','main',false,image);b=s.complete(b.id,'REPLY','fixture',null);
 b=edit(s,b,'user','',[{kind:'existing',key:'legacy'},pdf,file()]);assert.equal(b.user_text,'');assert.equal(b.attached_image,'');assert.equal(JSON.parse(b.attachment_json).items.length,3);assert.equal(s.entries('photo').length,1);
 const before=snapshot(s);assert.throws(()=>edit(s,b,'user','',[]),/不能同时为空/);assert.equal(snapshot(s),before);
});

test('attachment-only edits keep automatic titles readable and preserve manually named conversations',t=>{
 const s=fixture(t);const c=s.newConversation('新聊天');let a=s.begin('auto','ORIGINAL',c.id);a=s.complete(a.id,'REPLY','fixture',null);a=edit(s,a,'user','',[file()]);assert.equal(s.conversations().find(x=>x.id===c.id).title,'新聊天');
 const d=s.newConversation('新聊天');let b=s.begin('manual','ORIGINAL',d.id);b=s.complete(b.id,'REPLY','fixture',null);s.renameConversation(d.id,'MANUAL TITLE');edit(s,b,'user','',[file()]);assert.equal(s.conversations().find(x=>x.id===d.id).title,'MANUAL TITLE');
});

test('assistant attachments stay separate, lean, exported and labelled as edited historical materials',t=>{
 const s=fixture(t);let a=completed(s,'one',file('USER_FILE'));a=edit(s,a,'assistant','ASSISTANT_ORIGINAL',[{kind:'image',image},pdf,file('ASSISTANT_FILE')]);
 assert.equal(a.user_text,'USER_TEXT');assert.equal(JSON.parse(a.attachment_json).text,'USER_FILE');assert.equal(items(a).length,3);
 const view=toMessageView(a),meta=JSON.parse(view.assistant_attachment_json).items;assert.ok(meta.every(x=>x.role==='assistant'&&x.segment===0));assert.equal(meta[2].key,'2');assert.ok(!JSON.stringify(view).includes('ASSISTANT_FILE'));assert.match(meta[0].url,/role=assistant/);
 assert.equal(attachmentResource(a,'2',a.revision,'assistant').body.toString(),'ASSISTANT_FILE');assert.equal(attachmentResource(a,'legacy',a.revision,'assistant'),null);
 const current=s.begin('next','NEXT');const history=s.context(current);const original=history.find(x=>x.role==='assistant');assert.equal(original.content,'ASSISTANT_ORIGINAL');const notice=history[history.indexOf(original)+1];assert.equal(notice.role,'user');assert.match(notice.content[0].text,/归属该条 assistant 回复/);assert.match(notice.content[0].text,/不是 User 的新发言/);assert.equal(notice.content.filter(b=>b.type==='image').length,1);assert.equal(notice.content.filter(b=>b.type==='document').length,2);
 assert.equal(s.exportData().turns.find(x=>x.id===a.id).assistant_attachment_json,a.assistant_attachment_json);
});

test('assistant attachment-only messages allow continuation and do not invent assistant dialogue',t=>{
 const s=fixture(t);let a=edit(s,completed(s),'assistant','',[file()]);assert.equal(a.assistant_text,'');assert.equal(a.status,'complete');
 const current=s.beginContinuation('next','main',a.id,a.revision),history=s.context(current);assert.ok(!history.some(x=>x.role==='assistant'));assert.match(history.find(x=>Array.isArray(x.content)).content[0].text,/Roche 附件补注/);
});

test('model wire keeps original assistant text and sends edited media through an annotated user event',async t=>{
 const s=fixture(t);edit(s,completed(s),'assistant','ORIGINAL_MODEL_REPLY',[{kind:'image',image},pdf,file('EDITED_FILE')]);const current=s.begin('next','NEXT_USER'),messages=s.context(current),before=JSON.stringify(messages);let wire;
 await streamReply({apiKey:'fake',model:'fixture',...cachePlan('fixture system',messages,[]),request:async(_,a)=>{wire=JSON.parse(a.body);return new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\ndata: {"type":"message_stop"}\n\n');}});
 const original=wire.messages.find(x=>x.role==='assistant');assert.equal(typeof original.content==='string'?original.content:original.content[0].text,'ORIGINAL_MODEL_REPLY');assert.ok(typeof original.content==='string'||original.content.every(b=>b.type==='text'));const event=wire.messages[wire.messages.indexOf(original)+1];assert.equal(event.role,'user');assert.match(event.content[0].text,/不是 User 的新发言/);assert.equal(event.content[1].type,'image');assert.equal(event.content[2].type,'document');assert.equal(event.content[3].source.data,'EDITED_FILE');assert.equal(JSON.stringify(messages),before);
});

test('existing attachment references cannot cross roles, URLs, keys, deletion or CAS; rejection is atomic',t=>{
 const s=fixture(t);let a=completed(s,'first',file('USER_FILE'));a=edit(s,a,'assistant','REPLY',[pdf]);
 for(const bad of [[{kind:'existing',key:'legacy'}],[{kind:'existing',key:'0',role:'user'}],[{kind:'existing',key:'0',url:'https://invalid.example/'}],[{kind:'existing',key:'99'}],[{kind:'existing',key:'0'},{kind:'existing',key:'0'}],[{kind:'image',image:'https://invalid.example/'}],null]){
  const before=snapshot(s);assert.throws(()=>edit(s,a,'assistant','REPLY',bad));assert.equal(snapshot(s),before);
 }
 const before=snapshot(s);assert.throws(()=>s.changeMessage(a.id,'assistant','edit','REPLY',a.revision-1,undefined,[file()]),/REVISION_CONFLICT/);assert.equal(snapshot(s),before);
 a=s.changeMessage(a.id,'assistant','delete',undefined,a.revision);const deleted=snapshot(s);assert.throws(()=>edit(s,a,'assistant','RESTORE',[{kind:'existing',key:'0'}]));assert.equal(snapshot(s),deleted);a=edit(s,a,'assistant','RESTORE',[file('NEW')]);assert.equal(items(a)[0].text,'NEW');assert.equal(JSON.parse(a.attachment_json).text,'USER_FILE');
});

test('legacy location can be retained with new files without changing normal send validation',t=>{
 const s=fixture(t),location={kind:'location',name:'Fixture park',address:'Fixture road',latitude:0,longitude:0};let a=completed(s,'one',location);a=edit(s,a,'user','UPDATE',[{kind:'existing',key:'0'},file()]);const bundle=JSON.parse(a.attachment_json);assert.equal(bundle.items[0].kind,'location');assert.equal(bundle.items[0].address,location.address);assert.equal(bundle.items.length,2);
});

test('natural reply edits preserve other segments, delete shifts indexes, last deletion clears payloads',t=>{
 const s=fixture(t);s.setNaturalChat('main',true,s.conversationPersona('main').modeRevision);let a=completed(s);a=edit(s,a,'assistant','FIRST\n'+BREAK+'\nSECOND\n'+BREAK+'\nTHIRD',[]);
 a=edit(s,a,'assistant','FIRST',[file('ZERO')],0);a=edit(s,a,'assistant','SECOND',[file('ONE')],1);a=edit(s,a,'assistant','THIRD',[file('TWO')],2);
 assert.deepEqual(items(a).map(x=>[x.text,x.segment]),[['ZERO',0],['ONE',1],['TWO',2]]);
 const old=snapshot(s);assert.throws(()=>edit(s,a,'assistant','SECOND',[{kind:'existing',key:'0'}],1),/不属于/);assert.equal(snapshot(s),old);
 a=edit(s,a,'assistant','SECOND UPDATED',undefined,1);assert.equal(items(a).length,3);
 a=s.changeMessage(a.id,'assistant','delete',undefined,a.revision,1);assert.deepEqual(splitReply(a.assistant_text),['FIRST','THIRD']);assert.deepEqual(items(a).map(x=>[x.text,x.segment]),[['ZERO',0],['TWO',1]]);
 a=s.changeMessage(a.id,'assistant','delete',undefined,a.revision,0);assert.deepEqual(items(a).map(x=>[x.text,x.segment]),[['TWO',0]]);
 a=s.changeMessage(a.id,'assistant','delete',undefined,a.revision,0);assert.equal(a.assistant_attachment_json,'');assert.equal(a.assistant_deleted,1);
});

test('blank or multi-part segment edits reject atomically; attachment-only segment zero can be removed',t=>{
 const s=fixture(t);s.setNaturalChat('main',true,s.conversationPersona('main').modeRevision);let a=completed(s);a=edit(s,a,'assistant','FIRST',[file()]);
 for(const text of ['', 'ONE\n'+BREAK+'\nTWO']){const before=snapshot(s);assert.throws(()=>edit(s,a,'assistant',text,[file('NEW')],0),/分条回复/);assert.equal(snapshot(s),before);}
 a=edit(s,a,'assistant','',[{kind:'existing',key:'0'}]);a=s.changeMessage(a.id,'assistant','delete',undefined,a.revision,0);assert.equal(a.assistant_deleted,1);assert.equal(a.assistant_attachment_json,'');
});

test('whole assistant edits normalize attachments from removed segments to the first segment',t=>{
 const s=fixture(t);s.setNaturalChat('main',true,s.conversationPersona('main').modeRevision);let a=edit(s,completed(s),'assistant','FIRST\n'+BREAK+'\nSECOND',[]);a=edit(s,a,'assistant','SECOND',[file('SECOND_FILE')],1);a=edit(s,a,'assistant','ONE',undefined);assert.equal(items(a)[0].segment,0);assert.equal(items(a)[0].text,'SECOND_FILE');
});

test('limits apply to entire role bundle, not only the edited segment; invalid payloads save no photos',t=>{
 const s=fixture(t);s.setNaturalChat('main',true,s.conversationPersona('main').modeRevision);let a=edit(s,completed(s),'assistant','FIRST\n'+BREAK+'\nSECOND',Array.from({length:10},()=>({kind:'image',image})));const before=snapshot(s);assert.throws(()=>edit(s,a,'assistant','SECOND',[{kind:'image',image}],1),/最多/);assert.equal(snapshot(s),before);
 const tooBig={kind:'pdf',name:'big.pdf',data:Buffer.from('%PDF-1.4\n'+'x'.repeat(24000000)).toString('base64')};assert.throws(()=>edit(s,a,'assistant','ONE',[tooBig,tooBig]),/60 MB/);assert.equal(snapshot(s),before);
});

test('user editing, regenerate, retry and side deletion clear only the appropriate assistant payloads',t=>{
 const s=fixture(t);const fresh=id=>edit(s,completed(s,id,file('USER_FILE')),'assistant','REPLY',[file('OLD_ASSISTANT')]);let a=fresh('userEdit');a=edit(s,a,'user','EDITED',undefined);assert.equal(a.assistant_attachment_json,'');assert.equal(JSON.parse(a.attachment_json).text,'USER_FILE');
 a=fresh('regenerate');a=s.regenerate(a.id,a.revision);assert.equal(a.assistant_attachment_json,'');assert.equal(JSON.parse(a.attachment_json).text,'USER_FILE');
 a=fresh('retry');s.fail(a.id,'fixture failed');a=s.retry(a.id);assert.equal(a.assistant_attachment_json,'');
 a=fresh('sideDelete');a=s.changeMessage(a.id,'user','delete',undefined,a.revision);assert.equal(a.attachment_json,'');assert.equal(items(a)[0].text,'OLD_ASSISTANT');a=s.changeMessage(a.id,'assistant','delete',undefined,a.revision);assert.equal(a.assistant_attachment_json,'');
});

test('new edited images enter album once, retained references and duplicate uploads do not repeat photos',t=>{
 const s=fixture(t);let a=edit(s,completed(s),'assistant','REPLY',[{kind:'image',image}]);assert.equal(s.entries('photo').length,1);a=edit(s,a,'assistant','REPLY',[{kind:'existing',key:'0'}]);assert.equal(s.entries('photo').length,1);a=edit(s,a,'assistant','REPLY',[{kind:'image',image}]);assert.equal(s.entries('photo').length,1);s.changeMessage(a.id,'assistant','delete',undefined,a.revision);assert.equal(s.entries('photo').length,1);
});

test('text and retained-image edits skip album payloads; uploads read only the current turn photos',t=>{
 const s=fixture(t);completed(s,'other',{kind:'image',image});let a=edit(s,completed(s,'current'),'assistant','REPLY',[{kind:'image',image}]);
 const original=JSON.parse,read=[];t.mock.method(JSON,'parse',function(raw,...args){const parsed=original.call(this,raw,...args);if(parsed?.title==='聊天中的照片'&&parsed.sourceTurnId)read.push(parsed.sourceTurnId);return parsed;});
 a=edit(s,a,'assistant','TEXT ONLY',undefined);assert.deepEqual(read,[]);
 a=edit(s,a,'assistant','KEEP IMAGE',[{kind:'existing',key:'0'}]);assert.deepEqual(read,[]);
 edit(s,a,'assistant','UPLOAD IMAGE',[{kind:'image',image}]);assert.deepEqual(read,['current']);
});

test('assistant file characters and user-plus-assistant bytes count toward whole-turn context eviction',t=>{
 const s=fixture(t);s.updatePreferences({contextWindowApi:'legacy'});let a=edit(s,completed(s),'assistant','ORIGINAL',[file('x'.repeat(24500))]);let current=s.begin('next','NEXT');let history=s.context(current);assert.ok(!JSON.stringify(history).includes('ORIGINAL'));assert.ok(!JSON.stringify(history).includes('Roche 附件补注'));
 s.changeMessage(current.id,'user','delete',undefined,current.revision);s.changeMessage(current.id,'assistant','delete',undefined,s.get(current.id).revision);
 const large='data:image/jpeg;base64,'+Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(675000)]).toString('base64');a=completed(s,'bytes',{kind:'bundle',items:Array.from({length:5},()=>({kind:'image',image:large}))});a=edit(s,a,'assistant','BYTE_ORIGINAL',Array.from({length:5},()=>({kind:'image',image:large})));current=s.begin('bytes-next','NEXT');history=s.context(current);assert.ok(!JSON.stringify(history).includes('BYTE_ORIGINAL'));assert.ok(!JSON.stringify(history).includes('Roche 附件补注'));
});

test('HTTP edits exceed old 2MB cap safely; role resources enforce CAS, story and private revalidation without model calls',async t=>{
 const f=await httpFixture(t);let a=completed(f.store,'00000000-0000-4000-8000-000000000001',file('USER_FILE'));const large={kind:'pdf',name:'large.pdf',data:Buffer.from('%PDF-1.4\n'+'x'.repeat(1700000)).toString('base64')};let r=await f.post({id:a.id,conversation:'main',role:'assistant',action:'edit',revision:a.revision,text:'REPLY',attachments:[large,file('PRIVATE_ASSISTANT_FILE')]});assert.equal(r.status,200);let view=(await r.json()).turn;const meta=JSON.parse(view.assistant_attachment_json).items;assert.ok(!JSON.stringify(view).includes('PRIVATE_ASSISTANT_FILE'));assert.equal(meta[1].key,'1');
 r=await f.get(meta[1].url);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-cache');assert.ok(r.headers.get('etag'));assert.equal(await r.text(),'PRIVATE_ASSISTANT_FILE');assert.equal((await f.get(meta[1].url.replace('role=assistant','role=user'))).status,404);assert.equal((await f.get(meta[1].url.replace('role=assistant','role=invalid'))).status,404);assert.equal((await f.get(meta[1].url.replace('attachments/1','attachments/legacy'))).status,404);
 const other=f.store.newConversation('OTHER');assert.equal((await f.get(meta[1].url.replace('conversation=main','conversation='+other.id))).status,404);
 const version=(await f.get('/api/messages').then(r=>r.json())).version;const before=snapshot(f.store);r=await f.post({id:a.id,conversation:'main',role:'assistant',action:'edit',revision:a.revision,text:'STALE',attachments:[]});assert.equal(r.status,409);assert.equal(snapshot(f.store),before);
 a=f.store.get(a.id);r=await f.post({id:a.id,conversation:'main',role:'assistant',action:'edit',revision:a.revision,text:'UPDATED',attachments:[{kind:'existing',key:'1'}]});assert.equal(r.status,200);assert.equal((await f.get(meta[1].url)).status,409);assert.notEqual((await f.get('/api/messages').then(r=>r.json())).version,version);assert.equal(f.calls(),0);
});

test('malformed old attachments can be cleared and unsafe stored URL payloads cannot be reused',t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-edit-malformed-')),path=join(dir,'fixture.sqlite'),s=openStore(path),db=new DatabaseSync(path);t.after(()=>{db.close();s.close();rmSync(dir,{recursive:true,force:true});});let a=completed(s);
 for(const raw of ['{bad',JSON.stringify({kind:'bundle',items:{}}),JSON.stringify({kind:'image',image:'https://invalid.example/'})]){
  db.prepare('UPDATE turns SET assistant_attachment_json=? WHERE id=?').run(raw,a.id);a=s.get(a.id);const before=snapshot(s);assert.throws(()=>edit(s,a,'assistant','REPLY',[{kind:'existing',key:'0'}]));assert.equal(snapshot(s),before);a=edit(s,a,'assistant','REPLY',[]);assert.equal(a.assistant_attachment_json,'');
 }
 db.prepare('UPDATE turns SET attachment_json=? WHERE id=?').run('{bad',a.id);a=edit(s,s.get(a.id),'user','REPLY',[]);assert.equal(a.attachment_json,'');
});

test('schema migration adds empty assistant attachment storage while preserving previous messages and user files',t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-edit-migration-')),path=join(dir,'fixture.sqlite');t.after(()=>rmSync(dir,{recursive:true,force:true}));let s=openStore(path);const a=completed(s,'legacy',file('PRESERVED'));s.close();let db=new DatabaseSync(path);db.exec('ALTER TABLE turns DROP COLUMN assistant_attachment_json');db.close();s=openStore(path);try{assert.equal(s.get(a.id).assistant_attachment_json,'');assert.equal(s.get(a.id).user_text,a.user_text);assert.equal(s.get(a.id).assistant_text,a.assistant_text);assert.equal(s.get(a.id).attachment_json,a.attachment_json);assert.equal(s.get(a.id).revision,a.revision);}finally{s.close();}
});

test('a malformed file bundle does not prevent retaining a valid independent legacy image',t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-edit-legacy-')),path=join(dir,'fixture.sqlite'),s=openStore(path),db=new DatabaseSync(path);t.after(()=>{db.close();s.close();rmSync(dir,{recursive:true,force:true});});
 s.begin('legacy-image','ORIGINAL','main',false,image);s.complete('legacy-image','REPLY','fixture',null);
 for(const raw of ['{bad',JSON.stringify({kind:'bundle',items:{}})]){
  db.prepare('UPDATE turns SET attached_image=?,attachment_json=? WHERE id=?').run(image,raw,'legacy-image');
  const saved=edit(s,s.get('legacy-image'),'user','UPDATED',[{kind:'existing',key:'legacy'}]);
  assert.equal(saved.attached_image,'');assert.equal(JSON.parse(saved.attachment_json).items[0].image,image);
 }
});
