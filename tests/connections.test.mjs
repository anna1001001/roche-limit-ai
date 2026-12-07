import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {connections} from '../server/connections.mjs';
import {budgetReport} from '../server/budget.mjs';
import {useCliStructuredOutput,subscriptionResultText,createSubscriptionMemoryOutput} from '../server/subscription.mjs';

test('subscription catalog waits for the selected account authorization before listing Fable',async()=>{
 let release,settled=false;
 const gate=new Promise(resolve=>release=resolve);
 const routes=connections(null,undefined,{subscription:async()=>{},auth:()=>gate});
 const pending=routes.catalog(null,'subscription').then(models=>{settled=true;return models;});
 await new Promise(resolve=>setImmediate(resolve));
 const listedEarly=settled;release();const models=await pending;
 assert.equal(listedEarly,false);assert.ok(models.some(m=>m.id==='claude-fable-5-2'));
});
test('subscription memory tool serializes quotes losslessly and fails closed without submission',()=>{
 const schema={type:'object'},output={format:{type:'json_schema',schema}};
 assert.equal(createSubscriptionMemoryOutput('chat',output),null);
 const memory=createSubscriptionMemoryOutput('memory:curation',output);
 assert.equal(memory.tool.input_schema,schema);assert.throws(()=>memory.text(),/未提交/);
 assert.throws(()=>memory.submit({cards:'invalid'}),/cards/);
 const data={cards:[{body:'她说"保留原话"。\n下一行',evidence:[{source:'s1',quote:'"保留原话"'}]}]};
 assert.deepEqual(memory.submit(data),{received:true,candidates:1,persisted:false});
 assert.deepEqual(JSON.parse(memory.text()),data);assert.throws(()=>memory.submit({cards:[]}),/已经提交/);
});
test('memory consumes final CLI text rather than intermediate streamed messages',()=>{
 const result={result:'{"cards":[]}'},streamed='Planning...{"cards":[]}';
 assert.equal(subscriptionResultText('memory:curation',result,streamed),result.result);
 assert.equal(subscriptionResultText('memory:selection',result,streamed),result.result);
 assert.equal(subscriptionResultText('chat',result,streamed),streamed);
 assert.equal(subscriptionResultText('memory:curation',{},result.result),result.result);
});
test('subscription memory uses locally validated JSON without the CLI structured-output retry loop',()=>{const output={format:{type:'json_schema',schema:{type:'object'}}};assert.equal(useCliStructuredOutput('memory:curation',output),false);assert.equal(useCliStructuredOutput('memory:selection',output),false);assert.equal(useCliStructuredOutput('chat',output),true);assert.equal(useCliStructuredOutput('chat'),false);});
const model='claude-sonnet-4-6';
test('shared conversation survives connection switching; charges remain separate',async t=>{
 const store=openStore(':memory:');store.updatePreferences({connection:'api',model,persona:'Synthetic persona'});const seen=[];
 const reply=source=>async o=>{seen.push({source,...o});return{text:source,model,usage:{input_tokens:1000,output_tokens:10}};};
 const routes=connections(store,'synthetic-key',{api:reply('api'),subscription:reply('subscription'),apiModels:async()=>[{id:model,name:'Test'}],auth:()=>{}});
 const server=createApp({store,apiKey:'synthetic-key',model,provider:routes.provider,modelProvider:routes.catalog});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.closeAllConnections();server.close();store.close();});const origin=`http://127.0.0.1:${server.address().port}`;const status=await fetch(origin+'/api/status').then(r=>r.json());
 const post=(path,data)=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':status.csrfToken},body:JSON.stringify(data)});
 const send=async text=>(await (await post('/api/chat',{id:randomUUID(),text})).text()).trim().split('\n').map(JSON.parse).at(-1);
 assert.equal((await send('FIRST')).type,'done');assert.equal((await post('/api/settings',{connection:'subscription',model})).status,200);assert.equal((await send('SECOND')).type,'done');
 assert.deepEqual(seen.map(x=>x.source),['api','subscription']);assert.equal(seen[1].messages.length,3);assert.match(JSON.stringify(seen[1].messages),/FIRST/);assert.doesNotMatch(seen[1].system,/Synthetic persona/);
 assert.equal(store.page().turns.length,2);assert.equal(store.usage().filter(r=>r.metadata.connection==='api').length,1);assert.equal(budgetReport(store).spent,.00315);
 assert.equal((await post('/api/settings',{connection:'subscription',model:'claude-fable-test'})).status,400);assert.equal(store.preferences().model,model);
 const usage=await fetch(origin+'/api/usage').then(r=>r.json());assert.equal(usage.recent.length,1);assert.equal(usage.recent[0].metadata.connection,'api');
});
test('subscription failure never falls back to API',async()=>{
 let apiCalls=0;const r=connections(null,'synthetic',{api:async()=>apiCalls++,subscription:async()=>{throw Error('quota');}});
 await assert.rejects(r.provider({connection:'subscription'}),/quota/);assert.equal(apiCalls,0);
 await assert.rejects(r.provider({connection:'invalid'}));assert.equal(apiCalls,0);
});
test('API absent fails closed, subscription still available',async()=>{
 const r=connections(null,undefined,{subscription:async()=>({text:'ok'}),auth:()=>{}});
 assert.equal((await r.provider({connection:'subscription'})).text,'ok');await assert.rejects(r.catalog(null,'api'));await assert.rejects(r.provider({connection:'api'}));
});
