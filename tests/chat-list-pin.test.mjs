import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';

test('pinned chats are a validated preference that never reaches the model', async t => {
 const store = openStore(':memory:'); let calls = 0;
 const server = createApp({store, apiKey: 'test-secret-never-real', model: 'test-model', provider: async () => { calls++; throw Error('no model calls'); }});
 server.listen(0, '127.0.0.1'); await once(server, 'listening');
 t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); store.close(); });
 const origin = `http://127.0.0.1:${server.address().port}`, {csrfToken} = await fetch(origin + '/api/status').then(r => r.json());
 const save = patch => fetch(origin + '/api/settings', {method: 'POST', headers: {'content-type': 'application/json', 'x-csrf-token': csrfToken}, body: JSON.stringify(patch)});
 const a = store.newConversation('合成对话甲').id, b = store.newConversation('合成对话乙').id;
 assert.equal((await save({pinnedConversations: [b, a, b]})).status, 200);
 assert.deepEqual((await fetch(origin + '/api/settings').then(r => r.json())).pinnedConversations, [b, a]);
 for (const bad of ['main', ['missing-id'], [42], Array(51).fill(a)]) assert.equal((await save({pinnedConversations: bad})).status, 400);
 store.setConversationDeleted(a, true);
 assert.equal((await save({pinnedConversations: [a]})).status, 400, 'deleted chats cannot be pinned');
 assert.equal((await save({pinnedConversations: []})).status, 200);
 assert.deepEqual(store.preferences().pinnedConversations, []);
 assert.equal(calls, 0);
});
