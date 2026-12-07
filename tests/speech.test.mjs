import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createSpeech,validateSpeechSettings} from '../server/speech.mjs';
import {createApp} from '../server/app.mjs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {installSpeech,speechDefaults} from '../server/speech.mjs';
test('legacy schema migrates idempotently without losing audio',()=>{
 const db=new DatabaseSync(':memory:');try{
 db.exec('CREATE TABLE turns(id TEXT PRIMARY KEY); CREATE TABLE speech_clips(id TEXT PRIMARY KEY,cache_key TEXT UNIQUE,turn_id TEXT,revision INTEGER,model TEXT,chars INTEGER,created_at TEXT,credits REAL,audio BLOB);');
 db.prepare('INSERT INTO speech_clips VALUES (?,?,?,?,?,?,?,?,?)').run('old','hash','source',1,'eleven_v4',4,'2026-10-01',1,Buffer.from('old audio'));
 installSpeech(db);const store=installSpeech(db);assert.equal(store.get('old').transcript,null);assert.equal(Buffer.from(store.get('old').audio).toString(),'old audio');
 }finally{db.close();}
});
test('library recovers only hash-verified legacy text, pages without audio, and respects deleted stories',t=>{
 const {store,turn}=setup(t),speech=createSpeech({store,credentials,request:()=>{throw Error('must remain local');}});
 const text=turn.assistant_text.trim(),key=createHash('sha256').update(JSON.stringify([turn.id,turn.revision,'testVoice',speechDefaults,text,'mp3_44100_128'])).digest('hex');
 store.speech.save({id:'legacy',key,turn,model:'eleven_v4',chars:text.length,credits:3,audio:Buffer.from('audio')});
 assert.equal(speech.library().clips[0].text,text);assert.equal(store.speech.get('legacy').transcript,text);
 for(let i=0;i<31;i++)store.speech.save({id:'clip'+i,key:'other'+i,turn,model:'eleven_v4',chars:4,credits:1,audio:Buffer.from('audio')});
 const a=speech.library(),b=speech.library(a.nextOffset);assert.equal(a.clips.length,30);assert.equal(b.clips.length,2);assert.equal(b.nextOffset,null);assert.equal(new Set([...a.clips,...b.clips].map(c=>c.id)).size,32);assert.ok(a.clips.every(c=>!('audio' in c)&&!('cache_key' in c)));assert.ok(a.clips.some(c=>c.textKind==='unavailable'));assert.throws(()=>speech.library(-1));
 store.setConversationDeleted(turn.conversation_id,true);assert.equal(speech.library().clips.length,0);assert.throws(()=>speech.audio('legacy'),/删除或不可用/);store.setConversationDeleted(turn.conversation_id,false);assert.equal(speech.library().clips.length,30);
});
const credentials=()=>({key:'private-test-key',voice:'testVoice'});
const audio=()=>new Response(new Uint8Array([73,68,51,0]),{headers:{'content-type':'audio/mpeg','character-cost':'7'}});
test('user and assistant speech have separate caches, lists and deletion rules',async t=>{
 const {store,turn}=setup(t);let calls=0;const speech=createSpeech({store,credentials,request:async()=>{calls++;return audio();}}),input={turnId:turn.id,revision:turn.revision,text:'same text'};
 const a=await speech.generate(input),u=await speech.generate({...input,role:'user'});assert.notEqual(a.id,u.id);assert.equal((await speech.generate({...input,role:'user'})).cached,true);assert.equal(calls,2);assert.equal(speech.clips(turn.id,turn.revision,'user')[0].id,u.id);assert.equal(speech.clips(turn.id,turn.revision)[0].id,a.id);assert.equal(speech.library().clips.find(c=>c.id===u.id).role,'user');
 store.changeMessage(turn.id,'assistant','delete','',turn.revision);assert.deepEqual([...speech.audio(u.id)],[73,68,51,0]);assert.throws(()=>speech.audio(a.id));assert.equal(speech.library().clips.length,1);
 const current=store.get(turn.id);await speech.generate({...input,revision:current.revision,role:'user',text:'new text'});await assert.rejects(speech.generate({...input,revision:current.revision,role:'system'}));store.changeMessage(turn.id,'user','delete','',current.revision);assert.throws(()=>speech.audio(u.id));assert.equal(speech.library().clips.length,0);
});
test('account balance is sanitized, cached, shared across reads, and stale on failure',async t=>{
 const {store}=setup(t);let clock=0,calls=0,fail=false;
 const speech=createSpeech({store,credentials,now:()=>clock,request:async()=>{calls++;return fail?new Response('private',{status:403}):Response.json({character_count:20,character_limit:100,invoices:['private'],next_character_count_reset_unix:1000});}});
 const [a,b]=await Promise.all([speech.account(),speech.account()]);assert.equal(calls,1);assert.equal(a.remaining,80);assert.deepEqual(a,b);assert.ok(!JSON.stringify(a).includes('private'));await speech.account();assert.equal(calls,1);
 clock=61000;fail=true;const stale=await speech.account();assert.equal(stale.remaining,80);assert.equal(stale.stale,true);assert.match(stale.error,/权限/);
});
test('voice credits are independent of LLM ledger and cache costs zero',async t=>{
 const {store,turn}=setup(t),before=JSON.stringify(store.usage());const speech=createSpeech({store,credentials,request:async()=>audio()});
 const i={turnId:turn.id,revision:turn.revision,text:'test'};assert.equal((await speech.generate(i)).credits,7);assert.equal((await speech.generate(i)).credits,0);assert.equal(speech.usage().credits,7);assert.equal(speech.usage().calls,1);assert.equal(JSON.stringify(store.usage()),before);
});
test('missing per-call credits remain unknown rather than estimated from characters',async t=>{
 const {store,turn}=setup(t);const speech=createSpeech({store,credentials,request:async()=>new Response('audio',{headers:{'content-type':'audio/mpeg'}})});
 assert.equal((await speech.generate({turnId:turn.id,revision:turn.revision,text:'test'})).credits,null);assert.equal(speech.usage().unknown,1);
});
function setup(t){const store=openStore(':memory:');t.after(()=>store.close());const c=store.newConversation('语音隔离测试'),turn=store.begin(undefined,'合成测试',c.id);store.complete(turn.id,'合成回复','fixture',null);return {store,turn:store.get(turn.id)};}
test('speech sends only selected script, one request; cache and audio never enter chat/memory',async t=>{
 const {store,turn}=setup(t);let calls=0,body;const before=JSON.stringify(store.get(turn.id));
 const speech=createSpeech({store,credentials,request:async(url,opts)=>{calls++;assert.ok(url.startsWith('https://api.elevenlabs.io/v1/text-to-speech/testVoice?'));body=JSON.parse(opts.body);assert.equal(opts.headers['xi-api-key'],'private-test-key');return audio();}});
 const input={turnId:turn.id,revision:turn.revision,text:'[chuckles] Hello，你好。'};
 const a=await speech.generate(input),b=await speech.generate(input);assert.equal(calls,1);assert.equal(a.id,b.id);assert.equal(b.cached,true);assert.equal(body.text,input.text);assert.equal(body.model_id,'eleven_v4');assert.deepEqual(Object.keys(body).sort(),['model_id','text','voice_settings']);assert.deepEqual([...speech.audio(a.id)],[73,68,51,0]);assert.equal(JSON.stringify(store.get(turn.id)),before);assert.equal(speech.status().usage[0].calls,1);assert.ok(!JSON.stringify(speech.status()).includes('private-test-key'));
 speech.settings({model:'eleven_v4',stability:0.6,similarity:0.75});await speech.generate(input);assert.equal(calls,2);
});
test('missing credentials, invalid settings, long script, deleted story are rejected without a request',async t=>{
 const {store,turn}=setup(t);let calls=0;const speech=createSpeech({store,credentials:()=>({}),request:async()=>{calls++;return audio();}});const i={turnId:turn.id,revision:turn.revision,text:'test'};
 await assert.rejects(speech.generate(i),/配置/);await assert.rejects(speech.generate({...i,text:'字'.repeat(10001)}),/10,000/);assert.throws(()=>validateSpeechSettings({model:'eleven_v3',stability:0.2,similarity:0.7}));assert.throws(()=>validateSpeechSettings({model:'x',stability:0.5,similarity:0.7}));store.setConversationDeleted(turn.conversation_id,true);await assert.rejects(speech.generate(i),/改变或不可用/);assert.equal(calls,0);
});
test('failures do not auto-retry or expose upstream response; concurrent double clicks cannot duplicate billing',async t=>{
 const {store,turn}=setup(t);let release,calls=0;const speech=createSpeech({store,credentials,request:()=>{calls++;return new Promise(r=>release=r);}}),i={turnId:turn.id,revision:turn.revision,text:'test'};
 const pending=speech.generate(i);await assert.rejects(speech.generate(i),/正在生成/);release(new Response('secret upstream private-test-key',{status:502}));await assert.rejects(pending,/502/);assert.equal(calls,1);assert.equal(speech.status().usage[0].status,'uncertain');
});
test('saved recordings survive source edits but in-flight generation cannot attach to a new revision',async t=>{
 const {store,turn}=setup(t),speech=createSpeech({store,credentials,request:async()=>audio()}),input={turnId:turn.id,revision:turn.revision,text:'test'};
 const saved=await speech.generate(input);store.changeMessage(turn.id,'assistant','edit','修订后的合成回复',turn.revision);assert.deepEqual([...speech.audio(saved.id)],[73,68,51,0]);assert.equal(speech.library().clips[0].text,'test');
 let release;const delayed=createSpeech({store,credentials,request:()=>new Promise(r=>release=r)}),next=store.get(turn.id);
 const pending=delayed.generate({...input,revision:next.revision});store.changeMessage(turn.id,'assistant','edit','再次修订的合成回复',next.revision);release(audio());await assert.rejects(pending,/改变或不可用/);assert.equal(store.speech.summary().find(r=>r.status==='uncertain').calls,1);
});
test('HTTP endpoints protect speech actions and deleted/revised source clips',async t=>{
 const {store,turn}=setup(t);let calls=0;const server=createApp({store,speechOptions:{credentials,request:async()=>{calls++;return audio();}}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});const base='http://127.0.0.1:'+server.address().port;
 const status=await fetch(base+'/api/status').then(r=>r.json()),input={turnId:turn.id,revision:turn.revision,text:'test'};
 assert.equal((await fetch(base+'/api/speech',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)})).status,403);
 const r=await fetch(base+'/api/speech',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':status.csrfToken},body:JSON.stringify(input)});assert.equal(r.status,200);const result=await r.json();assert.equal(calls,1);
 assert.equal((await fetch(base+'/api/speech/audio/'+result.id)).status,200);
 const part=await fetch(base+'/api/speech/audio/'+result.id,{headers:{range:'bytes=1-2'}});assert.equal(part.status,206);assert.deepEqual([...new Uint8Array(await part.arrayBuffer())],[68,51]);
 assert.equal((await fetch(base+'/api/speech/audio/'+result.id,{headers:{range:'bytes=100-200'}})).status,416);
 assert.equal((await fetch(base+'/api/speech/clips?turnId='+turn.id+'&revision='+turn.revision).then(r=>r.json())).clips.length,1);
 store.setConversationDeleted(turn.conversation_id,true);assert.equal((await fetch(base+'/api/speech/audio/'+result.id)).status,400);
 store.purgeConversation(turn.conversation_id);assert.equal(store.speech.get(result.id),undefined);
});
