import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { openStore } from '../server/store.mjs';
import { createApp } from '../server/app.mjs';
import { streamReply } from '../server/anthropic.mjs';
import { executeTool,converse,systemPrompt,toolDefinitions } from '../server/space.mjs';
import { createProactive } from '../server/proactive.mjs';

async function fixture(t,provider) {
  const store = openStore(':memory:'); const server = createApp({ store,apiKey:'test-key',model:'test',provider });
  server.listen(0,'127.0.0.1'); await once(server,'listening'); const origin = `http://127.0.0.1:${server.address().port}`;
  const { csrfToken } = await fetch(origin+'/api/status').then(r => r.json());
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); store.close(); });
  const post = (path,data) => fetch(origin+path,{ method:'POST',headers:{ 'content-type':'application/json','x-csrf-token':csrfToken },body:JSON.stringify(data) });
  return { store,origin,post,chat:async (text,conversation = 'main') => { const res = await post('/api/chat',{ id:randomUUID(),text,conversation }); return res.text(); } };
}

test('isolated histories stay Persona-free until a heart mode is selected and never receive unassigned legacy memory',async t => {
  let received;
  const f = await fixture(t,async args => { received = args; return { text:'答复',model:'test' }; });
  const second = f.store.newConversation('独立对话');
  f.store.putEntry('memory',{ title:'认可',text:'SHARED_CANON',source:'用户',type:'card',status:'approved' });
  f.store.putEntry('memory',{ title:'草稿',text:'DRAFT_NOISE',source:'用户',type:'card',status:'draft' });
  f.store.putEntry('diary',{ title:'日记',text:'DIARY_PRIVATE',author:'claude' });
  f.store.updatePreferences({persona:'PERSONA_SETTING'});
  await f.chat('FIRST_WINDOW_SECRET');
  await f.chat('SECOND_WINDOW_TEXT',second.id);
  assert.equal(received.messages.length,1); assert.ok(!JSON.stringify(received).includes('FIRST_WINDOW_SECRET'));
  assert.ok(!JSON.stringify(received).includes('SHARED_CANON')); assert.ok(!received.system.includes('PERSONA_SETTING'));
  assert.ok(!received.system.includes('DRAFT_NOISE')); assert.ok(!received.system.includes('DIARY_PRIVATE'));
  const firstId = f.store.latest().id;
  assert.equal((await f.post('/api/chat',{ id:firstId,conversation:second.id })).status,404);
  await f.post('/api/settings',{ timestamps:true }); await f.chat('ON',second.id);
  assert.ok(received.messages[0].content.includes('[消息时间 ')); assert.ok(!received.messages[1].content.includes('[消息时间 ')); assert.ok(received.messages[0].content.includes('随后回复的记录时间'));
  await f.post('/api/settings',{ timestamps:false }); await f.chat('OFF',second.id);
  assert.ok(!JSON.stringify(received.messages).includes('[消息时间 ')); assert.ok(!received.system.includes('当前时间：'));
  const history = await fetch(f.origin+`/api/messages?conversation=${second.id}`).then(r => r.json());
  assert.equal(history.turns.length,3); assert.ok(history.turns.every(r => r.conversation_id === second.id));
});

test('calendar write is user-only, entry validation rejects invalid dates, memory versions require current revision',async t => {
  const f = await fixture(t,async () => ({ text:'unused',model:'test' }));
  assert.equal((await f.post('/api/entries',{ kind:'calendar',data:{ date:'2026-02-30',type:'period',text:'' } })).status,400);
  const calendar = await (await f.post('/api/entries',{ kind:'calendar',data:{ date:'2026-09-13',type:'todo',text:'散步' } })).json();
  assert.equal(executeTool(f.store,'read_calendar',{ from:'2026-09-01',to:'2026-09-30' })[0].text,'散步');
  assert.throws(() => executeTool(f.store,'write_calendar',{ id:calendar.id,text:'改掉' }),/没有授权/);
  assert.throws(() => executeTool(f.store,'read_calendar',{ from:'2026-01-01',to:'2026-12-31' }),/93/);
  assert.equal(f.store.entry(calendar.id).data.text,'散步');
  assert.ok(!toolDefinitions().some(t => /calendar/.test(t.name) && t.name !== 'read_calendar'));
  const data = { title:'记忆',text:'原版',type:'core',source:'我确认',status:'approved' };
  const entry = await (await f.post('/api/entries',{ kind:'memory',data })).json();
  assert.equal((await f.post('/api/entries',{ kind:'memory',id:entry.id,revision:1,data:{ ...data,text:'新版',status:'draft' } })).status,200);
  assert.equal((await f.post('/api/entries',{ kind:'memory',id:entry.id,revision:1,data })).status,409);
  assert.equal(f.store.versions(entry.id)[0].data.text,'原版');
  assert.ok(!systemPrompt(f.store,f.store.preferences()).includes('原版'));
  assert.ok(!systemPrompt(f.store,f.store.preferences()).includes('新版'));
});

