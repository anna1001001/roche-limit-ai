import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {uploadLimits as limits} from '../public/upload-limits.js';
import {prepareImage} from '../public/images.js';
import {prepareVideo} from '../public/videos.js';
import {validateAttachment} from '../server/attachments.mjs';
import {validateEntry} from '../server/space.mjs';
import {validateMode} from '../server/modes.mjs';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';

const MiB=1024*1024,prefix='data:image/jpeg;base64,';
const jpeg=length=>prefix+'/9j/'+ 'A'.repeat(length-prefix.length-4);
const tinyImage='data:image/jpeg;base64,/9j/AA==';
const pdf=data=>({kind:'pdf',name:'fixture.pdf',data});
function videoBytes(length){const bytes=Buffer.alloc(length);bytes.writeUInt32BE(24);bytes.write('ftypisom',4);return bytes;}
const video=data=>({kind:'video',name:'fixture.mp4',mime:'video/mp4',data,duration:4,frames:[{time:.02,image:tinyImage}]});
function encodedPdf(length){return 'JVBERi0'+'A'.repeat(length-7);}

// The file reader is real application code. Only the unused Leaflet/UI dependency
// is replaced, so its browser-only initialization cannot hide upload validation.
async function chatFileReader(){
 const url=new URL('../public/chat-extras.js',import.meta.url);
 let source=await readFile(url,'utf8');
 source=source.replace(/import \{initLocationPicker,mapPreview\} from '\.\/location-map\.js';\r?\n/,'const initLocationPicker=()=>{},mapPreview=()=>{};\n');
 const moduleUrl='data:text/javascript;base64,'+Buffer.from(source).toString('base64');
 // A data URL has no directory. Resolve every relative dependency against the
 // original file, including side-effect imports, without rewriting JS syntax.
 const hook=registerHooks({resolve(specifier,context,nextResolve){
  return nextResolve(context.parentURL===moduleUrl&&/^\.\.?\//.test(specifier)?new URL(specifier,url).href:specifier,context);
 }});
 try{return (await import(moduleUrl)).readChatFile;}finally{hook.deregister();}
}
function browserImages(t,output=()=>tinyImage){
 const originals=new Map();
 for(const [key,value] of Object.entries({
  FileReader:class {readAsDataURL(file){this.result=file.fixtureData||tinyImage;queueMicrotask(()=>this.onload());}},
  Image:class {naturalWidth=1600;naturalHeight=1200;async decode(){}},
  document:{createElement(tag){assert.equal(tag,'canvas');return {width:0,height:0,getContext:()=>({fillRect(){},drawImage(){}}),toDataURL:()=>output()};}}
 })){originals.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});}
 t.after(()=>{for(const [key,descriptor]of originals){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
}

test('shared limits double file and transport sizes while leaving units explicit',()=>{
 assert.equal(limits.imageFileBytes,80*MiB);assert.equal(limits.videoFileBytes,40*MiB);assert.equal(limits.binaryFileBytes,40*MiB);
 assert.equal(limits.binaryBase64Chars,4*Math.ceil(40*MiB/3));assert.equal(limits.textFileChars,60000);assert.equal(limits.textFileBytes,300000);
 assert.equal(limits.chatImageChars,3600000);assert.equal(limits.albumImageChars,4800000);assert.equal(limits.avatarChars,700000);
 assert.equal(limits.bundleBytes,60000000);assert.ok(limits.draftBundleBytes<limits.bundleBytes);assert.ok(limits.chatRequestBytes>limits.bundleBytes);
 assert.equal(limits.memoryTextFileBytes,16000000);assert.equal(limits.memoryImportChars,4000000);
 assert.ok(Object.isFrozen(limits));
});

test('image file selection accepts 80 MiB, rejects one byte more, and checks encoded output separately',async t=>{
 let output=tinyImage;browserImages(t,()=>output);
 const input={type:'image/jpeg',size:limits.imageFileBytes};assert.equal(await prepareImage(input),tinyImage);
 await assert.rejects(prepareImage({...input,size:limits.imageFileBytes+1}),/80 MB/);
 output=jpeg(limits.chatImageChars);assert.equal((await prepareImage(input)).length,limits.chatImageChars);
 output+='A';await assert.rejects(prepareImage(input),/图片仍太大/);
 output=jpeg(limits.albumImageChars);assert.equal((await prepareImage(input,{maxEdge:1600,maxLength:limits.albumImageChars})).length,limits.albumImageChars);
 output+='A';await assert.rejects(prepareImage(input,{maxLength:limits.albumImageChars}),/图片仍太大/);
 await assert.rejects(prepareImage({type:'image/svg+xml',size:100}),/JPG/);
});

test('server accepts enlarged chat, album and avatar images and rejects limit plus one',()=>{
 const chat=jpeg(limits.chatImageChars);assert.equal(validateAttachment({kind:'image',image:chat}).image.length,limits.chatImageChars);
 assert.throws(()=>validateAttachment({kind:'image',image:chat+'A'}),/聊天图片/);
 const photo=jpeg(limits.albumImageChars);assert.equal(validateEntry('photo',{image:photo,title:'Fixture',text:''}).image.length,limits.albumImageChars);
 assert.throws(()=>validateEntry('photo',{image:photo+'A',title:'Fixture',text:''}));
 const mode={id:'mode-1',revision:0,name:'Fixture',prompt:'',avatar:jpeg(limits.avatarChars)};
 assert.equal(validateMode(mode).avatar.length,limits.avatarChars);assert.throws(()=>validateMode({...mode,avatar:mode.avatar+'A'}),/头像/);
 assert.throws(()=>validateAttachment({kind:'image',image:'data:image/jpeg;base64,QUJD'}),/聊天图片/);
});

test('text files and pasted-file payloads accept 60,000 characters without truncating or accepting malformed text',async t=>{
 const read=await chatFileReader();browserImages(t);
 const text='字'.repeat(limits.textFileChars),bytes=Buffer.from(text);
 const input={name:'fixture.txt',type:'text/plain',size:bytes.length,arrayBuffer:async()=>bytes};
 assert.equal((await read(input)).text,text);assert.equal(validateAttachment({kind:'text',name:'fixture.txt',text}).text,text);
 await assert.rejects(read({...input,size:limits.textFileBytes+1}),/60000|60,000/);
 await assert.rejects(read({...input,arrayBuffer:async()=>Buffer.from(text+'字')}),/60000|60,000/);
 assert.throws(()=>validateAttachment({kind:'text',name:'fixture.txt',text:text+'字'}),/60000|60,000/);
 await assert.rejects(read({...input,arrayBuffer:async()=>Buffer.from([0xff])}));
 assert.throws(()=>validateAttachment({kind:'text',name:'fixture.txt',text:'hello\u0000world'}));
});

test('browser PDF and Office guards accept 40 MiB and reject one byte more before reading or sending',async t=>{
 const read=await chatFileReader();browserImages(t);
 let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(JSON.stringify({kind:'text',name:'fixture.docx',text:'LOCAL_PARSE'}),{headers:{'content-type':'application/json'}});});
 const base={size:limits.binaryFileBytes,type:'application/pdf',fixtureData:'data:application/pdf;base64,JVBERi0xLjQ='};
 assert.equal((await read({...base,name:'fixture.pdf'})).kind,'pdf');
 await assert.rejects(read({...base,name:'fixture.pdf',size:limits.binaryFileBytes+1}),/40 MB/);
 assert.equal((await read({...base,name:'fixture.docx'})).text,'LOCAL_PARSE');assert.equal(calls,1);
 await assert.rejects(read({...base,name:'fixture.docx',size:limits.binaryFileBytes+1}),/40 MB/);assert.equal(calls,1);
 await assert.rejects(prepareVideo({name:'fixture.mp4',size:limits.videoFileBytes+1}),/40 MB/);
});

