import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import fs,{mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {subscriptionProvider} from '../server/subscription.mjs';
import {createSubscriptionAccounts} from '../server/subscription-accounts.mjs';

const model='claude-opus-5-5';
const event=e=>({type:'stream_event',event:e,parent_tool_use_id:null});
const start=id=>event({type:'message_start',message:{id,model}});
const block=(index,type='text',text='')=>event({type:'content_block_start',index,content_block:{type,[type==='text'?'text':'thinking']:text}});
const delta=(index,text)=>event({type:'content_block_delta',index,delta:{type:'text_delta',text}});
const assistant=(id,text,extra={})=>({type:'assistant',uuid:'snapshot-'+id,parent_tool_use_id:null,message:{id,model,content:[{type:'text',text}]},...extra});
const result=text=>({type:'result',subtype:'success',is_error:false,result:text,usage:{input_tokens:1,output_tokens:1}});

function fixture(t,events,{bytewise=false,trailingNewline=true,cancel=false,tools=[],runtimeConfig}={}){
 const directory=mkdtempSync(join(tmpdir(),'roche-stream-')),accounts=createSubscriptionAccounts({home:join(directory,'home'),dataDirectory:join(directory,'data')});
 const reports=[];
 if(runtimeConfig!==undefined){const read=fs.readFileSync;t.mock.method(fs,'readFileSync',(path,...args)=>String(path)===String(new URL('../data/runtime.json',import.meta.url))?runtimeConfig:read(path,...args));}
 t.mock.method(fs,'appendFileSync',(path,text)=>{assert.equal(String(path),String(new URL('../data/subscription-usage.jsonl',import.meta.url)));reports.push(JSON.parse(text));});
 const path=accounts.profile('A').credentialsPath;mkdirSync(dirname(path),{recursive:true});writeFileSync(path,JSON.stringify({claudeAiOauth:{accessToken:'fixture-stream',refreshToken:'fixture-refresh',expiresAt:Date.now()+3600000}}));
 const authLaunches=[];t.mock.method(childProcess,'spawnSync',(executable,args,options)=>{authLaunches.push({executable,args,options});return{status:0,stdout:JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty'})};});
 t.mock.method(globalThis,'fetch',async(url,options)=>{if(options.method==='HEAD'&&url==='https://api.anthropic.com')return new Response();assert.equal(url,'https://api.anthropic.com/api/oauth/profile');return Response.json({account:{uuid:'11111111-1111-4111-8111-111111111111'},organization:{uuid:'22222222-2222-4222-8222-222222222222'}});});
 let spawned=0;const launches=[],controller=new AbortController();
 t.mock.method(childProcess,'spawn',(executable,args,options)=>{spawned++;launches.push({executable,args,options});const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};
  child.stdin.once('finish',()=>queueMicrotask(()=>{const raw=Buffer.from(events.map(e=>JSON.stringify(e)).join('\n')+(trailingNewline?'\n':''));if(bytewise){for(let i=0;i<raw.length;i++)child.stdout.write(raw.subarray(i,i+1));}else child.stdout.write(raw);child.stdout.end();child.stderr.end();if(cancel)controller.abort();child.emit('close',0);}));return child;
 });syncBuiltinESMExports();
 t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});});
 let text='',thinking='',starts=0;
 const run=()=>subscriptionProvider(null,{accounts})({model,purpose:'chat',system:'synthetic',messages:[{role:'user',content:'synthetic'}],tools,signal:controller.signal,onDelta:s=>text+=s,onThinking:s=>thinking+=s,onMessageStart:()=>starts++});
 const report=()=>reports.at(-1);
 return{run,report,launches,authLaunches,seen:()=>({text,thinking,starts,spawned})};
}

for(const [name,tools,allowed,builtin] of [
 ['zero',[],'',''],
 ['one',[{name:'lookup',input_schema:{type:'object'}}],'mcp__roche__lookup',''],
 ['several',[{name:'lookup',input_schema:{type:'object'}},{name:'save',input_schema:{type:'object'}},{name:'web_search'},{name:'web_fetch'}],'mcp__roche__lookup,mcp__roche__save,WebSearch,WebFetch','WebSearch,WebFetch']
])test(`CLI sends ${name} allowed tools as one argument and preserves the next option`,async t=>{
 const f=fixture(t,[assistant('tools','OK'),result('OK')],{tools});
 assert.equal((await f.run()).text,'OK');
 const args=f.launches[0].args,index=args.indexOf('--allowedTools');
 assert.deepEqual(args.slice(index,index+4),['--allowedTools',allowed,'--permission-mode','dontAsk']);
 assert.equal(args[args.indexOf('--tools')+1],builtin);
});

