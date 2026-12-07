import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureClaudeOauth} from '../server/claude-oauth.mjs';

async function fixture(t,oauth){
 const directory=await mkdtemp(join(tmpdir(),'roche-oauth-')),path=join(directory,'.credentials.json');
 await writeFile(path,JSON.stringify({untouched:'yes',claudeAiOauth:oauth}));t.after(()=>rm(directory,{recursive:true,force:true}));return path;
}
test('fresh Claude OAuth credentials are left untouched',async t=>{
 const now=1_000_000,path=await fixture(t,{accessToken:'access-old',refreshToken:'refresh-old',expiresAt:now+600_000,refreshTokenExpiresAt:now+9_000_000});let calls=0;
 const result=await ensureClaudeOauth({credentialsPath:path,now:()=>now,request:async()=>{calls++;}});
 assert.equal(result.refreshed,false);assert.equal(calls,0);assert.equal(JSON.parse(await readFile(path,'utf8')).claudeAiOauth.accessToken,'access-old');
});
test('near-expiry Claude OAuth credentials refresh atomically without changing unrelated fields',async t=>{
 const now=1_000_000,path=await fixture(t,{accessToken:'access-old',refreshToken:'refresh-old',expiresAt:now+1_000,refreshTokenExpiresAt:now+9_000_000,subscriptionType:'pro'});let body;
 const result=await ensureClaudeOauth({credentialsPath:path,now:()=>now,request:async(_url,options)=>{body=JSON.parse(options.body);return new Response(JSON.stringify({access_token:'access-new',refresh_token:'refresh-new',expires_in:28800}),{status:200});}});
 const saved=JSON.parse(await readFile(path,'utf8'));assert.equal(result.refreshed,true);assert.equal(body.refresh_token,'refresh-old');assert.equal(saved.untouched,'yes');assert.equal(saved.claudeAiOauth.subscriptionType,'pro');assert.equal(saved.claudeAiOauth.accessToken,'access-new');assert.equal(saved.claudeAiOauth.refreshToken,'refresh-new');assert.equal(saved.claudeAiOauth.expiresAt,now+28_800_000);
});
test('rejected refresh never overwrites Claude credentials',async t=>{
 const now=1_000_000,path=await fixture(t,{accessToken:'access-old',refreshToken:'refresh-old',expiresAt:now-1,refreshTokenExpiresAt:now+9_000_000});
 await assert.rejects(ensureClaudeOauth({credentialsPath:path,now:()=>now,request:async()=>new Response('',{status:400})}),/重新登录/);
 assert.equal(JSON.parse(await readFile(path,'utf8')).claudeAiOauth.refreshToken,'refresh-old');
});