test('PDF and video accept the exact 40 MiB binary boundary, reject plus one, and retain container and sampling checks',()=>{
 const bytes=videoBytes(limits.binaryFileBytes+1);
 bytes.write('%PDF-1.4\n',0);const validPdf=bytes.subarray(0,limits.binaryFileBytes).toString('base64');
 assert.equal(validateAttachment(pdf(validPdf)).data.length,limits.binaryBase64Chars);
 assert.throws(()=>validateAttachment(pdf(bytes.toString('base64'))),/40 MB/);
 bytes.fill(0,0,12);bytes.writeUInt32BE(24);bytes.write('ftypisom',4);
 const validVideo=video(bytes.subarray(0,limits.videoFileBytes).toString('base64'));
 assert.equal(validateAttachment(validVideo).data.length,limits.binaryBase64Chars);
 assert.throws(()=>validateAttachment(video(bytes.toString('base64'))),/40 MB/);
 assert.throws(()=>validateAttachment({...validVideo,duration:301}),/5 分钟/);
 assert.throws(()=>validateAttachment({...validVideo,frames:Array(9).fill({time:1,image:tinyImage})}),/1–8/);
 assert.throws(()=>validateAttachment({...validVideo,data:Buffer.alloc(24).toString('base64')}),/格式/);
});

