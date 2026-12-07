import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {budgetReport} from '../server/budget.mjs';
const model='claude-sonnet-4-6';
test('upgrade retains legacy API charges and excludes subscription estimates',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 for(const metadata of [{},{connection:'api'},{connection:'subscription'}]){const id=store.startUsage(model,'chat','main',metadata);store.updateUsage(id,model,{input_tokens:1000000,output_tokens:0},'complete');}
 assert.equal(budgetReport(store).spent,6);
 const server=createApp({store,apiKey:'fixture'});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
 const base=`http://127.0.0.1:${server.address().port}`;
 const usage=await fetch(base+'/api/usage').then(r=>r.json());assert.equal(usage.recent.length,2);
 const response=await fetch(base+'/api/subscription-usage');assert.equal(response.status,200);
 const data=await response.json();for(const row of data.rows)assert.deepEqual(Object.keys(row).sort(),['at','webCalls']);
 assert.equal((await fetch(base+'/api/subscription-usage',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
});
test('subscription status and model selection do not require an API key',async t=>{
 const store=openStore(':memory:');store.updatePreferences({model,connection:'subscription'});
 const server=createApp({store,modelProvider:async()=>[{id:model}],provider:async()=>({text:'ok'})});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();store.close();});
 const base=`http://127.0.0.1:${server.address().port}`;
 assert.equal((await fetch(base+'/api/status').then(r=>r.json())).configured,true);
 assert.equal((await fetch(base+'/api/models?connection=subscription')).status,200);
 assert.equal((await fetch(base+'/api/models?connection=api')).status,503);
});