test('CLI keep_alive lines do not alter streamed text, thinking, or completion',async t=>{
 const f=fixture(t,[{type:'keep_alive'},start('keep'),block(0,'thinking','thinking'),{type:'keep_alive'},block(1,'text','O'),{type:'keep_alive'},delta(1,'K'),result('OK'),{type:'keep_alive'}],{bytewise:true});
 assert.equal((await f.run()).text,'OK');assert.deepEqual(f.seen(),{text:'OK',thinking:'thinking',starts:1,spawned:1});
 assert.equal(f.report().stream.parseError,false);assert.equal(f.report().success,true);
});
test('Roche child disables CLI updates without changing the parent environment',async t=>{
 const before={updates:process.env.DISABLE_UPDATES,auto:process.env.DISABLE_AUTOUPDATER};
 const f=fixture(t,[assistant('updates','OK'),result('OK')]);await f.run();
 assert.equal(f.launches[0].options.env.DISABLE_UPDATES,'1');assert.equal(f.launches[0].options.env.DISABLE_AUTOUPDATER,'1');
 assert.equal(f.authLaunches[0].options.env.DISABLE_UPDATES,'1');assert.equal(f.authLaunches[0].options.env.DISABLE_AUTOUPDATER,'1');
 assert.deepEqual({updates:process.env.DISABLE_UPDATES,auto:process.env.DISABLE_AUTOUPDATER},before);
});
test('configured executable is used for both auth and streaming',async t=>{
 const f=fixture(t,[assistant('runtime','OK'),result('OK')],{runtimeConfig:JSON.stringify({claudeExecutable:process.execPath})});
 await f.run();assert.equal(f.authLaunches[0].executable,process.execPath);assert.equal(f.launches[0].executable,process.execPath);
});
test('broken runtime config fails before invoking any CLI',async t=>{
 const f=fixture(t,[],{runtimeConfig:'{ broken'});
 await assert.rejects(f.run(),/runtime\.json.*claudeExecutable/);assert.equal(f.authLaunches.length,0);assert.equal(f.launches.length,0);
});
test('initial block text and completed assistant snapshot repair missing chunks exactly once',async t=>{
 const f=fixture(t,[start('m1'),block(0,'text','前'),delta(0,'半'),assistant('m1','前半段'),result('前半段')]);
 assert.equal((await f.run()).text,'前半段');assert.deepEqual(f.seen(),{text:'前半段',thinking:'',starts:1,spawned:1});
});
test('final result completes only the last message after an earlier tool-round preface',async t=>{
 const f=fixture(t,[start('m1'),block(0),delta(0,'先查阅。'),assistant('m1','先查阅。'),event({type:'message_stop'}),start('m2'),block(0),delta(0,'答'),result('答案。')]);
 assert.equal((await f.run()).text,'先查阅。答案。');assert.equal(f.seen().text,'先查阅。答案。');assert.equal(f.seen().starts,2);
});
test('complete assistant text works without deltas and ignores nested-agent text and model',async t=>{
 const nested=assistant('child','PRIVATE_NESTED',{parent_tool_use_id:'tool',message:{id:'child',model:'other',content:[{type:'text',text:'PRIVATE_NESTED'}]}});
 const f=fixture(t,[nested,assistant('m1','实际回复'),result('实际回复')]);
 assert.equal((await f.run()).text,'实际回复');assert.deepEqual(f.seen(),{text:'实际回复',thinking:'',starts:1,spawned:1});
});
test('UTF-8 bytes split across chunks and a final line without newline are not lost',async t=>{
 const f=fixture(t,[start('m1'),block(0),delta(0,'中文😊'),assistant('m1','中文😊'),result('中文😊')],{bytewise:true,trailingNewline:false});
 assert.equal((await f.run()).text,'中文😊');assert.equal(f.seen().text,'中文😊');
});
test('native thinking stays separate; stream diagnostics contain counts and timing, never content',async t=>{
 const f=fixture(t,[start('m1'),block(0,'thinking','PRIVATE_SUMMARY'),event({type:'content_block_stop',index:0}),block(1),delta(1,'PRIVATE_BODY'),assistant('m1','PRIVATE_BODY'),event({type:'message_delta',delta:{stop_reason:'end_turn'}}),event({type:'message_stop'}),result('PRIVATE_BODY')]);
 await f.run();assert.equal(f.seen().thinking,'PRIVATE_SUMMARY');assert.equal(f.seen().text,'PRIVATE_BODY');
 const d=f.report().stream;assert.ok(d);assert.equal(d.resultReceived,true);assert.equal(d.messageStarts,1);assert.equal(d.textDeltas,1);assert.equal(d.stopReason,'end_turn');assert.equal(d.textChars,12);assert.ok(Number.isFinite(d.lastEventMs));assert.ok(!JSON.stringify(d).includes('PRIVATE'));
});
test('a conflicting completed snapshot fails and cannot be overwritten by a later result',async t=>{
 const f=fixture(t,[start('m1'),block(0),delta(0,'片段A'),assistant('m1','另一段B'),result('片段A')]);
 await assert.rejects(f.run(),/不一致/);assert.equal(f.seen().text,'片段A');assert.equal(f.seen().spawned,1);
});

