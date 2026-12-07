import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createSubscriptionHealth,subscriptionAuthError,subscriptionAuthCode} from '../server/subscription-health.mjs';
import {ensureClaudeOauth} from '../server/claude-oauth.mjs';
import {subscriptionAlertView} from '../public/subscription-alert.js';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {runtimePrompt,systemPrompt} from '../server/space.mjs';

async function fixture(t,patch={}){
 const dir=await mkdtemp(join(tmpdir(),'roche-auth-health-')),path=join(dir,'credentials.json'),statePath=join(dir,'state.json'),time={value:1792526400000};
 const oauth={accessToken:'private-fixture-access',refreshToken:'private-fixture-refresh',expiresAt:time.value+3600000,refreshTokenExpiresAt:time.value+86400000,...patch};
 const save=async changes=>{Object.assign(oauth,changes);await writeFile(path,JSON.stringify({claudeAiOauth:oauth}));};await save({});
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const options={credentialsPath:path,statePath,now:()=>time.value},health=createSubscriptionHealth(options);
 return {dir,path,statePath,time,oauth,save,health,options,status:extra=>health.status({connection:'subscription',...extra})};
}
test('expired login is detected without a model, renewal or credential mutation; browser payload contains no credentials',async t=>{
 const f=await fixture(t,{expiresAt:1,refreshTokenExpiresAt:1}),before=await readFile(f.path,'utf8'),s=await f.status();
 assert.equal(s.requiresLogin,true);assert.equal(s.active,true);assert.equal(s.state,'login_required');assert.equal((await readFile(f.path,'utf8')),before);
 const payload=JSON.stringify(s);for(const forbidden of ['private-fixture-access','private-fixture-refresh',f.path,'version','accessToken','refreshToken'])assert.ok(!payload.includes(forbidden));
 assert.equal(subscriptionAlertView(s).visible,true);assert.match(subscriptionAlertView(s).description,/随笔、小纸条/);
});
test('usable access stays ready even when refresh expiry is past; ordinary renewable token expiry is not a login alarm',async t=>{
 const f=await fixture(t,{refreshTokenExpiresAt:1});assert.equal((await f.status()).state,'ready');
 await f.save({expiresAt:1,refreshTokenExpiresAt:f.time.value+86400000});const s=await f.status({force:true});assert.equal(s.state,'refreshable');assert.equal(s.requiresLogin,false);
});
test('missing, null and empty expiry metadata do not become a false epoch-expired alarm',async t=>{
 for(const expiry of [undefined,null,'',0]){const f=await fixture(t,{expiresAt:1,refreshTokenExpiresAt:expiry});assert.equal((await f.status()).requiresLogin,false);}
});
test('missing credential file requires login; malformed temporary content is unknown rather than a false confirmed expiry',async t=>{
 const f=await fixture(t);await rm(f.path);assert.equal((await f.status()).state,'login_required');await writeFile(f.path,'{');assert.equal((await f.status({force:true})).state,'unknown');
});
test('a rejected current credential is remembered across restart; touching unchanged content cannot clear it; new login clears it',async t=>{
 const f=await fixture(t),version=await f.health.checkpoint();await f.health.recordFailure(subscriptionAuthError('fixture auth failure'),{version,purpose:'writing'});
 const saved=await readFile(f.statePath,'utf8');assert.ok(!saved.includes('private-fixture'));assert.ok(!saved.includes('fixture auth failure'));
 const restarted=createSubscriptionHealth(f.options);let s=await restarted.status({connection:'subscription'});assert.equal(s.requiresLogin,true);assert.deepEqual(s.failedTasks,['writing']);
 await f.save({});assert.equal((await restarted.status({connection:'subscription',force:true})).requiresLogin,true);
 await f.save({accessToken:'new-valid-fixture-token'});s=await restarted.status({connection:'subscription',force:true});assert.equal(s.requiresLogin,false);await assert.rejects(readFile(f.statePath),{code:'ENOENT'});
});
test('an old request failing after a new login does not mark the new credential as failed',async t=>{
 const f=await fixture(t),oldVersion=await f.health.checkpoint();await f.save({accessToken:'replacement-fixture-token'});await f.health.recordFailure(subscriptionAuthError('old attempt'),{version:oldVersion,purpose:'chat'});
 assert.equal((await f.status({force:true})).requiresLogin,false);
});
test('network and quota errors do not become login expiry, even when their text contains the word login',async t=>{
 const f=await fixture(t);for(const error of [Error('network login host unreachable'),Object.assign(Error('too many requests'),{status:429}),Object.assign(Error('unauthorized API'),{status:401})])assert.equal(await f.health.recordFailure(error,{purpose:'writing'}),false);
 assert.equal((await f.status()).requiresLogin,false);
});
test('a temporary read error does not clear a remembered auth rejection; success only clears failures that predate that request',async t=>{
 const f=await fixture(t),version=await f.health.checkpoint();await f.health.recordFailure(subscriptionAuthError('fixture'),{version,purpose:'writing'});
 await writeFile(f.path,'{');assert.equal((await f.status({force:true})).requiresLogin,true);await f.save({});
 await f.health.recordSuccess({version,startedAt:f.time.value-1000});assert.equal((await f.status({force:true})).requiresLogin,true);
 await f.health.recordSuccess({version,startedAt:f.time.value+1});assert.equal((await f.status({force:true})).requiresLogin,false);
});
test('checks cache harmless reads; the user recheck immediately detects a new login without waiting for TTL',async t=>{
 const f=await fixture(t,{expiresAt:1,refreshTokenExpiresAt:1});assert.equal((await f.status()).requiresLogin,true);await f.save({expiresAt:f.time.value+3600000,refreshTokenExpiresAt:f.time.value+86400000,accessToken:'new'});
 assert.equal((await f.status()).requiresLogin,true);assert.equal((await f.status({force:true})).requiresLogin,false);
});
test('alerts apply only to the selected subscription connection; disabled writing does not claim diaries stopped',async t=>{
 const f=await fixture(t,{expiresAt:1,refreshTokenExpiresAt:1});const inactive=await f.status({connection:'apipod'});assert.equal(inactive.requiresLogin,true);assert.equal(subscriptionAlertView(inactive).visible,false);
 const selected=await f.status({writingEnabled:false});assert.equal(subscriptionAlertView(selected).visible,true);assert.ok(!subscriptionAlertView(selected).description.includes('自动随笔'));
});
test('expiry and rejected refresh receive a typed auth code; transient refresh errors keep their separate classification',async t=>{
 const f=await fixture(t,{expiresAt:1,refreshTokenExpiresAt:1});let requests=0;
 await assert.rejects(ensureClaudeOauth({credentialsPath:f.path,now:()=>f.time.value,request:async()=>{requests++;throw Error('unexpected');}}),e=>e.code===subscriptionAuthCode&&e.notBilled===true);assert.equal(requests,0);
 await f.save({refreshTokenExpiresAt:f.time.value+3600000});await assert.rejects(ensureClaudeOauth({credentialsPath:f.path,now:()=>f.time.value,request:async()=>new Response('',{status:401})}),e=>e.code===subscriptionAuthCode);
 await assert.rejects(ensureClaudeOauth({credentialsPath:f.path,now:()=>f.time.value,request:async()=>new Response('',{status:503})}),e=>e.code!==subscriptionAuthCode&&e.notBilled===true);
});
async function appFixture(t,{health,provider,writing=false,timers}={}){
 const store=openStore(':memory:');store.updatePreferences({connection:'subscription',model:'fixture',proactive:false,eveningWritingEnabled:false,spaceReviewConversation:'fixture-disabled'});store.memory.enable('main',false);store.statistics.enable('main',false);
 if(timers){t.mock.method(globalThis,'setInterval',(callback,delay)=>{const timer={callback,delay,unref(){}};timers.push(timer);return timer;});t.mock.method(globalThis,'clearInterval',()=>{});}
 let calls=0;const app=createApp({store,model:'fixture',subscriptionHealth:health,provider:async o=>{calls++;if(provider)return provider(o);throw Error('No generation is allowed');}});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(async()=>{app.closeAllConnections();await new Promise(r=>app.close(r));store.close();});
 return {store,base:'http://127.0.0.1:'+app.address().port,calls:()=>calls};
}
test('authenticated status and force recheck are read-only and free; cross-site reads are rejected; state never enters story prompts',async t=>{
 const f=await fixture(t,{expiresAt:1,refreshTokenExpiresAt:1}),app=await appFixture(t,{health:f.health});
 const snapshot=()=>createHash('sha256').update(JSON.stringify(app.store.exportData(),(key,value)=>['createdAt','exportedAt'].includes(key)?undefined:value)).digest('hex'),before=snapshot();
 const status=await fetch(app.base+'/api/status').then(r=>r.json());assert.equal(status.subscriptionHealth.requiresLogin,true);
 const s=await fetch(app.base+'/api/subscription-health?refresh=1').then(r=>r.json());assert.equal(s.requiresLogin,true);assert.ok(!JSON.stringify(s).includes('private-fixture'));
 assert.equal((await fetch(app.base+'/api/subscription-health',{headers:{'sec-fetch-site':'cross-site'}})).status,403);assert.equal(app.calls(),0);assert.equal(snapshot(),before);
 const p=app.store.preferences();assert.ok(!systemPrompt(app.store,p).includes('subscription-alert'));assert.ok(!runtimePrompt(app.store,{...p,purpose:'chat',conversation:'main'}).includes('订阅需要重新登录'));
});
test('automatic writing auth failure creates a visible persisted signal without another model request to check it',async t=>{
 const f=await fixture(t),timers=[],app=await appFixture(t,{health:f.health,timers,provider:async()=>{throw subscriptionAuthError('fixture subscription expired',{notBilled:true});}});
 await fetch(app.base+'/api/status');app.store.updateWritingSchedule('main',{enabled:true,hours:[0,6,12,18]});
 await timers.find(x=>x.delay===60000).callback();assert.equal(app.calls(),1);
 const status=await fetch(app.base+'/api/status').then(r=>r.json());assert.equal(status.subscriptionHealth.requiresLogin,true);assert.deepEqual(status.subscriptionHealth.failedTasks,['writing']);assert.equal(app.calls(),1);
 const persisted=JSON.parse(await readFile(f.statePath,'utf8'));assert.equal(persisted.format,1);
});
