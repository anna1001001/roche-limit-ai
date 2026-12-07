import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {openStore} from '../server/store.mjs';import {createPhone} from '../server/phone.mjs';import {runtimePrompt} from '../server/space.mjs';
const wait=async p=>{for(let n=0;n<100;n++){if(p())return;await new Promise(r=>setTimeout(r,10));}throw Error('timeout');};
test('connection greeting runs once without inventing a user utterance; goodbye stays user controlled',async t=>{
 const store=openStore(':memory:');const turn=store.begin(undefined,'他走进房间，低声说道。');store.complete(turn.id,'Claude望着窗外。','fixture',null);store.updatePreferences({model:'fixture'});const sent=[];
 const phone=createPhone({store,ready:()=>true,settings:()=>store.preferences(),credentials:()=>({key:'fake',voice:'fixture'}),provider:async a=>{sent.push(a);return {text:sent.length===1?'喂？':'好，拜拜。',reason:'end_turn'};},request:async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'audio/mpeg'}})});
 t.after(()=>{phone.close();store.close();});const c=phone.start('main');assert.equal(phone.greet(c.id).accepted,true);assert.equal(phone.greet(c.id).accepted,false);await wait(()=>!phone.read(c.id).busy);
 assert.equal(phone.read(c.id).lines.filter(l=>l.role==='user').length,0);assert.match(JSON.stringify(sent[0].system),/User还没有开口/);assert.match(JSON.stringify(sent[0].system),/绝不模仿/);
 await phone.speak(c.id,{utteranceId:randomUUID(),text:'我要挂了，拜拜'});await wait(()=>!phone.read(c.id).busy);assert.equal(phone.read(c.id).call.status,'active');assert.match(JSON.stringify(sent[1].system),/不要误当告别/);assert.equal(store.page().turns.length,1);assert.equal(store.memory.list('main').length,0);phone.end(c.id);assert.equal(phone.read(c.id).call.status,'ended');assert.throws(()=>phone.greet(c.id));
});
test('phone accounts for reported STT credits without inventing missing costs',async t=>{
 const store=openStore(':memory:');const turn=store.begin(undefined,'测试');store.complete(turn.id,'测试','fixture',null);store.updatePreferences({model:'fixture'});
 const phone=createPhone({store,ready:()=>true,settings:()=>store.preferences(),credentials:()=>({key:'fake',voice:'fixture'}),provider:async()=>({text:'收到',reason:'end_turn'}),request:async url=>url.includes('speech-to-text')?Response.json({text:'你好'},{headers:{'character-cost':'2'}}):new Response(new Uint8Array([1]),{headers:{'content-type':'audio/mpeg'}})});
 t.after(()=>{phone.close();store.close();});const c=phone.start('main');await phone.speak(c.id,{utteranceId:randomUUID(),audio:Buffer.from('fixture').toString('base64'),mime:'audio/ogg'});await wait(()=>!phone.read(c.id).busy);
 assert.equal(store.speech.report().credits,2);assert.equal(store.speech.report().unknown,1);phone.end(c.id);
});
test('phone reads story persona and memory but persists exclusively in call tables until user saves',async t=>{
 const store=openStore(':memory:');const old=store.begin(undefined,'正式故事背景');store.complete(old.id,'背景回答','fixture',null);store.memory.put('main',{kind:'event',title:'独特旧事',body:'一次重要的旅行'});store.updatePreferences({model:'fixture',connection:'api'});const before=store.page().turns.length,cards=store.memory.list('main').length;let sent,requests=0;
 const phone=createPhone({store,apiKey:'fake',ready:()=>true,settings:()=>store.preferences(),credentials:()=>({key:'fake',voice:'fixture'}),provider:async a=>{sent=a;a.onDelta('电话回复');return {text:'电话回复',reason:'end_turn',model:'fixture'};},request:async()=>{requests++;return new Response(new Uint8Array([1,2]),{headers:{'content-type':'audio/mpeg','character-cost':'3'}});}});t.after(()=>{phone.close();store.close();});
 const call=phone.start('main'),id=randomUUID();await phone.speak(call.id,{utteranceId:id,text:'电话里的私密闲聊'});await wait(()=>!phone.read(call.id).busy);assert.equal(requests,1);assert.match(JSON.stringify(sent.system),/User正在给你打电话/);assert.match(JSON.stringify(sent.system),/正式故事背景/);assert.ok(sent.tools.every(t=>['recall_memory','search_memory_source','get_story_timeline'].includes(t.name)));assert.equal(store.page().turns.length,before);assert.equal(store.memory.list('main').length,cards);
 await phone.speak(call.id,{utteranceId:id,text:'重复'});assert.equal(requests,1);phone.end(call.id);assert.equal(phone.read(call.id).lines.filter(l=>l.role==='user').length,1);const runtime=runtimePrompt(store,{conversation:'main',purpose:'chat'});assert.match(runtime,/系统通话状态/);assert.ok(!runtime.includes('电话里的私密闲聊'));
 const saved=await phone.save(call.id,{lineIds:[id],title:'用户确认事项',body:'用户确认保存的事实'});assert.ok(saved.id);assert.equal(store.memory.list('main').length,cards+1);await assert.rejects(phone.save(call.id,{lineIds:[randomUUID()],title:'bad',body:'bad'}));
 const next=phone.start('main');assert.equal(phone.read(next.id).lines.length,0);phone.end(next.id);
});
test('phone never executes hallucinated write tools',async t=>{
 const store=openStore(':memory:');const turn=store.begin(undefined,'背景');store.complete(turn.id,'背景','fixture',null);store.updatePreferences({model:'fixture'});let rounds=0;const phone=createPhone({store,ready:()=>true,settings:()=>store.preferences(),credentials:()=>({key:'fake',voice:'fixture'}),provider:async()=>++rounds===1?{content:[{type:'tool_use',id:'bad',name:'write_note',input:{text:'不得保存'}}],reason:'tool_use'}:{text:'好了',reason:'end_turn'},request:async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'audio/mpeg'}})});t.after(()=>{phone.close();store.close();});const c=phone.start('main');await phone.speak(c.id,{utteranceId:randomUUID(),text:'你好'});await wait(()=>!phone.read(c.id).busy);assert.equal(store.entries('note').length,0);phone.end(c.id);
});
import {createApp} from '../server/app.mjs';
test('phone HTTP requires CSRF and read-only archive endpoints never generate',async t=>{
 const store=openStore(':memory:');store.updatePreferences({eveningWritingEnabled:false,spaceReviewEnabled:false});let calls=0;const app=createApp({store,provider:async()=>{calls++;throw Error('unexpected');}});await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(async()=>{await new Promise(r=>app.close(r));store.close();});const base='http://127.0.0.1:'+app.address().port;
 assert.equal((await fetch(base+'/api/phone',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'start',conversation:'main'})})).status,403);
 assert.equal((await fetch(base+'/api/phone?conversation=main',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
 const data=await fetch(base+'/api/phone?conversation=main').then(r=>r.json());assert.equal(data.calls.length,0);assert.equal(calls,0);assert.equal((await fetch(base+'/phone.js')).status,200);
});
test('hangup preserves partial assistant text and blocks subsequent speech',async t=>{
 const store=openStore(':memory:');const turn=store.begin(undefined,'背景');store.complete(turn.id,'背景','fixture',null);store.updatePreferences({model:'fixture'});let began=false;const phone=createPhone({store,ready:()=>true,settings:()=>store.preferences(),credentials:()=>({key:'fake',voice:'fixture'}),provider:async a=>{a.onDelta('部分回复');began=true;await new Promise((_,reject)=>a.signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true}));}});t.after(()=>{phone.close();store.close();});const c=phone.start('main');await phone.speak(c.id,{utteranceId:randomUUID(),text:'你好'});await wait(()=>began);phone.end(c.id,'interrupted');await wait(()=>!phone.read(c.id).busy);assert.equal(phone.read(c.id).call.status,'interrupted');assert.ok(phone.read(c.id).lines.some(l=>l.text==='部分回复'&&l.status==='interrupted'));await assert.rejects(phone.speak(c.id,{utteranceId:randomUUID(),text:'结束后'}));
});