test('several text blocks share one message without duplicate snapshots or reasoning leakage',async t=>{
 const first=assistant('m1','第一段。',{uuid:'b1'}),second=assistant('m1','第二段。',{uuid:'b2'});
 const f=fixture(t,[start('m1'),block(0,'thinking','HIDDEN'),event({type:'content_block_stop',index:0}),block(1),delta(1,'第一'),first,first,event({type:'content_block_stop',index:1}),block(2),delta(2,'第二段。'),event({type:'content_block_stop',index:2}),second,result('第二段。')]);
 assert.equal((await f.run()).text,'第一段。第二段。');assert.deepEqual(f.seen(),{text:'第一段。第二段。',thinking:'HIDDEN',starts:1,spawned:1});
});

test('cumulative completed snapshots keep text blocks and a missing final suffix in order',async t=>{
 const full=assistant('m1','',{message:{id:'m1',model,content:[{type:'text',text:'第一段。'},{type:'tool_use',id:'tool1',name:'not-enabled',input:{}},{type:'text',text:'第二段。'}]}});
 const f=fixture(t,[start('m1'),block(0),delta(0,'第一段。'),event({type:'content_block_stop',index:0}),event({type:'content_block_start',index:1,content_block:{type:'tool_use',id:'tool1'}}),event({type:'content_block_stop',index:1}),block(2),delta(2,'第二'),full,result('第一段。第二段。')]);
 assert.equal((await f.run()).text,'第一段。第二段。');assert.equal(f.seen().text,'第一段。第二段。');
});

test('manual stop preserves partial text and never finalizes a buffered result or retries',async t=>{
 const f=fixture(t,[start('m1'),block(0),delta(0,'已收到'),result('已收到的完整回复')],{cancel:true});
 await assert.rejects(f.run(),{name:'AbortError'});assert.equal(f.seen().text,'已收到');assert.equal(f.seen().spawned,1);assert.equal(f.report().stream.cancelled,true);assert.equal(f.report().success,false);
});

test('an error result cannot become answer text or successful stream recovery',async t=>{
 const f=fixture(t,[start('m1'),block(0),delta(0,'已收到'),{...result('已收到的错误说明'),subtype:'error_during_execution',is_error:true}]);
 await assert.rejects(f.run(),/未完成/);assert.equal(f.seen().text,'已收到');assert.equal(f.seen().spawned,1);assert.equal(f.report().success,false);
});

test('a final result containing the whole invocation does not duplicate the preceding reply',async t=>{
 const f=fixture(t,[start('m1'),block(0),delta(0,'先查阅。'),assistant('m1','先查阅。'),start('m2'),block(0),delta(0,'答'),result('先查阅。答案。')]);
 assert.equal((await f.run()).text,'先查阅。答案。');assert.equal(f.seen().text,'先查阅。答案。');
});

test('whole-invocation recovery also works when the last message has no text deltas',async t=>{
 const f=fixture(t,[start('m1'),block(0),delta(0,'前文。'),assistant('m1','前文。'),start('m2'),result('前文。完整答案。')]);
 assert.equal((await f.run()).text,'前文。完整答案。');assert.equal(f.seen().text,'前文。完整答案。');
});

test('after-stop snapshots use the just-closed block even when multiple blocks share a prefix',async t=>{
 const f=fixture(t,[start('m1'),block(0),delta(0,'A'),event({type:'content_block_stop',index:0}),assistant('m1','A',{uuid:'b1'}),block(1),delta(1,'AB'),event({type:'content_block_stop',index:1}),assistant('m1','ABC',{uuid:'b2'}),result('ABC')]);
 assert.equal((await f.run()).text,'AABC');assert.equal(f.seen().text,'AABC');
});
