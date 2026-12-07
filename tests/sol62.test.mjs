import test from 'node:test';
import assert from 'node:assert/strict';
import {listOpenaiModels, streamOpenai, normalizeOpenaiUsage} from '../server/openai.mjs';
import {price, budgetReport} from '../server/budget.mjs';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';

const model = 'gpt-6.2-sol';
const event = (type, extra = {}) => 'data: ' + JSON.stringify({type, ...extra}) + '\n\n';
const message = text => ({type:'message', role:'assistant', content:[{type:'output_text', text, annotations:[]}]});
const response = output => new Response(event('response.created') + event('response.completed', {
  response:{status:'completed', model, output, usage:{input_tokens:10, output_tokens:2}}
}));

test('Sol 6.2 catalog only offers authorized models and retains older choices', async () => {
  const models = await listOpenaiModels('synthetic', {request:async () => Response.json({
    data:[{id:'gpt-5.6-sol'}, {id:model}, {id:'unconfigured-model'}]
  })});
  assert.deepEqual(models.map(m => m.id), [model, 'gpt-5.6-sol']);
  const unavailable = await listOpenaiModels('synthetic', {request:async () => Response.json({data:[{id:'gpt-5.6-sol'}]})});
  assert.deepEqual(unavailable.map(m => m.id), ['gpt-5.6-sol']);
});

test('Sol 6.2 preserves developer instructions and encrypted tool continuation with standard caching', async () => {
  const requests = [];
  const output = [{type:'reasoning', id:'r1', summary:[], encrypted_content:'opaque'},
    {type:'function_call', call_id:'c1', name:'recall_memory', arguments:'{"query":"fixture"}'}];
  const request = async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    requests.push(JSON.parse(options.body));
    return response(requests.length === 1 ? output : [message('Ready')]);
  };
  const options = {model, apiKey:'synthetic', system:[{type:'text', text:'Fixture Persona'}, {type:'text', text:'Fixture memory'}],
    messages:[{role:'user', content:'Hello'}], tools:[{name:'recall_memory', description:'Recall', input_schema:{type:'object'}}], request};
  const first = await streamOpenai(options);
  const second = await streamOpenai({...options, messages:[...options.messages,
    {role:'assistant', content:first.content}, {role:'user', content:[{type:'tool_result', tool_use_id:'c1', content:'[]'}]}]});
  assert.equal(second.text, 'Ready');
  assert.equal(first.content[1].id, 'c1');
  for (const body of requests) {
    assert.equal(body.model, model);
    assert.deepEqual(body.reasoning, {effort:'medium'});
    assert.equal(body.instructions, undefined);
    assert.deepEqual(body.input[0], {role:'developer', content:[{type:'input_text', text:'Fixture Persona\nFixture memory'}]});
    assert.deepEqual(body.prompt_cache_options, {ttl:'30m'});
    assert.ok(body.include.includes('reasoning.encrypted_content'));
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 128000);
    assert.equal(body.temperature, undefined);
    assert.equal(body.service_tier, undefined);
  }
  assert.deepEqual(requests[1].input.slice(0, 2), requests[0].input);
  assert.deepEqual(requests[1].input.slice(2, 4), output);
  assert.equal(requests[1].input[4].call_id, 'c1');
});

test('Sol 6.2 rejects disabled reasoning before any provider request', async () => {
  let calls = 0;
  for (const effort of ['none', 'minimal', 'ultra']) {
    await assert.rejects(streamOpenai({model, reasoningEffort:effort, request:async () => {calls++; return response([message('Ready')]);}}));
  }
  assert.equal(calls, 0);
});

test('OpenAI cache reads and both write lifetimes are billed once at Sol 6.2 rates', () => {
  const usage = normalizeOpenaiUsage({input_tokens:12000, input_tokens_details:{cached_tokens:4000,
    cache_write_tokens:7000, cache_write_tokens_details:{ttl_30m_tokens:3000, ttl_12h_tokens:4000}},
    output_tokens:100, output_tokens_details:{reasoning_tokens:80}});
  assert.equal(usage.input_tokens, 1000);
  assert.equal(usage.cache_read_input_tokens, 4000);
  assert.equal(usage.cache_creation_input_tokens, 7000);
  assert.equal(usage.reasoning_tokens, 80);
  assert.ok(Math.abs(price(usage, model, 'openai') - 0.0309) < 1e-12);
  const at = new Date('2026-11-19T00:00:00Z');
  const report = u => budgetReport({preferences:()=>({}), usage:()=>[{
    id:'fixture', created_at:at.toISOString(), model, purpose:'chat', status:'complete',
    metadata:{connection:'openai'}, usage:u
  }]}, at);
  assert.ok(Math.abs(report(usage).saved - (-0.0059)) < 1e-12);
  for (const [input, expected] of [[272000, 0.555], [272001, 1.109504]]) {
    const long = normalizeOpenaiUsage({input_tokens:input, input_tokens_details:{cached_tokens:100000,
      cache_write_tokens:150000, cache_write_tokens_details:{ttl_30m_tokens:100000, ttl_12h_tokens:50000}}, output_tokens:100});
    assert.ok(Math.abs(price(long, model, 'openai') - expected) < 1e-12);
    const inputRate = input > 272000 ? 4 : 2;
    const outputCost = input > 272000 ? 0.0015 : 0.001;
    assert.ok(Math.abs(report(long).saved - (input * inputRate / 1e6 + outputCost - expected)) < 1e-12);
  }
});

test('Sol 6.2 can be saved through settings with its own effort and without modifying Persona', async t => {
  const store = openStore(':memory:');
  store.updatePreferences({connection:'subscription', model:'claude-opus-5-5', persona:'Synthetic Persona', eveningWritingEnabled:false});
  const before = store.preferences();
  const server = createApp({store, openaiCredentials:{has:()=>true, get:()=> 'synthetic'},
    modelProvider:async () => [{id:model, name:'GPT-6.2 Sol'}]});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {server.closeAllConnections(); server.close(); store.close();});
  const origin = 'http://127.0.0.1:' + server.address().port;
  const status = await fetch(origin + '/api/status').then(r => r.json());
  const save = effort => fetch(origin + '/api/settings', {method:'POST',
    headers:{'content-type':'application/json', 'x-csrf-token':status.csrfToken},
    body:JSON.stringify({connection:'openai', model, openaiEffort:effort})});
  assert.equal((await save('medium')).status, 200);
  assert.equal(store.preferences().model, model);
  assert.equal(store.preferences().openaiEfforts[model], 'medium');
  assert.equal((await save('none')).status, 400);
  assert.equal(store.preferences().openaiEfforts[model], 'medium');
  assert.equal(store.preferences().persona, before.persona);
  assert.equal(store.preferences().eveningWritingEnabled, false);
});