test('whole attachment bundle accepts exactly 60 MB and rejects one byte over without relaxing count limits',()=>{
 const items=[pdf(''),{...pdf(''),name:'second.pdf'}],overhead=Buffer.byteLength(JSON.stringify(items));
 items[0].data=encodedPdf(30000000);items[1].data=encodedPdf(limits.bundleBytes-overhead-items[0].data.length);
 assert.equal(Buffer.byteLength(JSON.stringify(items)),limits.bundleBytes);
 assert.equal(validateAttachment({kind:'bundle',items}).items.length,2);
 items[1].data+='A';assert.throws(()=>validateAttachment({kind:'bundle',items}),/60 MB/);
 assert.throws(()=>validateAttachment({kind:'bundle',items:Array.from({length:11},()=>({kind:'image',image:tinyImage}))}),/最多/);
});

test('isolated HTTP serves the shared module and saves chat/edit payloads over old 31 MB cap with exactly one mock generation',async t=>{
 const store=openStore(':memory:');store.updatePreferences({model:'fixture',proactive:false,eveningWritingEnabled:false,spaceReviewConversation:'disabled'});store.memory.enable('main',false);store.statistics.enable('main',false);
 let calls=0;const app=createApp({store,apiKey:'fixture-no-network',model:'fixture',provider:async()=>{calls++;return {text:'FIXTURE_REPLY',model:'fixture',reason:'end_turn'};}});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{app.closeAllConnections();await new Promise(resolve=>app.close(resolve));store.close();});
 const base='http://127.0.0.1:'+app.address().port,csrf=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;
 const module=await fetch(base+'/upload-limits.js');assert.equal(module.status,200);assert.match(await module.text(),/export const uploadLimits/);assert.equal(calls,0);
 const post=(path,input)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(input)});
 const bytes=Buffer.alloc(24*MiB);bytes.write('%PDF-1.4\n');const attachment=pdf(bytes.toString('base64')),id=randomUUID();
 const input={id,conversation:'main',text:'',attachment:[attachment]};assert.ok(Buffer.byteLength(JSON.stringify(input))>31000000);
 let response=await post('/api/chat',input);assert.equal(response.status,200);const events=(await response.text()).trim().split('\n').map(JSON.parse);assert.equal(events.at(-1).type,'done');assert.equal(calls,1);
 let saved=store.get(id);assert.equal(JSON.parse(saved.attachment_json).items[0].data.length,attachment.data.length);
 const edited={id,conversation:'main',role:'assistant',action:'edit',revision:saved.revision,text:'EDITED_REPLY',attachments:[attachment]};assert.ok(Buffer.byteLength(JSON.stringify(edited))>31000000);
 response=await post('/api/messages',edited);assert.equal(response.status,200);await response.arrayBuffer();saved=store.get(id);
 assert.equal(JSON.parse(saved.assistant_attachment_json).items[0].data.length,attachment.data.length);assert.equal(calls,1);
 const avatar=jpeg(limits.avatarChars);response=await post('/api/settings',{userAvatar:avatar,companionAvatar:avatar});assert.equal(response.status,200);await response.arrayBuffer();
 response=await post('/api/settings',{userAvatar:avatar+'A'});assert.equal(response.status,400);await response.arrayBuffer();assert.equal(calls,1);
});
