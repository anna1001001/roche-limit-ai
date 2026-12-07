import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';

const sol='gpt-6.2-sol',argon='google/gemini-4-argon',claude='claude-sonnet-4-6';
async function fixture(t,{key=true,waitForCatalog=async()=>{}}={}){
 const store=openStore(':memory:');
 store.updatePreferences({connection:'google',model:argon,memoryModel:'follow',writingModel:'follow',eveningWritingEnabled:false});
 const catalogs=[];
 const server=createApp({store,googleCredentials:{has:()=>true,get:()=>'synthetic',values:()=>['synthetic']},
  openaiCredentials:{has:()=>key,get:()=>'synthetic'},
  modelProvider:async(_,connection)=>{catalogs.push(connection);await waitForCatalog(connection);return(connection==='openai'?[sol]:[claude]).map(id=>({id,name:id}));}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>{server.closeAllConnections();server.close();store.close();});
 const origin='http://127.0.0.1:'+server.address().port;
 const status=await fetch(origin+'/api/status').then(r=>r.json());
 assert.ok(status.csrfToken,JSON.stringify(status));
 const {csrfToken}=status;
 const save=patch=>fetch(origin+'/api/settings',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify(patch)});
 return {store,save,catalogs};
}
test('fixed official memory saves against its own catalog and survives chat connection/model switches',async t=>{
 const {store,save,catalogs}=await fixture(t);
 assert.equal((await save({memoryConnection:'openai',memoryModel:sol})).status,200);
 assert.equal(store.preferences().connection,'google');
 assert.equal(store.preferences().model,argon);
 assert.ok(catalogs.includes('openai'));
 for(const patch of [{connection:'subscription',model:claude},{connection:'openai',model:sol},{connection:'google',model:argon}]){
  assert.equal((await save(patch)).status,200);
  assert.equal(store.preferences().memoryConnection,'openai');
  assert.equal(store.preferences().memoryModel,sol);
  assert.equal(store.preferences().writingModel,'follow');
 }
});
test('incompatible and incomplete fixed memory settings fail atomically',async t=>{
 const {store,save}=await fixture(t);
 for(const patch of [
  {memoryConnection:'bad',memoryModel:sol},
  {memoryConnection:'openai'},
  {memoryConnection:'openai',memoryModel:'follow'},
  {memoryConnection:'openai',memoryModel:'legacy'},
  {memoryConnection:'openai',memoryModel:argon},
  {memoryConnection:'openai',memoryModel:null}
 ]){
  const before=store.preferences();
  assert.equal((await save(patch)).status,400,JSON.stringify(patch));
  assert.deepEqual(store.preferences(),before);
 }
});
test('missing official key cannot enable fixed memory or change other settings',async t=>{
 const {store,save}=await fixture(t,{key:false}),before=store.preferences();
 assert.equal((await save({memoryConnection:'openai',memoryModel:sol,monthlyBudget:99})).status,400);
 assert.deepEqual(store.preferences(),before);
});
test('returning to follow clears incompatible fixed model and legacy follow still follows chat',async t=>{
 const {store,save}=await fixture(t);
 store.updatePreferences({memoryConnection:'openai',memoryModel:sol});
 assert.equal((await save({memoryConnection:'follow'})).status,200);
 assert.equal(store.preferences().memoryModel,'follow');
 assert.equal((await save({connection:'subscription',model:claude})).status,200);
 assert.equal(store.preferences().memoryModel,'follow');
 assert.equal((await save({memoryModel:claude})).status,200);
 assert.equal((await save({connection:'google',model:argon})).status,200);
 assert.equal(store.preferences().memoryModel,'follow');
});
test('fixed memory does not revalidate its key when changing only chat or unrelated preferences',async t=>{
 const {store,save}=await fixture(t,{key:false});
 store.updatePreferences({memoryConnection:'openai',memoryModel:sol});
 assert.equal((await save({connection:'subscription',model:claude})).status,200);
 assert.equal((await save({monthlyBudget:35})).status,200);
 assert.equal(store.preferences().memoryModel,sol);
});
test('a delayed chat switch cannot overwrite memory settings saved while its catalog was loading',async t=>{
 let release,entered;
 const waiting=new Promise(r=>{entered=r;}),hold=new Promise(r=>{release=r;});
 const {store,save}=await fixture(t,{waitForCatalog:async connection=>{if(connection==='subscription'){entered();await hold;}}});
 const switching=save({connection:'subscription',model:claude});
 await waiting;
 try{assert.equal((await save({memoryConnection:'openai',memoryModel:sol})).status,200);}
 finally{release();}
 assert.equal((await switching).status,409);
 assert.equal(store.preferences().memoryConnection,'openai');
 assert.equal(store.preferences().memoryModel,sol);
 assert.equal(store.preferences().connection,'google');
});