test('expressive phone guidance matches the chosen speech model and tags reach speech synthesis intact',async t=>{
 for(const model of ['eleven_v4','eleven_v3','eleven_multilingual_v2']){
  const store=openStore(':memory:');const turn=store.begin(undefined,'电话测试背景');store.complete(turn.id,'合成回复','fixture',null);store.updatePreferences({model:'fixture',speech:{model,stability:0.5,similarity:0.75}});
  let system,tts;const words=model==='eleven_multilingual_v2'?'嗯，慢慢说，我在听。':'[chuckles] 嗯？[softly] 慢慢说，我在听。';
  const phone=createPhone({store,ready:()=>true,settings:()=>store.preferences(),credentials:()=>({key:'fixture',voice:'fixture'}),provider:async a=>{system=JSON.stringify(a.system);return {text:words,reason:'end_turn'};},request:async(url,init)=>{tts=JSON.parse(init.body);return new Response(new Uint8Array([1]),{headers:{'content-type':'audio/mpeg'}});}});
  try{const call=phone.start('main');phone.greet(call.id);await wait(()=>!phone.read(call.id).busy);
   assert.equal(tts.model_id,model);assert.equal(tts.text,words);assert.match(system,/自然的口语反应和语气词/);
   if(model==='eleven_multilingual_v2'){assert.match(system,/不支持方括号声音标签/);assert.ok(!system.includes('[chuckles]'));}
   else{assert.match(system,/丰富的声音表现/);assert.ok(system.includes('[chuckles]'));}
   assert.equal(store.page().turns.length,1);assert.equal(store.memory.list('main').length,0);
  }finally{phone.close();store.close();}
 }
});
