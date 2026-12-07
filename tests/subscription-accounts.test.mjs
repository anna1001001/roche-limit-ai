import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createSubscriptionAccounts,accountEnvironment} from '../server/subscription-accounts.mjs';
import {subscriptionUsageView} from '../server/subscription-usage-view.mjs';
import {subscriptionAlertView} from '../public/subscription-alert.js';
import {subscriptionAuthError} from '../server/subscription-health.mjs';
import {createApp} from '../server/app.mjs';
import {openStore} from '../server/store.mjs';

const keyA='a'.repeat(64),keyB='b'.repeat(64),verify=async p=>({accountKey:p.id==='A'?keyA:keyB});
function fixture(t,{missingA=false,missingB=false}={}){
 const dir=mkdtempSync(join(tmpdir(),'roche-accounts-')),home=join(dir,'home'),dataDirectory=join(dir,'data');let time=Date.now(),requests=[];
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const options={home,dataDirectory,now:()=>time,quotaRequest:async(_url,init)=>{requests.push(init.headers.authorization);return Response.json({five_hour:{utilization:init.headers.authorization==='Bearer fixture-A'?25:70,resets_at:new Date(time+3600000).toISOString()}});}};
 const accounts=createSubscriptionAccounts(options);
 for(const id of ['A','B'])if(!(id==='A'?missingA:missingB)){const p=accounts.profile(id);mkdirSync(dirname(p.credentialsPath),{recursive:true});writeFileSync(p.credentialsPath,JSON.stringify({claudeAiOauth:{accessToken:'fixture-'+id,refreshToken:'fixture-refresh-'+id,expiresAt:time+3600000}}));}
 return {dir,home,dataDirectory,accounts,options,requests,tick:ms=>time+=ms};
}
test('both account subprocesses override the computer profile without mutating the parent',t=>{
 const f=fixture(t),parent={CLAUDE_CONFIG_DIR:'unrelated',KEEP:'yes'};assert.equal(f.accounts.current().id,'A');
 for(const id of ['A','B'])assert.deepEqual(accountEnvironment(parent,f.accounts.profile(id)),{CLAUDE_CONFIG_DIR:join(f.dataDirectory,'subscription-profiles',id),KEEP:'yes'});
 assert.deepEqual(parent,{CLAUDE_CONFIG_DIR:'unrelated',KEEP:'yes'});
});
test('missing account configuration cannot launch under the default computer login',()=>{
 for(const profile of [undefined,{}, {configDir:null}, {configDir:''}])assert.throws(()=>accountEnvironment({CLAUDE_CONFIG_DIR:'computer-login'},profile),/独立登录目录/);
});
test('a valid computer login cannot authorize a missing Roche A or supply its quota',async t=>{
 const f=fixture(t,{missingA:true}),computerPath=join(f.home,'.claude','.credentials.json');
 mkdirSync(dirname(computerPath),{recursive:true});const computer=JSON.stringify({claudeAiOauth:{accessToken:'computer-login',refreshToken:'computer-refresh',expiresAt:Date.now()+3600000}});writeFileSync(computerPath,computer);
 const view=await f.accounts.quotas();assert.equal(view.accounts[0].health.requiresLogin,true);assert.deepEqual(view.accounts[0].windows,[]);assert.equal(view.accounts[1].health.requiresLogin,false);assert.deepEqual(f.requests,['Bearer fixture-B']);
 await assert.rejects(f.accounts.select('A',0,{verify}),/尚未完成登录/);assert.equal(readFileSync(computerPath,'utf8'),computer);
});
test('changing or removing the computer login leaves Roche A and B usable across restarts',async t=>{
 const f=fixture(t),computerPath=join(f.home,'.claude','.credentials.json'),before=['A','B'].map(id=>readFileSync(f.accounts.profile(id).credentialsPath,'utf8'));
 mkdirSync(dirname(computerPath),{recursive:true});
 for(const value of ['{"claudeAiOauth":null}','invalid computer profile',null]){
  if(value===null)rmSync(computerPath);else writeFileSync(computerPath,value);
  const restarted=createSubscriptionAccounts(f.options),view=await restarted.quotas();
  assert.deepEqual(view.accounts.map(p=>p.health.requiresLogin),[false,false]);assert.deepEqual(view.accounts.map(p=>p.windows[0].used),[25,70]);
 }
 assert.deepEqual(['A','B'].map(id=>readFileSync(f.accounts.profile(id).credentialsPath,'utf8')),before);
});
test('switch persists selection, verifies both identities, leaves both credential files intact, rejects stale changes',async t=>{
 const f=fixture(t),before=['A','B'].map(id=>readFileSync(f.accounts.profile(id).credentialsPath,'utf8'));
 const result=await f.accounts.select('B',0,{verify});assert.equal(result.active,'B');assert.equal(result.revision,1);assert.equal(createSubscriptionAccounts(f.options).current().id,'B');
 assert.deepEqual(['A','B'].map(id=>readFileSync(f.accounts.profile(id).credentialsPath,'utf8')),before);await assert.rejects(f.accounts.select('A',0,{verify}),/已变化/);
 const publicView=JSON.stringify(result);for(const s of ['fixture-','credentialsPath',f.dir,keyA,keyB])assert.ok(!publicView.includes(s));
});
test('missing login, duplicate identities, unknown identities and active work cannot switch or fall back',async t=>{
 const f=fixture(t);const lease=f.accounts.acquire();await assert.rejects(f.accounts.select('B',0,{verify}),/完成后/);lease.release();lease.release();assert.equal(f.accounts.inFlight,0);
 await assert.rejects(f.accounts.select('B',0,{verify,busy:()=>true}),/完成后/);await assert.rejects(f.accounts.select('B',0,{verify:async()=>({accountKey:keyA})}),/同一个/);await assert.rejects(f.accounts.select('B',0,{verify:async()=>({})}),/身份/);assert.equal(f.accounts.current().id,'A');
 const missing=fixture(t,{missingB:true});await assert.rejects(missing.accounts.select('B',0,{verify}),/尚未完成登录/);await assert.rejects(f.accounts.select('../B',0,{verify}),/请选择/);
});
test('switch lock rejects new calls; work starting during validation aborts selection',async t=>{
 const f=fixture(t);let unblock;const wait=new Promise(r=>unblock=r);let entered;const enteredPromise=new Promise(r=>entered=r);let busy=false;
 const change=f.accounts.select('B',0,{verify:async p=>{entered();await wait;return verify(p);},busy:()=>busy});await enteredPromise;
 assert.throws(()=>f.accounts.acquire(),/正在切换/);busy=true;unblock();await assert.rejects(change,/有任务/);assert.equal(f.accounts.current().id,'A');assert.equal(f.accounts.switching,false);
});
test('quota caches and OAuth authorization stay with their own account',async t=>{
 const f=fixture(t);const q=await f.accounts.quotas();assert.equal(q.accounts[0].windows[0].used,25);assert.equal(q.accounts[1].windows[0].used,70);assert.deepEqual(new Set(f.requests),new Set(['Bearer fixture-A','Bearer fixture-B']));
 await f.accounts.quotas();assert.equal(f.requests.length,2);assert.ok(!JSON.stringify(q).includes('fixture-'));
});
test('login failure is recorded against captured account, not the newly selected account',async t=>{
 const f=fixture(t),version=await f.accounts.health.checkpoint('A');await f.accounts.select('B',0,{verify});await f.accounts.health.recordFailure(subscriptionAuthError('fixture'),{version,purpose:'writing'});
 const view=await f.accounts.overview();assert.equal(view.accounts[0].health.requiresLogin,true);assert.equal(view.accounts[1].health.requiresLogin,false);assert.equal((await f.accounts.health.status({connection:'subscription'})).accountLabel,'订阅 B');
 assert.match(subscriptionAlertView({active:true,requiresLogin:true,accountId:'B',accountLabel:'订阅 B'}).title,/订阅 B/);
});
test('quota baselines cannot cross accounts or changed identities, including after restart',t=>{
 const f=fixture(t),event=x=>({type:'rate_limit_event',rate_limit_info:{unifiedWindows:{five_hour:{utilization:x,resetsAt:1900000000}}}});
 const a=f.accounts.meter('A',keyA).begin();a.observe(event(.8));a.finish();const b=f.accounts.meter('B',keyB).begin();b.observe(event(.1));assert.equal(b.finish().changes.five_hour.percentagePoints,null);
 const restarted=createSubscriptionAccounts(f.options).meter('A',keyA).begin();restarted.observe(event(.85));assert.equal(restarted.finish().changes.five_hour.percentagePoints,5);
 const changed=f.accounts.meter('A',keyB).begin();changed.observe(event(.2));assert.equal(changed.finish().changes.five_hour.percentagePoints,null);
});
test('usage view attributes legacy calls to A, separates current calls and exposes no raw private fields',()=>{
 const now=new Date('2026-10-29T00:00:00Z'),records=[{at:now.toISOString(),usageId:'old',success:true,requested:'fixture',modelUsage:{fixture:{inputTokens:10,outputTokens:20}},stderr:'secret-private'},{at:now.toISOString(),accountId:'B',purpose:'writing',entrypoint:'roche',requested:'fixture',effort:'high',success:true,accountKey:keyB,modelUsage:{fixture:{inputTokens:30,outputTokens:40,cacheReadInputTokens:500}},quota:{windows:{five_hour:{usedPercent:25,resetsAt:'2026-10-29T05:00:00Z',observedAt:now.toISOString(),secret:'private'}}}}];
 const view=subscriptionUsageView(records.map(x=>JSON.stringify(x)).join('\n')+'\nnull\nbad',[{id:'old',purpose:'chat'}],now);
 assert.equal(view.accounts[0].calls,1);assert.equal(view.accounts[0].purposes.chat,1);assert.equal(view.accounts[1].cacheReadInputTokens,500);assert.equal(view.accounts[1].quotaReported,1);assert.equal(view.accounts[0].cohorts[0].entrypoint,'unrecorded');assert.equal(view.observation.malformed,2);assert.ok(!JSON.stringify(view).includes('private'));assert.ok(!JSON.stringify(view).includes(keyB));
});
test('account endpoints enforce CSRF and isolated quotas; switching invokes no model and preserves story',async t=>{
 const f=fixture(t),store=openStore(':memory:');store.updatePreferences({connection:'subscription',model:'fixture',eveningWritingEnabled:false});let calls=0;
 const server=createApp({store,subscriptionAccounts:f.accounts,subscriptionVerifier:verify,provider:async()=>{calls++;throw Error('unexpected');}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();store.close();});const origin='http://127.0.0.1:'+server.address().port;
 const before=JSON.stringify(store.exportData().turns),status=await fetch(origin+'/api/status').then(r=>r.json());const post=headers=>fetch(origin+'/api/subscription-accounts',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({accountId:'B',revision:0})});
 assert.equal((await post({})).status,403);const result=await post({'x-csrf-token':status.csrfToken});assert.equal(result.status,200);assert.equal((await result.json()).active,'B');const quota=await fetch(origin+'/api/subscription-quota?all=1').then(r=>r.json());assert.equal(quota.accounts[1].windows[0].used,70);assert.equal(calls,0);assert.equal(JSON.stringify(store.exportData().turns),before);assert.equal((await fetch(origin+'/api/status').then(r=>r.json())).subscriptionHealth.accountId,'B');
});
test('a running reply stays on A; after an idle switch the next reply uses B with the same conversation',async t=>{
 const f=fixture(t),store=openStore(':memory:'),model='claude-sonnet-4-6';store.updatePreferences({connection:'subscription',model,eveningWritingEnabled:false});const seen=[];let enter,release;
 const entered=new Promise(r=>enter=r),barrier=new Promise(r=>release=r);
 const server=createApp({store,subscriptionAccounts:f.accounts,subscriptionVerifier:verify,modelProvider:async()=>[{id:model}],provider:async o=>{seen.push({account:o.subscriptionAccount,messages:o.messages});if(seen.length===1){enter();await barrier;}return {text:'Fixture reply',model,usage:{input_tokens:20,output_tokens:5}};}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{release();server.closeAllConnections();server.close();store.close();});const origin='http://127.0.0.1:'+server.address().port,status=await fetch(origin+'/api/status').then(r=>r.json());
 const post=(path,body)=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':status.csrfToken},body:JSON.stringify(body)});
 const first=post('/api/chat',{id:randomUUID(),text:'Synthetic first message'}).then(r=>r.text());await entered;
 assert.equal((await post('/api/subscription-accounts',{accountId:'B',revision:0})).status,400);assert.equal(f.accounts.current().id,'A');release();assert.match(await first,/"type":"done"/);
 assert.equal((await post('/api/subscription-accounts',{accountId:'B',revision:0})).status,200);assert.match(await (await post('/api/chat',{id:randomUUID(),text:'Synthetic second message'})).text(),/"type":"done"/);
 assert.deepEqual(seen.map(s=>s.account),['A','B']);assert.match(JSON.stringify(seen[1].messages),/Synthetic first message/);assert.equal(store.page().turns.length,2);assert.equal(f.accounts.inFlight,0);
});
