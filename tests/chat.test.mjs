import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { openStore } from '../server/store.mjs';
import { createApp } from '../server/app.mjs';
import { ChatError, streamReply } from '../server/anthropic.mjs';
import { cropRect } from '../public/avatar-crop.js';

async function fixture(t, provider, modelProvider) {
  const directory = mkdtempSync(join(tmpdir(), 'roche-limit-test-'));
  const path = join(directory, 'test.sqlite');
  const store = openStore(path);
  const server = createApp({ store, apiKey: 'test-secret-never-real', model: 'test-model', provider, modelProvider });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const status = await fetch(`${origin}/api/status`).then(r => r.json());
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { store, path, origin, status, send: input => fetch(`${origin}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': status.csrfToken }, body: JSON.stringify(input),
  }) };
}
const events = async response => (await response.text()).trim().split('\n').map(JSON.parse);
test('failed streaming keeps partial text; retry archives the fragment and starts a clean response',async t=>{
 let calls=0;const f=await fixture(t,async({onDelta})=>{if(++calls===1){onDelta('已经写出的片段');throw new ChatError('fixture interruption');}onDelta('新的完整回答');return{text:'新的完整回答',model:'test-model'};});
 const id=randomUUID(),first=await events(await f.send({id,text:'test'}));assert.equal(first.at(-1).type,'failed');assert.equal(f.store.get(id).assistant_text,'已经写出的片段');
 const second=await events(await f.send({id,retry:true}));assert.equal(second[0].turn.assistant_text,'');assert.equal(f.store.get(id).assistant_text,'新的完整回答');assert.equal(f.store.exportData().replyAttempts[0].body,'已经写出的片段');
});

test('persists complete conversation, replays duplicate id without billing again, and sends bounded chronological context without timestamps', async t => {
  let count = 0, sent;
  const f = await fixture(t, async ({ messages, onDelta }) => { count++; sent = messages; onDelta('你好'); return { text: '你好', model: 'test-model', reason: 'end_turn' }; });
  const id = randomUUID();
  const first = await events(await f.send({ id, text: '这是一条测试。' }));
  assert.equal(first.at(-1).type, 'done');
  assert.equal((await (await f.send({ id, text: '这是一条测试。' })).json()).turn.status, 'complete');
  assert.equal(count, 1);
  await events(await f.send({ id: randomUUID(), text: '你记得上一句吗？' }));
  assert.deepEqual(sent.slice(0,2), [
    { role: 'user', content: '这是一条测试。' }, { role: 'assistant', content: [{type:'text',text:'你好',cache_control:{type:'ephemeral',ttl:'1h'}}] },
  ]);
  assert.equal(sent.at(-1).role,'user');
  assert.deepEqual(sent.at(-1).content[0],{type:'text',text:'你记得上一句吗？'});
  assert.equal(sent.at(-1).content.length,2);
  assert.match(sent.at(-1).content[1].text,/应用提供的本轮信息，不属于用户正文/);
  assert.match(sent.at(-1).content[1].text,/"continuation":false/);
  const persisted = openStore(f.path);
  assert.equal(persisted.page().turns.length, 2); assert.equal(persisted.get(id).assistant_text, '你好'); persisted.close();
});

test('failed replies preserve user text; retry updates the same turn and prevents duplicate concurrent calls', async t => {
  let release, attempts = 0;
  const f = await fixture(t, async () => {
    attempts++; if (attempts === 1) throw new ChatError('测试服务错误');
    await new Promise(resolve => release = resolve); return { text: '恢复成功', model: 'test-model' };
  });
  const id = randomUUID();
  assert.equal((await events(await f.send({ id, text: '保留这句话' }))).at(-1).turn.status, 'failed');
  const pendingResponse = await f.send({ id, retry: true });
  assert.equal((await f.send({ id: randomUUID(), text: '不能并发发送' })).status, 409);
  release(); assert.equal((await events(pendingResponse)).at(-1).turn.status, 'complete');
  assert.equal(f.store.page().turns.length, 1); assert.equal(f.store.get(id).user_text, '保留这句话');
});

test('protects secrets and local API from cross-site requests, invalid bodies and arbitrary file access', async t => {
  const f = await fixture(t, () => { throw new Error('must not call'); });
  assert.ok(!JSON.stringify(f.status).includes('test-secret'));
  for (const route of ['/.env', '/server/start.mjs', '/data/roche-limit.sqlite']) assert.equal((await fetch(f.origin + route)).status, 404);
  assert.equal((await fetch(f.origin + '/api/chat', { method: 'POST' })).status, 403);
  assert.equal((await fetch(f.origin + '/api/status', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const hostileHostStatus = await new Promise((resolve, reject) => {
    const req = httpRequest(f.origin + '/api/status', { headers: { host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(hostileHostStatus, 403);
  assert.equal((await f.send({ id: randomUUID(), text: 'x'.repeat(8001) })).status, 400);
});

test('history pagination and recovery preserve records; context remains bounded', () => {
  const store = openStore(':memory:');
  for (let n = 0; n < 65; n++) { const id = randomUUID(); store.begin(id, 'x'.repeat(2000)); store.complete(id, 'y'.repeat(2000), 'test', 'end_turn'); }
  const page = store.page(); assert.equal(page.turns.length, 50); assert.equal(page.hasMore, true);
  assert.equal(store.page(page.turns[0].seq).turns.length, 15);
  const current = store.begin(randomUUID(), '现在'); const context = store.context(current);
  assert.ok(store.contextInfo(current.id).contextTextTokens <= store.contextInfo(current.id).contextMaximum);
  assert.ok(context.length > 20, 'expanded default retains more than the former six large turns');
  assert.equal(context.at(-1).content, '现在'); store.close();
});

test('stream parser handles fragmented Unicode and requires a completion event', async () => {
  const encoder = new TextEncoder();
  const chunks = [
    { type: 'message_start', message: { model: 'test' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: '你好，世界。' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ];
  const response = list => {
    const bytes = encoder.encode(list.map(item => `event: ${item.type}\r\ndata: ${JSON.stringify(item)}\r\n\r\n`).join(''));
    return new Response(new ReadableStream({ start(controller) { for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3)); controller.close(); } }));
  };
  let result = '';
  assert.equal((await streamReply({ apiKey: 'test', model: 'test', messages: [], onDelta: text => result += text, request: async () => response(chunks) })).text, '你好，世界。');
  assert.equal(result, '你好，世界。');
  await assert.rejects(streamReply({ apiKey: 'test', model: 'test', messages: [], onDelta() {}, request: async () => response(chunks.slice(0, -1)) }), /完整回复/);
});

test('profile edits persist; model selection is validated and applies with nickname context to the next request', async t => {
  let received;
  const f = await fixture(t, async options => { received = options; return { text: '设置生效', model: options.model }; }, async () => [{ id: 'claude-test-a', name: 'Test A' }, { id: 'claude-test-b', name: 'Test B' }]);
  const settings = patch => fetch(f.origin + '/api/settings', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': f.status.csrfToken }, body: JSON.stringify(patch) });
  assert.equal((await settings({ model: 'not-available' })).status, 400);
  assert.equal((await settings({ userName: ' ' })).status, 400);
  assert.equal((await settings({ userAvatar: 'data:image/svg+xml,<svg onload=alert(1)>' })).status, 400);
  assert.equal((await settings({ userName: '测试昵称', companionName: '测试称呼', model: 'claude-test-b' })).status, 200);
  const saved = await fetch(f.origin + '/api/settings').then(r => r.json());
  assert.equal(saved.userName, '测试昵称'); assert.equal(saved.model, 'claude-test-b');
  const reopened = openStore(f.path); assert.equal(reopened.preferences().companionName, '测试称呼'); reopened.close();
  await events(await f.send({ id: randomUUID(), text: '测试设置' }));
  assert.equal(received.model, 'claude-test-b'); assert.ok(received.system.includes('测试昵称'));
  assert.ok(!received.system.includes('Avatar')); assert.equal(f.store.latest().model, 'claude-test-b');
  assert.equal((await fetch(f.origin + '/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
});

test('avatar crop remains square, within image bounds, and clamps zoom for portrait and landscape images', () => {
  for (const [width, height] of [[1200, 800], [800, 1200], [256, 256]]) {
    for (const zoom of [0, 1, 2.5, 4, 10]) {
      for (const [x, y] of [[-100, -100], [width / 2, height / 2], [width * 2, height * 2]]) {
        const rect = cropRect(width, height, zoom, x, y);
        assert.ok(rect.x >= 0 && rect.y >= 0);
        assert.ok(rect.x + rect.side <= width && rect.y + rect.side <= height);
        assert.equal(rect.side, Math.min(width, height) / Math.max(1, Math.min(4, zoom)));
      }
    }
  }
});

test('renaming preserves conversation data and manual titles survive message edits',async t=>{
 const f=await fixture(t,async({onDelta})=>{onDelta('reply');return{text:'reply',model:'test'};});
 const c=f.store.newConversation('新聊天'),id=randomUUID();await events(await f.send({id,text:'first message',conversation:c.id}));
 f.store.memory.put(c.id,{kind:'canon',title:'fixture',body:'fixture fact',key:'fixture'});
 const before=f.store.exportData(),revision=f.store.conversationRevision(c.id),persona=f.store.conversationPersona(c.id);
 const rename=title=>fetch(f.origin+'/api/conversations/rename',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':f.status.csrfToken},body:JSON.stringify({id:c.id,title})});
 for(const title of ['', ' '.repeat(3),'a'.repeat(61),'a\nb'])assert.equal((await rename(title)).status,400);
 assert.equal((await rename('长篇故事线')).status,200);
 const after=f.store.exportData();assert.deepEqual(after.turns,before.turns);assert.deepEqual(after.storyMemory,before.storyMemory);assert.deepEqual(after.storyStatistics,before.storyStatistics);assert.deepEqual(after.entries,before.entries);assert.deepEqual(after.preferences,before.preferences);assert.deepEqual(f.store.conversationPersona(c.id),persona);assert.equal(f.store.conversationRevision(c.id),revision);
 assert.equal(f.store.conversations().find(x=>x.id===c.id).title,'长篇故事线');
 await rename('first message');f.store.changeMessage(id,'user','edit','edited',f.store.get(id).revision);assert.equal(f.store.conversations().find(x=>x.id===c.id).title,'first message');
 await rename('新聊天');await events(await f.send({id:randomUUID(),text:'next',conversation:c.id}));assert.equal(f.store.conversations().find(x=>x.id===c.id).title,'新聊天');
 f.store.setConversationDeleted(c.id,true);assert.equal((await rename('hidden')).status,404);
});

test('purge requires confirmation and trash, removes scoped graph, preserves other stories and billing',async t=>{
 const f=await fixture(t,async({onDelta})=>{onDelta('reply');return{text:'reply',model:'test'};});
 const c=f.store.newConversation('remove fixture'),keep=f.store.newConversation('keep fixture');
 for(const conversation of [c.id,keep.id])await events(await f.send({id:randomUUID(),text:'fixture',conversation}));
 f.store.memory.reconcile(c.id);f.store.memory.put(c.id,{kind:'canon',title:'fixture',body:'fact',key:'fixture'});
 const db=new DatabaseSync(f.path);
 const source=db.prepare('SELECT id FROM story_sources WHERE conversation=? LIMIT 1').get(c.id).id;
 const card=db.prepare('SELECT id FROM story_cards WHERE conversation=? LIMIT 1').get(c.id).id;
 db.prepare('INSERT INTO story_evidence VALUES (?,?,?)').run(card,source,'fixture');
 db.prepare('INSERT INTO story_versions VALUES (?,?,?)').run(card,1,'{}');
 db.prepare('INSERT INTO story_entities VALUES (?,?,?)').run('entity',c.id,'fixture');
 db.prepare('INSERT INTO story_entity_aliases VALUES (?,?,?)').run(c.id,'fixture','entity');
 db.prepare('INSERT INTO story_card_entities VALUES (?,?)').run(card,'entity');
 db.prepare("INSERT INTO statistic_events VALUES (?,?,?,?,?,?,?,?,?,?)").run('event',c.id,'hug',source,'fixture',1,0,'',new Date().toISOString(),1);
 db.prepare('INSERT INTO statistic_links VALUES (?,?)').run('event',source);
 db.prepare('INSERT INTO statistic_decisions VALUES (?,?,?)').run('event','accepted','now');
 f.store.putEntry('diary',{title:'fixture',text:'fixture',sourceConversation:c.id});
 const billed=f.store.startUsage('test','chat',c.id,{});db.prepare("UPDATE usage_calls SET status='complete' WHERE id=?").run(billed);
 const keepBefore=db.prepare('SELECT * FROM turns WHERE conversation_id=?').all(keep.id);
 const purge=confirm=>fetch(f.origin+'/api/conversations/purge',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':f.status.csrfToken},body:JSON.stringify({id:c.id,confirm})});
 assert.equal((await purge(true)).status,404);f.store.setConversationDeleted(c.id,true);assert.equal((await purge(false)).status,400);assert.equal((await purge(true)).status,200);
 for(const table of ['story_cards','story_sources','story_entities','statistic_events','story_dirty','story_settings','statistic_state'])assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE conversation=?`).get(c.id).n,0);
 for(const table of ['story_evidence','story_versions','story_card_entities','story_entity_aliases','statistic_decisions','statistic_links'])assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
 assert.equal(db.prepare('SELECT count(*) n FROM turns WHERE conversation_id=?').get(c.id).n,0);assert.equal(db.prepare('SELECT count(*) n FROM conversations WHERE id=?').get(c.id).n,0);
 assert.deepEqual(db.prepare('SELECT * FROM turns WHERE conversation_id=?').all(keep.id),keepBefore);
 assert.equal(db.prepare('SELECT conversation_id FROM usage_calls WHERE id=?').get(billed).conversation_id,null);assert.equal(db.prepare("SELECT count(*) n FROM entries WHERE json_extract(data,'$.sourceConversation')=?").get(c.id).n,0);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);assert.equal((await purge(true)).status,404);db.close();
});