test('editing and regeneration truncate the old branch; ordinary deletion stays local',async t => {
  let calls = 0,received;
  const f = await fixture(t,async args => { received = args.messages; calls++; return { text:`REPLY_${calls}`,model:'test' }; });
  await f.chat('ORIGINAL_USER'); const first = f.store.latest();
  await f.chat('KEEP_LATER_USER'); const later = f.store.latest();
  const edit = { id:first.id,conversation:'main',role:'user',action:'edit',text:'REPLACED_USER',revision:first.revision };
  assert.equal((await f.post('/api/messages',edit)).status,200);
  assert.equal(f.store.get(first.id).user_text,'REPLACED_USER'); assert.equal(f.store.get(later.id),undefined); assert.equal(f.store.get(first.id).assistant_text,'');
  assert.equal((await f.post('/api/messages',edit)).status,409);
  await f.chat('CHECK_CONTEXT');
  assert.ok(!JSON.stringify(received).includes('ORIGINAL_USER')); assert.ok(JSON.stringify(received).includes('REPLACED_USER')); assert.ok(!JSON.stringify(received).includes('KEEP_LATER_USER'));
  const before = f.store.get(first.id);
  const regenerated = await f.post('/api/chat',{ id:first.id,conversation:'main',regenerate:true,revision:before.revision }); await regenerated.text();
  assert.equal(f.store.get(first.id).assistant_text,'REPLY_4'); assert.equal(f.store.latest().user_text,'REPLACED_USER'); assert.ok(!JSON.stringify(received).includes('CHECK_CONTEXT'));
  assert.ok(!JSON.stringify(received).includes('KEEP_LATER_USER')); assert.ok(!JSON.stringify(received).includes('REPLY_1'));
  assert.equal((await f.post('/api/chat',{ id:first.id,conversation:'main',regenerate:true,revision:before.revision })).status,409);
  assert.equal(calls,4);
  let current = f.store.get(first.id);
  assert.equal((await f.post('/api/messages',{ id:first.id,conversation:'main',role:'assistant',action:'delete',revision:current.revision })).status,200);
  current = f.store.get(first.id); assert.equal(current.assistant_text,''); assert.equal(current.user_text,'REPLACED_USER');
  await f.chat('AFTER_DELETE'); assert.ok(!JSON.stringify(received).includes('REPLY_4')); assert.ok(JSON.stringify(received).includes('REPLACED_USER'));
  await f.post('/api/messages',{ id:first.id,conversation:'main',role:'user',action:'delete',revision:current.revision });
  assert.ok(!f.store.page().turns.some(t => t.id === first.id));
  await f.chat('BOTH_REMOVED'); assert.ok(!JSON.stringify(received).includes('REPLACED_USER')); assert.ok(!JSON.stringify(received).includes('CHECK_CONTEXT'));
});

