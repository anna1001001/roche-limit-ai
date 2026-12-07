import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApipodCredentials,checkApipodKey,apipodEndpoint,apipodModels} from '../server/apipod.mjs';
import {connections} from '../server/connections.mjs';
import {price,budgetReport} from '../server/budget.mjs';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {randomUUID} from 'node:crypto';

test('APIPod key check calls only the pinned Claude Max model without story context',async()=>{
 let observed;
 const checked=await checkApipodKey('test-apipod-key-123',{request:async(url,options)=>{
  observed={url,options,body:JSON.parse(options.body)};
  return new Response(JSON.stringify({type:'message',model:'claude-opus-5',content:[{type:'text',text:'OK'}],usage:{input_tokens:8,output_tokens:2}}),{status:200});
 }});
 assert.equal(observed.url,apipodEndpoint);
 assert.equal(observed.options.headers['x-api-key'],'test-apipod-key-123');
 assert.equal(observed.body.model,apipodModels[0].id);
 assert.deepEqual(observed.body.messages,[{role:'user',content:'Reply OK.'}]);
 assert.equal(checked.usage.input_tokens,8);
 await assert.rejects(checkApipodKey('bad-key-12345',{request:async()=>new Response('',{status:401})}),/拒绝/);
 await assert.rejects(checkApipodKey('bad-key-12345',{request:async()=>new Response('<html>ok</html>',{status:200})}),/无法识别/);
 await assert.rejects(checkApipodKey('bad-key-12345',{request:async()=>new Response('',{status:503})}),/没有可用上游/);
});

test('APIPod credentials persist locally and route only through APIPod',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-apipod-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=join(dir,'key.txt'),credentials=createApipodCredentials({initial:'',path});
 assert.equal(credentials.has(),false);
 credentials.set('test-apipod-key-123');
 assert.equal(readFileSync(path,'utf8'),'test-apipod-key-123');
 assert.equal(createApipodCredentials({initial:'',path}).get(),'test-apipod-key-123');
 let calls=0;const routes=connections(null,'official-key',{apipodCredentials:credentials,api:async options=>{calls++;return options;},subscription:async()=>{throw Error('subscription must not run');}});
 assert.deepEqual(await routes.catalog(null,'apipod'),apipodModels);
 const result=await routes.provider({connection:'apipod',model:'claude-max/claude-opus-5-5'});
 assert.equal(result.endpoint,apipodEndpoint);assert.equal(result.apiKey,'test-apipod-key-123');
 await assert.rejects(routes.provider({connection:'apipod',model:'anthropic/claude-opus-5'}),/不在当前开放列表/);
 assert.equal(calls,1);
 const missing=connections(null,'official-key',{apipodCredentials:{has:()=>false,get:()=>''},api:async()=>{calls++;}});
 await assert.rejects(missing.provider({connection:'apipod',model:apipodModels[0].id}),/未配置/);
 assert.equal(calls,1);
});

test('APIPod estimate uses its channel prices and stays separate in usage report',t=>{
 assert.ok(apipodModels.some(m=>m.id==='claude-max/claude-opus-5-5'));
 assert.equal(price({input_tokens:1e6,output_tokens:1e6,cache_read_input_tokens:1e6,cache_creation_input_tokens:2e6,cache_creation:{ephemeral_1h_input_tokens:1e6}},'claude-max/claude-opus-5-5','apipod'),11.16);
 assert.equal(price({input_tokens:1e6,output_tokens:1e6,cache_read_input_tokens:1e6},apipodModels[0].id,'apipod'),9.15);
 assert.equal(price({input_tokens:1e6,output_tokens:1e6},'claude-lite/claude-opus-4-8','apipod'),3);
 assert.equal(price({input_tokens:1e6,output_tokens:1e6},'claude-max/claude-opus-4-8','apipod'),9);
 assert.equal(price({input_tokens:1e6,output_tokens:1e6},'claude-lite/claude-fable-5','apipod'),6);
 assert.equal(price({input_tokens:1e6,output_tokens:1e6},'claude-max/claude-fable-5','apipod'),18);
 assert.equal(price({input_tokens:1e6,output_tokens:1e6},'anthropic/claude-opus-5','apipod'),null);
 const store=openStore(':memory:');t.after(()=>store.close());
 const usageId=store.startUsage(apipodModels[0].id,'chat','main',{connection:'apipod'});
 store.updateUsage(usageId,apipodModels[0].id,{input_tokens:1e6,output_tokens:1e6},'complete');
 const report=budgetReport(store);assert.equal(report.byConnection.apipod,9);assert.equal(report.byConnection.api,0);
});

test('Roche switches one conversation to APIPod while keeping its prompt and memory pipeline',async t=>{
 const store=openStore(':memory:');
 store.updatePreferences({connection:'subscription',model:'claude-opus-4-6',persona:'An independent local persona'});
 const credentials={has:()=>true,get:()=> 'test-apipod-key-123'};
 const observed=[];
 const routes=connections(store,'official-key',{apipodCredentials:credentials,api:async options=>{
  observed.push(options);
  return {text:'APIPod reply',model:'claude-opus-5',usage:{input_tokens:100,output_tokens:20}};
 },subscription:async()=>({text:'subscription reply',model:'claude-opus-4-6'}),auth:()=>{},apiModels:async()=>[]});
 const server=createApp({store,apiKey:'official-key',apipodCredentials:credentials,provider:routes.provider,modelProvider:routes.catalog});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.closeAllConnections();server.close();store.close();});
 const origin=`http://127.0.0.1:${server.address().port}`;
 const status=await fetch(origin+'/api/status').then(r=>r.json());
 const post=(path,data)=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':status.csrfToken},body:JSON.stringify(data)});
 const switched=await post('/api/settings',{connection:'apipod',model:apipodModels[0].id});
 assert.equal(switched.status,200);
 const chat=await post('/api/chat',{id:randomUUID(),text:'Test this story'});
 assert.equal(chat.status,200);await chat.text();
 assert.equal(observed.length,1);
 assert.equal(observed[0].endpoint,apipodEndpoint);
 assert.equal(observed[0].apiKey,'test-apipod-key-123');
 assert.match(observed[0].system,/Roche Limit/);
 assert.doesNotMatch(observed[0].system,/An independent local persona/);
 assert.match(observed[0].system,/没有联网搜索或网页读取工具/);
 assert.ok(observed[0].tools.some(tool=>tool.name==='recall_memory'));
 assert.ok(!observed[0].tools.some(tool=>tool.name==='web_search'||tool.name==='web_fetch'));
 assert.equal(store.usage().find(r=>r.purpose==='chat').metadata.connection,'apipod');
 assert.equal(store.page().turns.length,1);
});
