import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {checkAuth} from '../server/subscription.mjs';
import {createSubscriptionAccounts} from '../server/subscription-accounts.mjs';

const ids={A:'11111111-1111-4111-8111-111111111111',B:'22222222-2222-4222-8222-222222222222'};
const profileBody=id=>({account:{uuid:ids[id],email:id+'@fixture.invalid'},organization:{uuid:'33333333-3333-4333-8333-333333333333'},application:{},enabled_plugins:[]});
function fixture(t){
 const directory=mkdtempSync(join(tmpdir(),'roche-identity-')),accounts=createSubscriptionAccounts({home:join(directory,'home'),dataDirectory:join(directory,'data')});
 const save=(id,token='fixture-'+id)=>{const path=accounts.profile(id).credentialsPath;mkdirSync(dirname(path),{recursive:true});writeFileSync(path,JSON.stringify({claudeAiOauth:{accessToken:token,refreshToken:'refresh-'+id,expiresAt:Date.now()+3600000}}));};
 save('A');save('B');
 const f={accounts,save,requests:[],cli:{loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',email:'stale@fixture.invalid',orgId:'stale-org',subscriptionType:'pro'},reply:token=>Response.json(profileBody(token==='fixture-A'?'A':'B'))};
 t.mock.method(childProcess,'spawnSync',(_exe,args,options)=>{assert.deepEqual(args,['--safe-mode','--setting-sources','','auth','status']);assert.equal(options.env.ANTHROPIC_API_KEY,undefined);return {status:0,stdout:JSON.stringify(f.cli)};});syncBuiltinESMExports();
 t.mock.method(globalThis,'fetch',async(url,options)=>{assert.equal(url,'https://api.anthropic.com/api/oauth/profile');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');const token=options.headers.authorization.slice(7);f.requests.push(token);return f.reply(token,options);});
 t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});});
 return f;
}

test('stale identical CLI labels cannot block switching between distinct token owners',async t=>{
 const f=fixture(t),before=['A','B'].map(id=>readFileSync(f.accounts.profile(id).credentialsPath,'utf8'));
 const a=await checkAuth(f.accounts.profile('A')),b=await checkAuth(f.accounts.profile('B'));
 assert.notEqual(a.accountKey,b.accountKey);assert.match(a.accountKey,/^[a-f0-9]{64}$/);
 assert.equal((await f.accounts.select('B',0,{verify:checkAuth})).active,'B');
 assert.equal((await f.accounts.select('A',1,{verify:checkAuth})).active,'A');
 assert.deepEqual(['A','B'].map(id=>readFileSync(f.accounts.profile(id).credentialsPath,'utf8')),before);
 assert.deepEqual(f.requests,['fixture-A','fixture-B']);
 for(const privateValue of ['fixture-',ids.A,ids.B,'stale-org'])assert.ok(!JSON.stringify({a,b,overview:await f.accounts.overview()}).includes(privateValue));
});

test('actual duplicate token owners remain blocked even with different cached CLI labels',async t=>{
 const f=fixture(t);f.reply=()=>Response.json(profileBody('A'));
 await checkAuth(f.accounts.profile('A'));f.cli.email='different@fixture.invalid';
 await assert.rejects(f.accounts.select('B',0,{verify:checkAuth}),/同一个/);assert.equal(f.accounts.current().id,'A');
});

test('re-login invalidates the identity cache and rotating a token retains its verified owner',async t=>{
 const f=fixture(t),p=f.accounts.profile('A'),a=await checkAuth(p);
 f.save('A','fixture-rotated');f.reply=()=>Response.json(profileBody('A'));
 assert.equal((await checkAuth(p)).accountKey,a.accountKey);
 f.save('A','fixture-relogin');f.reply=()=>Response.json(profileBody('B'));
 assert.notEqual((await checkAuth(p)).accountKey,a.accountKey);assert.equal(f.requests.length,3);
});

test('profile failures and malformed identities never fall back to CLI labels or poison the cache',async t=>{
 const f=fixture(t),p=f.accounts.profile('A');
 for(const response of [()=>{throw Error('secret-fixture-network');},()=>new Response('secret-fixture-response',{status:403}),()=>new Response('bad-json'),()=>Response.json({account:{uuid:ids.A}})]){
  f.reply=response;await assert.rejects(async()=>checkAuth(p),error=>{assert.equal(error.notBilled,true);assert.ok(!String(error).includes('secret-fixture'));return /核实.*身份/.test(error.message);});
 }
 f.reply=()=>Response.json(profileBody('A'));assert.match((await checkAuth(p)).accountKey,/^[a-f0-9]{64}$/);assert.equal(f.requests.length,5);
});

test('credentials replaced during profile verification cannot commit a stale identity',async t=>{
 const f=fixture(t);f.reply=()=>{f.save('A','fixture-new-login');return Response.json(profileBody('A'));};
 await assert.rejects(async()=>checkAuth(f.accounts.profile('A')),/登录状态.*变化/);
 f.reply=()=>Response.json(profileBody('B'));assert.match((await checkAuth(f.accounts.profile('A'))).accountKey,/^[a-f0-9]{64}$/);assert.equal(f.requests.length,2);
});

test('verification still rejects API/third-party login before reading a subscription profile',async t=>{
 const f=fixture(t);f.cli.authMethod='api_key';await assert.rejects(async()=>checkAuth(f.accounts.profile('A')),/仅使用 Claude 订阅/);assert.equal(f.requests.length,0);
});

test('cancelled identity checks do not contact the official profile service',async t=>{
 const f=fixture(t),controller=new AbortController();controller.abort();
 await assert.rejects(async()=>checkAuth(f.accounts.profile('A'),{signal:controller.signal}),{name:'AbortError'});assert.equal(f.requests.length,0);
});

test('expired identity cache must be reverified and cannot hide an official service failure',async t=>{
 const f=fixture(t),p=f.accounts.profile('A'),first=await checkAuth(p);let time=Date.now();t.mock.method(Date,'now',()=>time);
 time+=6*60*1000;f.reply=()=>new Response('unavailable',{status:503});
 await assert.rejects(async()=>checkAuth(p),/核实.*身份/);
 f.reply=()=>Response.json(profileBody('A'));assert.equal((await checkAuth(p)).accountKey,first.accountKey);assert.equal(f.requests.length,3);
});