test('assistant replies can be corrected in place and selected text can be saved as revision-bound memory',async t=>{
  let calls=0,received;
  const f=await fixture(t,async args=>{if(args.purpose==='memory:selection')return{text:JSON.stringify({cards:[{kind:'detail',title:'值得记住',body:'这是一件值得长期记住的事。',key:'manual.worth-remembering',character_identity:false,uncertain:false,retrospective:false,evidence:[{source:'s1',quote:'值得记住的话'}]}]}),model:'test'};calls++;received=args.messages;return{text:calls===1?'原回复里有一段值得记住的话':'后续回复',model:'test'};});f.store.updatePreferences({model:'test',connection:'api'});
  await f.chat('第一条');const first=f.store.latest();
  let saved=await f.post('/api/story-memory',{conversation:'main',action:'capture-selection',turnId:first.id,role:'assistant',text:'值得记住的话'});
  const savedBody=await saved.json();assert.equal(saved.status,200,savedBody.error);const card=savedBody.result;assert.equal(card.status,'active');assert.equal(card.body,'这是一件值得长期记住的事。');
  await f.chat('将被作废的下文');const later=f.store.latest();
  const edited=await f.post('/api/messages',{conversation:'main',id:first.id,role:'assistant',action:'edit',text:'我修正后的回复',revision:first.revision});
  assert.equal(edited.status,200);assert.equal(f.store.get(first.id).assistant_text,'我修正后的回复');assert.equal(f.store.get(first.id).status,'complete');assert.equal(f.store.get(later.id),undefined);assert.equal(calls,2);
  assert.equal(f.store.memory.list('main')[0].status,'invalid');
  await f.chat('继续');assert.match(JSON.stringify(received),/我修正后的回复/);assert.doesNotMatch(JSON.stringify(received),/原回复里有一段值得记住的话|将被作废的下文/);
});

test('assistant edits are not constrained by the user composer limit',async t=>{
  const f=await fixture(t,async()=>({text:'原回复',model:'test'}));
  await f.chat('第一条');const turn=f.store.latest(),longReply='长'.repeat(20000);
  const edited=await f.post('/api/messages',{conversation:'main',id:turn.id,role:'assistant',action:'edit',text:longReply,revision:turn.revision});
  assert.equal(edited.status,200);assert.equal(f.store.get(turn.id).assistant_text.length,20000);
  const rejected=await f.post('/api/messages',{conversation:'main',id:turn.id,role:'user',action:'edit',text:'长'.repeat(8001),revision:f.store.get(turn.id).revision});
  assert.equal(rejected.status,400);assert.match((await rejected.json()).error,/8,000/);
});

test('conversation removal is recoverable, blocks model access, and disables its proactive target; home title persists',async t => {
  const f = await fixture(t,async () => ({text:'hello',model:'test'}));
  await f.chat('PRIVATE_THREAD'); const id = f.store.latest().id;
  f.store.updatePreferences({proactive:true,proactiveConversation:'main'});
  const removed = await (await f.post('/api/conversations/manage',{id:'main',action:'delete'})).json();
  assert.notEqual(removed.fallback,'main'); assert.equal(f.store.hasConversation('main'),false); assert.equal(f.store.preferences().proactive,false);
  assert.equal((await f.post('/api/chat',{id:randomUUID(),text:'cannot send',conversation:'main'})).status,400);
  assert.equal((await f.post('/api/messages',{id,conversation:'main',role:'user',action:'delete',revision:1})).status,404);
  await f.post('/api/conversations/manage',{id:'main',action:'restore'}); assert.equal(f.store.hasConversation('main'),true); assert.equal(f.store.get(id).user_text,'PRIVATE_THREAD');
  assert.equal((await f.post('/api/settings',{homeTitle:'我们的银河 💗'})).status,200); assert.equal(f.store.preferences().homeTitle,'我们的银河 💗');
  assert.equal((await f.post('/api/settings',{homeTitle:' '})).status,400);
});

test('new chat needs no name and five calendar categories remain read-only to Claude',async t => {
  const f = await fixture(t,async () => ({text:'OK',model:'test'}));
  const c = await (await f.post('/api/conversations',{})).json(); assert.equal(c.title,'新聊天');
  await f.chat('自动用这句话作为标题',c.id); assert.equal(f.store.conversations().find(v => v.id === c.id).title,'自动用这句话作为标题');
  for (const type of ['todo','period','sick','sad','special']) {
    assert.equal((await f.post('/api/entries',{kind:'calendar',data:{date:'2026-09-14',type,text:type === 'todo' ? '一个待办' : ''}})).status,200);
  }
  assert.equal(executeTool(f.store,'read_calendar',{from:'2026-09-14',to:'2026-09-14'}).length,5);
  assert.throws(() => executeTool(f.store,'write_calendar',{type:'special'}),/没有授权/);
});

