import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {videoSampleTimes,extraSampleTimes,videoSummary} from '../public/video-policy.js';
import {validateAttachment,attachmentBlocks,editMessageAttachments} from '../server/attachments.mjs';
import {createVideoTranscription,normalizeVideoTranscript} from '../server/video-transcription.mjs';
import {guardVideoRequest} from '../server/video-attachments.mjs';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {toMessageView,attachmentResource} from '../server/message-view.mjs';
const bytes=Buffer.alloc(48);bytes.writeUInt32BE(24);bytes.write('ftypisom',4);
function image(w=640,h=408){const b=Buffer.from([255,216,255,192,0,11,8,0,0,0,0,1,1,17,0]);b.writeUInt16BE(h,7);b.writeUInt16BE(w,9);return 'data:image/jpeg;base64,'+b.toString('base64');}
function clip(duration=12){const times=videoSampleTimes(duration),frames=[];for(let i=0;i<times.length;i+=4)frames.push({time:times[i],times:times.slice(i,i+4),width:640,height:408,image:image()});return {kind:'video',name:'fixture.mp4',mime:'video/mp4',data:bytes.toString('base64'),duration,samplingVersion:2,frames,transcript:{status:'complete',text:'合成音轨完整文字',segments:[{start:0,end:1,text:'合成音轨完整文字',speaker:'speaker_0'}]}};}
const pixels=(v)=>new Uint8ClampedArray([v,v,v,255,v,v,v,255]);
test('baseline covers every second and ending; static clips need no extras; cuts and local motion get bounded extras across the clip',()=>{
 const duration=300,baseline=videoSampleTimes(duration),staticProbes=videoSampleTimes(duration,.5).map(time=>({time,pixels:pixels(0)}));
 assert.equal(baseline.length,301);assert.equal(extraSampleTimes(duration,staticProbes).length,0);
 const changing=staticProbes.map((x,i)=>({...x,pixels:pixels(i%2?255:0)})),extra=extraSampleTimes(duration,changing);
 assert.equal(extra.length,60);assert.ok(extra.some(x=>x<30));assert.ok(extra.some(x=>x>270));assert.ok(extra.every(x=>!baseline.some(t=>Math.abs(t-x)<.1)));
 const cut=extraSampleTimes(4,[{time:0,pixels:pixels(0)},{time:.5,pixels:pixels(255)},{time:1,pixels:pixels(255)}]);assert.ok(cut.includes(.25)&&cut.includes(.5)&&cut.includes(.75));
});
test('validated four-grid samples preserve 1fps coverage, true dimensions, ordered timestamps and transcript; reject forged/missing/excessive data',()=>{
 const a=clip(300);assert.deepEqual(validateAttachment(a),a);
 const missing=structuredClone(a);missing.frames[0].times.shift();missing.frames[0].time=missing.frames[0].times[0];assert.throws(()=>validateAttachment(missing),/基准/);
 const forged=structuredClone(a);forged.frames[0].width=100;assert.throws(()=>validateAttachment(forged),/尺寸/);
 const mixed=structuredClone(a);mixed.frames[1].times[0]=1;assert.throws(()=>validateAttachment(mixed));
 const tooLong=structuredClone(a);tooLong.transcript.text='字'.repeat(24001);assert.throws(()=>validateAttachment(tooLong),/未截断/);
 const reversed=structuredClone(a);reversed.transcript.segments[0].end=301;assert.throws(()=>validateAttachment(reversed));
 assert.throws(()=>validateAttachment({kind:'bundle',items:[clip(300),clip(300)]}),/预算/);
});
test('full first delivery vs fixed historical overview retains full audio text, does not expose video bytes or create private story facts',()=>{
 const a=validateAttachment(clip(80)),raw=JSON.stringify(a),full=attachmentBlocks(raw),history=attachmentBlocks(raw,{historical:true});
 assert.equal(full.filter(x=>x.type==='image').length,21);assert.equal(history.filter(x=>x.type==='image').length,8);assert.match(history[0].text,/固定概览/);assert.match(history[0].text,/合成音轨完整文字/);assert.ok(!JSON.stringify(full).includes(a.data));
 const t={id:randomUUID(),revision:1,conversation_id:'main',attachment_json:raw};const edited=editMessageAttachments(t,'user',[{kind:'existing',key:'0'}]);assert.deepEqual(JSON.parse(edited.raw).items[0],a);
 const view=JSON.parse(toMessageView(t).attachment_json);assert.equal(view.frameCount,81);assert.equal(view.transcriptStatus,'complete');assert.ok(!JSON.stringify(view).includes(a.transcript.text));assert.match(videoSummary(view),/音轨已转写/);
});
test('context sends all current sheets then stable historical overview; source archive remains unchanged and text/persona/memory is preserved',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());s.memory.enable('main',false);
 const first=s.begin(undefined,'合成输入','main',false,'',JSON.stringify(validateAttachment(clip(80))));
 s.complete(first.id,'合成回答','fixture',null);
 // Normal attachment update path also exercises exact revision retention.
 const changed=s.changeMessage(first.id,'user','edit','合成输入',s.get(first.id).revision,undefined,[clip(80)]),raw=changed.attachment_json;
 assert.equal(s.context(s.get(first.id)).flatMap(m=>m.content||[]).filter(x=>x.type==='image').length,21);
 const next=s.begin(undefined,'下一个合成问题');assert.equal(s.context(next).flatMap(m=>m.content||[]).filter(x=>x.type==='image').length,8);
 assert.equal(s.get(first.id).attachment_json,raw);assert.equal(s.get(first.id).user_text,'合成输入');
});
test('on-demand transcript resources bind message revision, role and deletion without exposing original video or snapshots',()=>{
 const a=clip(),turn={id:randomUUID(),revision:2,conversation_id:'main',attachment_json:JSON.stringify(a),assistant_attachment_json:JSON.stringify(a)};
 const resource=attachmentResource(turn,'0',2,'user',true);assert.equal(resource.kind,'text');assert.equal(resource.body.toString(),a.transcript.text);
 assert.equal(attachmentResource(turn,'0',1,'user',true),null);assert.equal(attachmentResource({...turn,user_deleted:1},'0',2,'user',true),null);
 assert.equal(attachmentResource({...turn,assistant_deleted:1},'0',2,'assistant',true),null);assert.equal(attachmentResource(turn,'legacy',2,'user',true),null);
 assert.equal(attachmentResource(turn,'0',2,'assistant',true).body.toString(),a.transcript.text);
});
test('transcript normalization retains events, timestamps and speaker numbers, falls back to complete text if words are partial; no silent truncation',()=>{
 const value={text:'Hi (laughs)',words:[{start:0,end:.5,text:'Hi ',speaker_id:'speaker_0'},{start:.5,end:1,text:'(laughs)',type:'audio_event',speaker_id:'speaker_0'}]};
 const t=normalizeVideoTranscript(value,2);assert.equal(t.segments[0].text,value.text);
 assert.equal(normalizeVideoTranscript({...value,text:'Hi (laughs) missing extra text'},2).segments.length,0);
 assert.deepEqual(normalizeVideoTranscript({text:''},2),{status:'empty',text:'',segments:[]});
 assert.throws(()=>normalizeVideoTranscript({...value,text:'x'.repeat(24001)},2));
});
async function transcriptionFixture(t,request){const s=openStore(':memory:'),cacheDir=await mkdtemp(join(tmpdir(),'roche-video-test-'));t.after(async()=>{s.close();await rm(cacheDir,{recursive:true,force:true});});return {s,cacheDir,service:createVideoTranscription({store:s,request,cacheDir,credentials:()=>({key:'fixture-key'})})};}
const sttResponse=()=>new Response(JSON.stringify({text:'fixture speech',words:[{text:'fixture speech',start:0,end:1,speaker_id:'speaker_0'}]}),{headers:{'character-cost':'2'}});
test('transcription coalesces duplicate uploads, persists across service restart, records actual credits, never sends story or frames upstream',async t=>{
 let calls=0,release;const gate=new Promise(r=>release=r);const f=await transcriptionFixture(t,async(url,o)=>{calls++;assert.equal(url,'https://api.elevenlabs.io/v1/speech-to-text');assert.equal(o.body.get('model_id'),'scribe_v2');assert.equal(o.body.get('use_multi_channel'),null);assert.equal(o.body.get('keyterms'),null);assert.equal(o.body.get('transcript_edit'),null);assert.equal(o.body.get('timestamps_granularity'),'word');assert.deepEqual(Buffer.from(await o.body.get('file').arrayBuffer()),bytes);await gate;return sttResponse();});
 const a=f.service.transcribe(clip()),b=f.service.transcribe(clip());await new Promise(r=>setTimeout(r,25));release();const results=await Promise.all([a,b]);assert.equal(calls,1);assert.ok(results.every(r=>r.status==='complete'));
 const restarted=createVideoTranscription({store:f.s,cacheDir:f.cacheDir,credentials:()=>({key:'fixture-key'}),request:()=>{throw Error('must not bill');}});
 assert.equal((await restarted.transcribe(clip())).cached,true);assert.equal(f.s.speech.summary()[0].credits,2);
});
test('uncertain failures do not retry on reselect/restart; explicit retry permits one new attempt; missing credentials never send',async t=>{
 let calls=0;const f=await transcriptionFixture(t,async()=>{if(++calls===1)throw Error('network');return sttResponse();});
 assert.equal((await f.service.transcribe(clip())).status,'failed');assert.equal((await f.service.transcribe(clip())).status,'failed');assert.equal(calls,1);
 assert.equal((await f.service.transcribe({...clip(),retry:true})).status,'complete');assert.equal(calls,2);
 assert.equal((await createVideoTranscription({store:f.s,credentials:()=>({}),request:()=>{throw Error('no');}}).transcribe(clip())).status,'unavailable');
 assert.ok(f.s.speech.summary().some(x=>x.status==='uncertain'));
});
test('visual request guard rejects over-budget input before a paid call, and leaves unrelated chat alone',()=>{
 const prefix={type:'text',text:'[Roche 视频附件说明：test]'},img={type:'image',source:{data:image(768,816).split(',')[1]}};
 assert.throws(()=>guardVideoRequest({model:'fixture',messages:[{content:[prefix,...Array(101).fill(img)]}]}),e=>e.notBilled===true);
 assert.throws(()=>guardVideoRequest({model:'claude-opus-5-5',messages:[{content:[prefix,...Array(200).fill(img)]}]}),e=>e.notBilled===true);
 assert.doesNotThrow(()=>guardVideoRequest({model:'fixture',messages:[{content:Array(101).fill(img)}]}));
});
test('transcription endpoint enforces CSRF, cross-site and invalid-file boundaries without any upstream call',async t=>{
 let calls=0;const f=await transcriptionFixture(t,async()=>{calls++;return sttResponse();});f.s.updatePreferences({proactive:false,eveningWritingEnabled:false,spaceReviewConversation:'disabled'});f.s.memory.enable('main',false);f.s.statistics.enable('main',false);
 const app=createApp({store:f.s,speechOptions:{cacheDir:f.cacheDir,credentials:()=>({key:'fixture-key'}),request:async()=>{calls++;return sttResponse();}}});await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(async()=>{app.closeAllConnections();await new Promise(r=>app.close(r));});
 const base='http://127.0.0.1:'+app.address().port,path=base+'/api/attachments/video/transcribe',csrf=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;
 const post=(v,headers={})=>fetch(path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,...headers},body:JSON.stringify(v)});
 assert.equal((await post(clip(),{'x-csrf-token':'bad'})).status,403);assert.equal((await post(clip(),{'sec-fetch-site':'cross-site'})).status,403);assert.equal((await post({...clip(),duration:301})).status,400);assert.equal(calls,0);
 assert.equal((await post(clip())).status,200);assert.equal(calls,1);assert.equal((await fetch(base+'/video-policy.js')).status,200);
});
