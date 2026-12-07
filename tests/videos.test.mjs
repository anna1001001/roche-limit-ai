import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {validateAttachment,attachmentBlocks,attachmentSize} from '../server/attachments.mjs';
import {toMessageView,attachmentResource} from '../server/message-view.mjs';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {replay} from '../server/subscription.mjs';
import {videoSampleTimes} from '../public/videos.js';
const image='data:image/jpeg;base64,/9j/AA==';
const bytes=Buffer.alloc(48);bytes.writeUInt32BE(24);bytes.write('ftypisom',4);bytes.write('ORIGINAL_VIDEO_NOT_FOR_MODEL',20);
const video=()=>({kind:'video',name:'fixture.mp4',mime:'video/mp4',duration:4,data:bytes.toString('base64'),frames:[{time:.02,image},{time:3.92,image}]});
function storeFixture(t){const s=openStore(':memory:');s.updatePreferences({model:'fixture',proactive:false,eveningWritingEnabled:false,spaceReviewConversation:'disabled'});s.memory.enable('main',false);s.statistics.enable('main',false);t.after(()=>s.close());return s;}
async function fixture(t){const store=storeFixture(t);let captured;const app=createApp({store,apiKey:'fixture',model:'fixture',provider:async a=>{captured=a.messages;return{text:'fixture reply',model:'fixture',reason:'end_turn'};}});await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(async()=>{app.closeAllConnections();await new Promise(r=>app.close(r));});const base='http://127.0.0.1:'+app.address().port,csrf=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;return {store,base,captured:()=>captured,post:(path,input)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(input)})};}
test('video validation checks container, extension, MIME, duration, ordered bounded frames and mixed bundles',()=>{
 const a=validateAttachment(video());assert.deepEqual(a,video());
 const webm=video();webm.name='recording.webm';webm.mime='video/webm';webm.data=Buffer.concat([Buffer.from([0x1a,0x45,0xdf,0xa3]),Buffer.alloc(20)]).toString('base64');assert.equal(validateAttachment(webm).mime,'video/webm');
 for(const patch of [{name:'x.html'},{mime:'text/html'},{data:Buffer.from('fake mp4 data').toString('base64')},{duration:Infinity},{duration:301},{duration:0},{frames:[]},{frames:Array(9).fill({time:1,image})},{frames:[{time:3,image},{time:2,image}]},{frames:[{time:5,image}]},{frames:[{time:1,image:'data:image/svg+xml;base64,PHN2Zz4='}]},{frames:[{time:1,image:'data:image/jpeg;base64,'+'a'.repeat(80000)}]},{data:'bad='}])assert.throws(()=>validateAttachment({...video(),...patch}));
 const bad=video();bad.data=Buffer.alloc(40*1024*1024+1).toString('base64');assert.throws(()=>validateAttachment(bad),/40 MB/);
 assert.equal(validateAttachment({kind:'bundle',items:[a,{kind:'text',name:'note.txt',text:'note'}]}).items.length,2);
});
test('model receives timestamped frames and explicit limits, never the original video; budget counts only frame payloads',()=>{
 const a=validateAttachment(video()),raw=JSON.stringify(a),blocks=attachmentBlocks(raw);
 assert.equal(blocks.filter(x=>x.type==='image').length,2);assert.match(blocks[0].text,/音轨未成功转写/);assert.match(blocks[1].text,/0.020/);assert.match(blocks[3].text,/3.920/);
 assert.ok(!JSON.stringify(blocks).includes(a.data));assert.ok(!JSON.stringify(replay([{role:'user',content:blocks}])).includes(a.data));
 const large={...a,data:'x'.repeat(20000000)};assert.equal(attachmentSize(JSON.stringify(large)),attachmentSize(raw));assert.ok(attachmentSize(raw)<2000);
});
test('sample times are bounded and monotone for very short, short and five-minute videos',()=>{
 for(const duration of [.001,.05,1,4,30,300]){const times=videoSampleTimes(duration);assert.ok(times.length>=1&&times.length<=301);assert.ok(times.every((v,i)=>v>=0&&v<=duration&&(i===0||v>times[i-1])));for(let second=0;second<duration-.1;second++)assert.ok(times.includes(second));}
 for(const duration of [0,-1,Infinity,NaN,301])assert.throws(()=>videoSampleTimes(duration));
});
test('video send, reload, ranges, HEAD, revision, story and deletion boundaries work without original data in model or list',async t=>{
 const f=await fixture(t),id=randomUUID();const sent=await f.post('/api/chat',{id,text:'',conversation:'main',attachment:[video()]});assert.equal(sent.status,200);const events=(await sent.text()).trim().split('\n').map(JSON.parse);assert.equal(events.at(-1).type,'done');
 const saved=f.store.get(id),view=toMessageView(saved),a=JSON.parse(view.attachment_json).items[0];assert.equal(a.kind,'video');assert.equal(a.bytes,bytes.length);assert.equal(a.frameCount,2);
 assert.ok(!JSON.stringify(view).includes(video().data));assert.ok(!JSON.stringify(view).includes(image));assert.ok(!JSON.stringify(f.captured()).includes(video().data));
 assert.equal(f.store.entries('photo').length,0);assert.equal(f.store.exportData().turns.find(t=>t.id===id).attachment_json,saved.attachment_json);
 const list=await fetch(f.base+'/api/messages?conversation=main').then(r=>r.json());assert.equal(JSON.parse(list.turns[0].attachment_json).items[0].url,a.url);
 const url=f.base+a.url;
 const full=await fetch(url),etag=full.headers.get('etag');assert.equal(full.status,200);assert.equal(full.headers.get('content-type'),'video/mp4');assert.equal(full.headers.get('accept-ranges'),'bytes');assert.deepEqual(Buffer.from(await full.arrayBuffer()),bytes);
 for(const [range,status,start,end]of [['bytes=0-1',206,0,1],['bytes=12-',206,12,47],['bytes=-4',206,44,47],['bytes=0-999',206,0,47],['bytes=99-',416],['bytes=-0',416],['bytes=8-3',416],['bytes=0-1,5-8',416],['bytes=-',416]]){
  const r=await fetch(url,{headers:{range}});assert.equal(r.status,status,range);if(status===206){assert.equal(r.headers.get('content-range'),'bytes '+start+'-'+end+'/48');assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes.subarray(start,end+1));}else assert.equal(r.headers.get('content-range'),'bytes */48');
 }
 const head=await fetch(url,{method:'HEAD'});assert.equal(head.status,200);assert.equal(head.headers.get('content-length'),'48');assert.equal((await head.arrayBuffer()).byteLength,0);
 assert.equal((await fetch(url,{headers:{'if-none-match':etag}})).status,304);
 assert.equal((await fetch(url,{headers:{range:'bytes=0-1','if-range':'"stale"'}})).status,200);
 assert.equal((await fetch(url,{headers:{range:'bytes=0-1','sec-fetch-site':'cross-site'}})).status,403);
 const other=f.store.newConversation('other');assert.equal((await fetch(url.replace('conversation=main','conversation='+other.id))).status,404);
 const edited=f.store.changeMessage(id,'user','edit','EDITED',saved.revision,undefined,[{kind:'existing',key:'0'}]);assert.equal((await fetch(url)).status,409);assert.ok(attachmentResource(edited,'0',edited.revision));
 const assistant=f.store.changeMessage(id,'assistant','edit','REPLY',edited.revision,undefined,[video()]);const av=JSON.parse(toMessageView(assistant).assistant_attachment_json).items[0];assert.match(av.url,/role=assistant/);
 const before=f.store.get(id);assert.throws(()=>f.store.changeMessage(id,'assistant','edit','REPLY',before.revision,undefined,[{kind:'video',...video(),url:'https://invalid/'}]));
 const removed=f.store.changeMessage(id,'user','delete',undefined,before.revision);assert.equal(toMessageView(removed).attachment_json,'');assert.equal((await fetch(url)).status,409);
});