test('failed regeneration keeps the selected user message without restoring the old branch',async t => {
  let fail = false,received;
  const f = await fixture(t,async args => { received = args; if (fail) throw new Error('test failure'); return {text:'OLD_REPLY',model:'test'}; });
  await f.chat('KEEP_ORIGINAL_USER'); const first = f.store.latest(); await f.chat('LATER');
  fail = true; await (await f.post('/api/chat',{id:first.id,conversation:'main',regenerate:true,revision:first.revision})).text();
  const failed = f.store.get(first.id); assert.equal(failed.assistant_text,''); assert.equal(failed.status,'failed'); assert.equal(failed.regenerating,1);
  const policy=received.messages.at(-1).content.at(-1).text.split('本轮工具权限').at(-1);
  assert.match(policy,/"readOnly":true/);assert.doesNotMatch(policy,/"write_note"/);
  const context = f.store.context({ seq:Number.MAX_SAFE_INTEGER,user_text:'NOW',conversation_id:'main' });
  assert.ok(context.some(m => m.content === 'KEEP_ORIGINAL_USER')); assert.ok(!context.some(m => m.content === 'LATER'));
  fail = false; await (await f.post('/api/chat',{id:first.id,conversation:'main',regenerate:true,revision:failed.revision})).text();
  assert.equal(f.store.get(first.id).status,'complete'); assert.equal(f.store.page().turns.length,1);
});

test('tool loop persists shared notes and output-only writings, records each billable call including failures',async () => {
  const store = openStore(':memory:'); let n = 0;
  const provider = async ({ onUsage,messages }) => {
    n++; onUsage({ input_tokens:100,output_tokens:20 },'actual-model');
    if (n === 1) return { model:'actual-model',text:'',reason:'tool_use',content:[{ type:'tool_use',id:'note1',name:'write_note',input:{ text:'留一句话',color:'mint' } },{ type:'tool_use',id:'piece1',name:'write_piece',input:{ title:'旧场景',text:'一篇随笔' } }] };
    assert.equal(messages.at(-1).content.length,2); return { text:'写好了',model:'actual-model',reason:'end_turn' };
  };
  const result = await converse({ store,provider,apiKey:'test',model:'test',settings:store.preferences(),messages:[{ role:'user',content:'写纸条和随笔' }],conversation:'main' });
  assert.equal(result.text,'写好了'); assert.equal(store.entries('note').length,1); assert.equal(store.entries('diary').length,1);
  assert.equal(store.usage().length,2); assert.ok(store.usage().every(r => r.usage.input_tokens === 100));
  await assert.rejects(converse({ store,provider:async ({ onUsage }) => { onUsage({ input_tokens:9 },'test'); throw new Error('network'); },apiKey:'test',model:'test',settings:store.preferences(),messages:[],conversation:'main' }));
  assert.equal(store.usage().filter(r => r.status === 'failed').length,1);
  assert.throws(() => executeTool(store,'write_note',{ text:'不应写入',color:'rose' },true),/没有授权/);
  store.close();
});

test('SSE usage is cumulative rather than additive and streamed tool input is reconstructed',async () => {
  let observed;
  const frames = [
    { type:'message_start',message:{ model:'test',usage:{ input_tokens:40,output_tokens:1,cache_read_input_tokens:12 } } },
    { type:'content_block_start',index:0,content_block:{ type:'tool_use',id:'call',name:'read_notes',input:{} } },
    { type:'content_block_delta',index:0,delta:{ type:'input_json_delta',partial_json:'{"query":' } },
    { type:'content_block_delta',index:0,delta:{ type:'input_json_delta',partial_json:'"你好"}' } },
    { type:'message_delta',delta:{ stop_reason:'tool_use' },usage:{ output_tokens:8 } },
    { type:'message_delta',delta:{},usage:{ output_tokens:10 } },
    { type:'message_stop' },
  ];
  const result = await streamReply({ apiKey:'test',model:'test',messages:[],onUsage:u => observed = u,request:async () => new Response(frames.map(f => `data: ${JSON.stringify(f)}\n\n`).join('')) });
  assert.equal(result.usage.output_tokens,10); assert.equal(observed.input_tokens,40); assert.equal(observed.cache_read_input_tokens,12);
  assert.deepEqual(result.content[0].input,{ query:'你好' });
});

