import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {mkdtempSync,readFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {openStore} from '../server/store.mjs';import {openWechat} from '../server/wechat-store.mjs';import {createWechat} from '../server/wechat.mjs';import {createApp} from '../server/app.mjs';import {timeLabel} from '../public/wechat.js';
function fixture(t,provider){const store=openStore(':memory:'),db=openWechat(),source=store.newConversation('First story').id;db.set('source',source);store.updatePreferences({persona:'BASE-FIXTURE',connection:'openai',model:'gpt-fixture',timestamps:true,eveningWritingEnabled:false,spaceReviewEnabled:false});const slot=store.saveModeSlot({...store.preferences().modeSlots[4],prompt:'PERSONA-FIVE-FIXTURE'});store.selectMode(source,slot.id,0,slot.revision);const chat=createWechat({store,db,provider,settings:()=>store.preferences(),ready:()=>true,delay:60000});t.after(()=>{chat.close();db.close();store.close();});return {store,db,source,chat};}
test('wechat inherits the live source persona, uses subscription, hides transport time, cannot write the story',async t=>{
 let request;const f=fixture(t,async a=>{request=a;await assert.rejects(a.labExecute('remember',{text:'BAD'}));await assert.rejects(a.labExecute('write_note',{text:'BAD'}));return {text:'收到\n<|message_break|>\n下班说。',reason:'end_turn'};});
 f.store.memory.put(f.source,{kind:'event',title:'SOURCE-FACT',body:'SOURCE-MEMORY'});const id=randomUUID();f.chat.send({id,text:'微信自己的消息'});const timestamp=f.db.get(id).created_at;await f.chat.run();
 assert.equal(request.connection,'subscription');assert.equal(request.model,'claude-opus-5-5');assert.equal(request.personaModeId,'mode-5');const system=JSON.stringify(request.system);assert.match(system,/BASE-FIXTURE/);assert.match(system,/PERSONA-FIVE-FIXTURE/);assert.match(JSON.stringify(request.messages),/SOURCE-MEMORY/);assert.match(system,/自然连发已开启/);assert.ok(!system.includes('本次请求开始时间'));assert.ok(!JSON.stringify(request.messages).includes(timestamp));assert.ok(!request.tools.some(x=>['remember','write_note','read_calendar','write_anniversary'].includes(x.name)));assert.equal(f.store.page(undefined,f.source).turns.length,0);assert.equal(f.store.memory.list(f.source).length,1);assert.equal(f.store.entries('note').length,0);assert.equal(f.db.page().messages.length,3);
 const slot=f.store.preferences().modeSlots[4];f.store.saveModeSlot({...slot,prompt:'UPDATED-FIVE'});f.chat.send({id:randomUUID(),text:'第二句'});await f.chat.run();assert.match(JSON.stringify(request.system),/UPDATED-FIVE/);
});
test('wechat batches user bursts, retains quotes, deduplicates transport retries and keeps memory local',async t=>{
 let calls=0,request;const f=fixture(t,async a=>{calls++;request=a;const m=f.db.page().messages.find(r=>r.role==='user');await a.labExecute('remember_wechat',{text:'本窗口约定',source:m.id,evidence:m.text});return {text:'好',reason:'end_turn'};});const first=randomUUID(),second=randomUUID();f.chat.send({id:first,text:'第一条'});f.chat.send({id:second,text:'第二条',quote:first});f.chat.send({id:second,text:'重复提交'});await f.chat.run();assert.equal(calls,1);assert.equal(f.db.page().messages.length,3);assert.equal(f.db.memories().length,1);assert.equal(f.store.memory.list(f.source).length,0);assert.match(JSON.stringify(request.messages),/quote/);assert.equal(f.db.view(f.db.get(second)).quote.id,first);assert.throws(()=>f.db.remember({text:'伪造',source:first,evidence:'并不存在'}));
 f.db.editMemory(f.db.memories()[0].id,'用户修正');assert.equal(f.db.memories()[0].text,'用户修正');f.db.forget(f.db.memories()[0].id);assert.equal(f.db.memories().length,0);
});
test('wechat legacy source never follows another conversation and a removed Persona uses actual default identity',async t=>{
 const f=fixture(t,async()=>({text:'OK'}));const other=f.store.newConversation('Elsewhere').id;assert.notEqual(f.chat.state().binding.id,other);const slot=f.store.preferences().modeSlots[4];f.store.saveModeSlot({...slot,prompt:''});assert.doesNotThrow(()=>f.chat.send({id:randomUUID(),text:'x'}));assert.equal(f.chat.state().binding.personaId,null);assert.equal(f.chat.state().binding.id,f.source);
});
test('failed replies are retained, do not automatically spend again, and can be retried',async t=>{
 let n=0;const f=fixture(t,async()=>{if(++n===1)throw Error('fixture failure');return {text:'恢复回复'};});const id=randomUUID();f.chat.send({id,text:'不要丢'});await f.chat.run();assert.equal(f.db.get(id).status,'unanswered');assert.equal(n,1);f.chat.retry();await f.chat.run();assert.equal(n,2);assert.equal(f.db.get(id).status,'complete');assert.equal(f.db.page().messages.filter(r=>r.role==='user').length,1);
});
test('files are stored independently; unknown binaries are never misrepresented as read, sticker tool sends real local assets',async t=>{
 let request;const f=fixture(t,async a=>{request=a;const stickers=await a.labExecute('list_wechat_stickers',{});await a.labExecute('send_wechat_sticker',{id:stickers[0].id});await a.labExecute('send_wechat_sticker',{id:stickers[0].id});return {text:'收到文件'};});const file=await f.chat.upload({name:'report.zip',data:Buffer.from('binary fixture').toString('base64')});assert.equal(file.mime,'application/octet-stream');f.chat.send({id:randomUUID(),asset:file.id});await f.chat.run();assert.match(JSON.stringify(request.messages),/未解析/);assert.equal(f.db.page().messages.filter(r=>r.kind==='sticker').length,1);assert.equal(f.store.entries('photo').length,0);assert.ok(f.db.bytes(file.id).equals(Buffer.from('binary fixture')));
});
test('independent database survives reopen and recovers interrupted deliveries without invoking a model',()=>{
 const root=mkdtempSync(join(tmpdir(),'wechat-test-')),path=join(root,'wechat.sqlite');let db=openWechat(path);db.set('source','fixture');const m=db.add('user',{text:'保存',status:'processing'});db.remember({source:m.id,text:'独立记忆',evidence:'保存'});db.close();db=openWechat(path);assert.equal(db.config('source'),'fixture');assert.equal(db.get(m.id).status,'unanswered');assert.equal(db.memories().length,1);db.close();
});
test('wechat time labels are UI-only and account for calendar days',()=>{const now=new Date(2026,9,30,10);assert.equal(timeLabel(new Date(2026,9,30,9,5),now),'09:05');assert.equal(timeLabel(new Date(2026,9,29,22,8),now),'昨天 22:08');assert.equal(timeLabel(new Date(2026,9,20,8,0),now),'10月20日 08:00');});
test('voice decorations cannot record or call speech endpoints and only dark UI is shipped',()=>{const js=readFileSync(new URL('../public/wechat.js',import.meta.url),'utf8');assert.ok(!/getUserMedia|MediaRecorder|\/api\/speech|\/api\/phone/.test(js));assert.match(js,/wx-decoration/);assert.match(js,/transcribe:false/);const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');assert.ok(!html.includes('data-feature="anniversaries"'));assert.match(html,/data-feature="wechat"/);});
test('wechat HTTP endpoints require CSRF, never generate on GET, and arbitrary files download safely',async t=>{
 const store=openStore(':memory:'),db=openWechat();store.updatePreferences({eveningWritingEnabled:false,spaceReviewEnabled:false});let calls=0;const app=createApp({store,wechatDb:db,provider:async()=>{calls++;throw Error('unexpected');}});await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(async()=>{app.closeAllConnections();await new Promise(r=>app.close(r));store.close();});const base='http://127.0.0.1:'+app.address().port;
 assert.equal((await fetch(base+'/api/wechat',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,403);const response=await fetch(base+'/api/wechat').then(r=>r.json());assert.ok(response.binding.error);assert.equal(calls,0);const token=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;const source=store.newConversation('Legacy source').id;db.set('source',source);const asset=await fetch(base+'/api/wechat/upload',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':token},body:JSON.stringify({name:'unsafe.html',data:Buffer.from('<script>alert(1)</script>').toString('base64')})}).then(r=>r.json());const r=await fetch(base+asset.url);assert.match(r.headers.get('content-disposition'),/^attachment/);assert.equal(r.headers.get('content-type'),'application/octet-stream');assert.equal(calls,0);
});


test('messages arriving during generation are current input next round, never the previous assistant reply',async t=>{
 const {replay}=await import('../server/subscription.mjs');let release,started;const gate=new Promise(r=>release=r),start=new Promise(r=>started=r),requests=[];
 const f=fixture(t,async a=>{requests.push(a);if(requests.length===1){started();await gate;}return {text:requests.length===1?'FIRST-ASSISTANT':'SECOND-ASSISTANT'};});
 const a=randomUUID(),b=randomUUID(),c=randomUUID();f.chat.send({id:a,text:'USER-A'});const running=f.chat.run();await start;
 f.chat.send({id:b,text:'USER-B',quote:a});f.chat.send({id:c,text:'USER-C'});release();await running;
 assert.equal(requests.length,1);assert.equal(f.db.get(b).status,'queued');assert.ok(!JSON.stringify(requests[0].messages).includes('USER-B'));
 await f.chat.run();assert.equal(requests.length,2);const req=requests[1],last=req.messages.at(-1);assert.equal(last.role,'user');
 const finalText=JSON.stringify(last.content);assert.match(finalText,/USER-B/);assert.match(finalText,/USER-C/);assert.ok(!finalText.includes('FIRST-ASSISTANT'));
 assert.ok(req.messages.slice(0,-1).some(m=>m.role==='assistant'&&JSON.stringify(m.content).includes('FIRST-ASSISTANT')));
 assert.equal(JSON.stringify(req.messages).split(b).length-1,1);assert.equal(f.db.get(b).status,'complete');assert.equal(f.db.get(c).status,'complete');
 const transport=replay(req.messages,'wechat'),index=transport.findIndex(x=>x.text==='以上历史结束。以下是当前用户消息：');
 assert.match(JSON.stringify(transport.slice(index)),/USER-B/);assert.ok(!JSON.stringify(transport.slice(index)).includes('FIRST-ASSISTANT'));
 assert.throws(()=>replay([{role:'assistant',content:'WRONG'}],'wechat'),/缺少用户消息/);
 const trace=f.db.config('lastRecall');assert.deepEqual(trace.messageIds,[b,c]);assert.ok(trace.characters<=9000);assert.ok(!JSON.stringify(trace).includes('USER-'));assert.equal(f.store.page(undefined,f.source).turns.length,0);
});

test('failed overlapping batch stays manual retry and does not steal later queued messages',async t=>{
 let release,started,n=0;const gate=new Promise(r=>release=r),start=new Promise(r=>started=r);const f=fixture(t,async a=>{if(++n===1){started();await gate;throw Error('failure');}return {text:'OK'};});
 const a=randomUUID(),b=randomUUID();f.chat.send({id:a,text:'A'});const run=f.chat.run();await start;f.chat.send({id:b,text:'B'});release();await run;
 assert.equal(f.db.get(a).status,'unanswered');assert.equal(f.db.get(b).status,'queued');assert.equal(n,1);f.chat.retry();await f.chat.run();assert.equal(n,2);assert.equal(f.db.get(a).status,'complete');assert.equal(f.db.get(b).status,'complete');
});

test('wechat event continuity reserves later source evidence without story writes or exceeding budget',async t=>{
 const {livePolicy}=await import('../server/memory-policy.mjs');const {embeddingFingerprint}=await import('../server/memory-shadow.mjs');const {semanticQueryHash}=await import('../server/memory-semantic.mjs');
 const f=fixture(t,async()=>({text:'OK'})),cards=[];
 function event(title,body){const turn=f.store.begin(undefined,body,f.source);f.store.complete(turn.id,'fixture','fixture',null);const src=f.store.memory.stageSelection(f.source,{turnId:turn.id,role:'user',text:body}).source;return f.store.memory.put(f.source,{kind:'event',title,body,evidence:[{source:src.id,quote:body}]});}
 for(let i=0;i<18;i++)cards.push(event('北港项目审查初步安排'+i,'北港项目的审查还没有完成。'+('旧阶段的准备资料。'.repeat(45))+i));
 const target=event('北港项目审查完成','北港项目的审查已经完成，负责人收到正式确认邮件。');event('无关晚餐','大家约好去餐厅吃饭。');
 const before=JSON.stringify(f.store.memory.list(f.source));const q='北港项目审查怎么样了';let trace;
 const rows=f.store.memory.list(f.source);const semantic={conversation:f.source,queryHash:semanticQueryHash(q),model:'fixture',candidates:cards.map(x=>{const r=rows.find(r=>r.id===x.id);return {id:r.id,revision:r.revision,fingerprint:embeddingFingerprint(r)};})};
 const result=f.store.memory.context(f.source,q,{eventContinuity:true,recentUserText:'今晚吃饭',semantic,policy:livePolicy,record:false,onTrace:x=>trace=x});
 assert.ok(result.some(r=>r.id===target.id));assert.ok(trace.decisions.some(x=>x.id===target.id&&x.stage==='event-continuity'&&x.reason==='included'));assert.ok(trace.characters<=9000);assert.equal(JSON.stringify(f.store.memory.list(f.source)),before);
 const other=f.store.newConversation('Other').id;assert.ok(!f.store.memory.context(other,q,{eventContinuity:true,policy:livePolicy,record:false}).some(r=>r.id===target.id));
});


test('explicit mixed-language topic survives emotional prose and retrieves later evidence',async t=>{
 const {livePolicy}=await import('../server/memory-policy.mjs');const f=fixture(t,async()=>({text:'OK'}));
 const body='北港的 Audit 审查已经结束，客户收到了结果。';const turn=f.store.begin(undefined,body,f.source);f.store.complete(turn.id,'fixture','fixture',null);const src=f.store.memory.stageSelection(f.source,{turnId:turn.id,role:'user',text:body}).source;
 const fact=f.store.memory.put(f.source,{kind:'event',title:'北港审查结果',body,evidence:[{source:src.id,quote:body}]});
 for(let i=0;i<36;i++)f.store.memory.put(f.source,{kind:'detail',title:'心情难过后悔'+i,body:'这几天很难过，想你，独自回家，疲惫，后悔自己的选择。'+i});
 let trace;const q='这几天心里难过，时常后悔，独自回家，我想你，很疲惫，自己在 Audit 里面的表现不太好。';
 const result=f.store.memory.context(f.source,q,{eventContinuity:true,policy:livePolicy,record:false,onTrace:x=>trace=x});assert.ok(result.some(x=>x.id===fact.id));assert.ok(trace.decisions.some(x=>x.id===fact.id&&x.stage==='event-continuity'&&x.reason==='included'));
});