test('proactive scheduler respects opt-in, daily caps, quiet hours, persisted restart limits and cancellation',async () => {
  const store = openStore(':memory:'); const id = randomUUID(); store.begin(id,'开始'); store.complete(id,'你好','test',null);
  let date = new Date(); date.setDate(date.getDate()+2); date.setHours(10,0,0,0);
  let count = 0;
  const scheduler = createProactive({ store,isBusy:() => false,now:() => date,random:() => 0,run:async () => { count++; return true; } });
  await scheduler.tick(); assert.equal(count,0);
  store.updatePreferences({ proactive:true }); scheduler.reset();
  date = new Date(date.getTime()+91*60000); await scheduler.tick();
  date = new Date(date.getTime()+91*60000); await scheduler.tick();
  date = new Date(date.getTime()+91*60000); await scheduler.tick(); assert.equal(count,2);
  const restarted = createProactive({ store,isBusy:() => false,now:() => date,run:async () => { count++; return true; } });
  await restarted.tick(); assert.equal(count,2);
  date.setDate(date.getDate()+1); date.setHours(23); await restarted.tick(); assert.equal(count,2);
  date.setDate(date.getDate()+1); date.setHours(10);
  let started;
  const cancelling = createProactive({ store,isBusy:() => false,now:() => date,run:async (_,signal) => { started = true; await new Promise(resolve => signal.addEventListener('abort',resolve)); return false; } });
  const pending = cancelling.tick(); assert.ok(started); store.updatePreferences({ proactive:false }); cancelling.reset(); await pending;
  const maxChecks = createProactive({ store,isBusy:() => false,now:() => date,random:() => 0,run:async () => { count++; return false; } });
  store.updatePreferences({ proactive:true }); date.setDate(date.getDate()+1); date.setHours(9); const before = count;
  for (let i = 0; i < 6; i++) { date = new Date(date.getTime()+91*60000); await maxChecks.tick(); }
  assert.equal(count-before,4); store.close();
});

test('editing an old message removes all 120 later turns across pagination, keeping other conversations',async t=>{
 const f=await fixture(t,async()=>({text:'fresh',model:'test'}));
 const first=f.store.begin(randomUUID(),'original','main');f.store.complete(first.id,'old reply','test',null);
 const later=[];for(let i=0;i<120;i++){const row=f.store.begin(randomUUID(),'later '+i,'main');f.store.complete(row.id,'old '+i,'test',null);later.push(row.id);}
 const other=f.store.newConversation('other').id,row=f.store.begin(randomUUID(),'other survives',other);f.store.complete(row.id,'other reply','test',null);
 assert.equal(f.store.page().hasMore,true);
 const current=f.store.get(first.id);const response=await f.post('/api/messages',{id:first.id,conversation:'main',role:'user',action:'edit',text:'replacement',revision:current.revision});assert.equal(response.status,200);
 assert.equal(f.store.page().turns.length,1);assert.equal(f.store.page().hasMore,false);for(const id of later)assert.equal(f.store.get(id),undefined);
 assert.equal(f.store.get(row.id).assistant_text,'other reply');assert.equal(f.store.get(first.id).assistant_text,'');
});

test('regenerating a paginated old turn truncates 120 later turns and reports the cutoff',async t=>{
 const f=await fixture(t,async()=>({text:'fresh',model:'test'}));
 const first=f.store.begin(randomUUID(),'restart here');f.store.complete(first.id,'old reply','test',null);
 const later=[];for(let i=0;i<120;i++){const row=f.store.begin(randomUUID(),'later '+i);f.store.complete(row.id,'old '+i,'test',null);later.push(row.id);}
 const other=f.store.newConversation('other').id,row=f.store.begin(randomUUID(),'other survives',other);f.store.complete(row.id,'other reply','test',null);
 const response=await f.post('/api/chat',{id:first.id,conversation:'main',regenerate:true,revision:f.store.get(first.id).revision});
 const events=(await response.text()).trim().split('\n').map(JSON.parse);assert.equal(events.find(e=>e.type==='accepted').truncateAfter,first.seq);
 assert.equal(f.store.page().turns.length,1);assert.equal(f.store.page().hasMore,false);for(const id of later)assert.equal(f.store.get(id),undefined);
 assert.equal(f.store.get(row.id).assistant_text,'other reply');assert.equal(f.store.get(first.id).assistant_text,'fresh');
});
