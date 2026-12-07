import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {createPlotThreads,plotThreadSchema} from '../server/plot-threads.mjs';
import {openStore} from '../server/store.mjs';
import {createCurator,memorySchema} from '../server/memory-curator.mjs';
import {apiMemoryOutput} from '../server/memory-output.mjs';
import {systemPrompt,runtimePrompt} from '../server/space.mjs';
import {createApp} from '../server/app.mjs';

const sha=text=>createHash('sha256').update(text).digest('hex');
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON;CREATE TABLE conversations(id TEXT PRIMARY KEY,deleted INTEGER DEFAULT 0,persona_json TEXT DEFAULT '{}');
 CREATE TABLE turns(id TEXT PRIMARY KEY,seq INTEGER,conversation_id TEXT,status TEXT,user_text TEXT,assistant_text TEXT,user_deleted INTEGER DEFAULT 0,assistant_deleted INTEGER DEFAULT 0);
 CREATE TABLE story_sources(id TEXT PRIMARY KEY,conversation TEXT,turn_id TEXT,role TEXT,body TEXT,fingerprint TEXT,valid INTEGER DEFAULT 1,position INTEGER);
 CREATE TABLE synthetic_memory(body TEXT);INSERT INTO synthetic_memory VALUES ('memory untouched');INSERT INTO conversations(id) VALUES ('main'),('other');`);
 const ledger=createPlotThreads(db);
 function source(id,seq,body,conversation='main',role='assistant',full=body){
  const turn_id='turn-'+id;db.prepare('INSERT INTO turns(id,seq,conversation_id,status,user_text,assistant_text) VALUES (?,?,?,\'complete\',?,?)').run(turn_id,seq,conversation,role==='user'?full:'synthetic user',role==='assistant'?full:'synthetic assistant');
  const row={id,conversation,turn_id,role,body,fingerprint:sha(full),valid:1,position:seq*10000000+(role==='assistant'?5000000:0)};
  db.prepare('INSERT INTO story_sources(id,conversation,turn_id,role,body,fingerprint,position) VALUES (?,?,?,?,?,?,?)').run(id,conversation,turn_id,role,body,row.fingerprint,row.position);return row;
 }
 const first=source('source-first',10,'他答应会解释信封的来历，尚未解释。她还留下了地图标记的疑问，尚未解答。'),later=source('source-later',20,'她提起仍未安排的节目。'),foreign=source('source-foreign',30,'另一故事的伏笔。','other');
 const proposal=(s=first,patch={})=>({key:'mystery.envelope',title:'他答应解释信封来历',body:'原场景中他承诺解释信封的来历。\n\n目前尚未解释，可在后续回收这一约定。',category:'mystery',timeline_mode:'source_order',anchor_source:s.id,evidence:[{source:s.id,quote:s.body}],...patch});
 const append=(p,options={})=>ledger.appendProposals('main',p,{allowedSources:[first.id,later.id,foreign.id],...options});
 return {db,ledger,source,first,later,foreign,proposal,append};
}

test('independent migration/list uses original story order and never changes memory',t=>{
 const f=fixture(t),before=f.db.prepare('SELECT * FROM synthetic_memory').all();
 f.append([f.proposal(f.later,{key:'programme.later',title:'她提起的节目待安排',category:'programme'}),f.proposal()]);
 createPlotThreads(f.db);
 const list=f.ledger.list('main');assert.deepEqual(list.items.map(i=>i.source_position),[f.first.position,f.later.position]);assert.equal(list.items[0].body,f.proposal().body);
 assert.equal(list.items[0].checked,false);assert.equal(list.items[0].evidence[0].valid,true);assert.equal(list.items[0].evidence[0].turn_id,f.first.turn_id);
 assert.deepEqual(f.db.prepare('SELECT * FROM synthetic_memory').all(),before);assert.equal(f.ledger.list('other').items.length,0);
});

test('idempotent append keeps User tick, text and revision intact',t=>{
 const f=fixture(t),one=f.append([f.proposal()]),id=one.added[0];
 const checked=f.ledger.setChecked('main',id,{checked:true,revision:1}).item;
 const repeated=f.append([f.proposal(f.first,{body:'模型重新生成的正文不覆盖原条目。'})]);assert.deepEqual(repeated.duplicates,[id]);
 assert.deepEqual(f.ledger.list('main').items[0],checked);assert.equal(checked.revision,2);assert.ok(checked.checked_at);
 assert.throws(()=>f.ledger.setChecked('main',id,{checked:false,revision:1}),/REVISION_CONFLICT/);
 const undone=f.ledger.setChecked('main',id,{checked:false,revision:2}).item;assert.equal(undone.checked_at,null);assert.equal(undone.revision,3);
});

test('same category/exact evidence/anchor with rewritten key and title reuses the checked original, while another topic quote stays separate',t=>{
 const f=fixture(t),id=f.append([f.proposal()]).added[0];f.ledger.setChecked('main',id,{checked:true,revision:1});
 const rewritten=f.proposal(f.first,{key:'envelope.future-explanation',title:'关于信封来历的未解疑问',body:'不同措辞提议同一坑。'}),result=f.append([rewritten]);
 assert.deepEqual(result.duplicates,[id]);assert.equal(result.added.length,0);assert.equal(f.ledger.list('main').items[0].checked,true);assert.equal(f.ledger.list('main').items[0].title,f.proposal().title);
 const distinct=f.proposal(f.first,{key:'mystery.map-mark',title:'她留下的地图标记疑问',body:'她留下的地图标记疑问仍未解答。',evidence:[{source:f.first.id,quote:'她还留下了地图标记的疑问，尚未解答。'}]});
 assert.equal(f.append([distinct]).added.length,1);assert.equal(f.ledger.list('main').items.length,2);
});

test('cross-story, unavailable, forged, unquoted and completed proposals cannot append or set user tick',t=>{
 const f=fixture(t),bad=[f.proposal(f.foreign),f.proposal(f.first,{checked:true}),f.proposal(f.first,{evidence:[{source:f.first.id,quote:'无原文支持的新事件'}]}),f.proposal(f.first,{anchor_source:f.later.id})];
 const result=f.append(bad);assert.equal(result.added.length,0);assert.equal(result.rejected.length,4);
 const id=f.append([f.proposal()]).added[0];assert.throws(()=>f.ledger.setChecked('other',id,{checked:true}));assert.throws(()=>f.ledger.setChecked('main',id,{checked:'true'}));
 f.db.prepare('UPDATE turns SET user_deleted=1 WHERE id=?').run(f.first.turn_id);
 assert.equal(f.ledger.list('main').items[0].evidence[0].valid,false);assert.equal(f.append([f.proposal(f.first,{key:'another'})]).rejected.length,1);
});

test('retrospective with no reliable event anchor retains mention placement without inventing a date',t=>{
 const f=fixture(t);f.append([f.proposal(f.later,{key:'backstory.unresolved',timeline_mode:'retrospective',anchor_source:''})]);
 const item=f.ledger.list('main').items[0];assert.equal(item.source_position,null);assert.equal(item.anchor_source,null);assert.equal(item.placement,'mention');assert.equal(item.sort_position,f.later.position);assert.equal(item.mention_position,f.later.position);
 assert.ok(!('story_date' in item));assert.ok(!('due_date' in item));
});

test('reviewed seed accepts a same-story scene anchor while automatic proposals cannot move their event anchor',t=>{
 const f=fixture(t),p=f.proposal(f.later,{anchor_source:f.first.id});
 assert.equal(f.append([p]).rejected.length,1);
 assert.equal(f.append([p],{origin:'seed'}).added.length,1);assert.equal(f.ledger.list('main').items[0].source_position,f.first.position);
 assert.equal(f.append([f.proposal(f.later,{key:'wrong',anchor_source:f.foreign.id})],{origin:'seed'}).rejected.length,1);
});

test('legacy rendered manual source at position zero is revision-bound and uses actual turn sequence',t=>{
 const f=fixture(t),full='**他答应**\n\n解释来历。',body='他答应解释来历。',source=f.source('temporary',40,body,'main','assistant',full);
 const id=sha('main|'+source.turn_id+'|assistant|'+source.fingerprint+'|manual-selection|'+sha(body));f.db.prepare('UPDATE story_sources SET id=?,position=0 WHERE id=?').run(id,source.id);source.id=id;
 const result=f.ledger.appendProposals('main',[f.proposal(source,{key:'rendered.manual'})],{allowedSources:[id],origin:'seed'});
 assert.equal(result.added.length,1);const item=f.ledger.list('main').items[0];assert.equal(item.source_position,405000000);assert.equal(item.evidence[0].valid,true);
 f.db.prepare('UPDATE turns SET assistant_text=? WHERE id=?').run('修改后的原文',source.turn_id);assert.equal(f.ledger.list('main').items[0].evidence[0].valid,false);
});

test('captureUser legacy explicit source at position zero must have the exact full original user text',t=>{
 const f=fixture(t),body='她明确留下未来待解释的疑问。',source=f.source('temporary-user',41,body,'main','user'),id=sha('main|'+source.turn_id+'|user|'+source.fingerprint+'|explicit');
 f.db.prepare('UPDATE story_sources SET id=?,position=0 WHERE id=?').run(id,source.id);source.id=id;
 assert.equal(f.ledger.appendProposals('main',[f.proposal(source,{key:'explicit.user'})],{allowedSources:[id],origin:'seed'}).added.length,1);
 assert.equal(f.ledger.list('main').items[0].source_position,410000000);
 f.db.prepare('UPDATE story_sources SET body=? WHERE id=?').run('未来待解释的疑问',id);assert.equal(f.ledger.list('main').items[0].evidence[0].valid,false);
});

test('bad database write rolls back the entire append savepoint and leaves original entries untouched',t=>{
 const f=fixture(t),id=f.append([f.proposal()]).added[0];f.db.exec("CREATE TRIGGER reject_plot BEFORE INSERT ON plot_threads WHEN new.thread_key='reject' BEGIN SELECT RAISE(ABORT,'synthetic failure');END;");
 assert.throws(()=>f.append([f.proposal(f.later,{key:'new',title:'新节目'}),f.proposal(f.later,{key:'reject',title:'拒绝条目',evidence:[{source:f.later.id,quote:'她提起仍未安排的节目'}]})]));
 assert.deepEqual(f.ledger.list('main').items.map(i=>i.id),[id]);assert.equal(f.db.prepare('SELECT body FROM synthetic_memory').get().body,'memory untouched');
});

function storeFixture(t,connection='api'){
 const store=openStore(':memory:');t.after(()=>store.close());store.memory.reconcile('main');store.updatePreferences({model:'fixture',connection,memoryModel:'follow'});
 const turn=store.begin(undefined,'他答应以后解释信封来历。');store.complete(turn.id,'这一疑问仍未解开。','fixture',null);return {store,turn};
}
function modelProposal(source,referenced=false){return {key:'mystery.envelope',title:'他答应解释信封来历',body:'他留下了解释信封来历的承诺。疑问尚未解开，可在之后的场景中回收。',category:'mystery',timeline_mode:'source_order',anchor_source:source.id,evidence:[{source:source.id,[referenced?'quote_id':'quote']:referenced?source.spans[0].id:source.text}]};}

test('memory curation adds sourced plot proposals in its existing call without sending ledger/tick to the model',async t=>{
 const {store}=storeFixture(t);let calls=0,request;
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{
  calls++;request=args;const input=JSON.parse(args.messages[0].content),source=input.sources[0];
  assert.ok(!('plot_threads' in input));assert.ok(!JSON.stringify(input).includes('checked'));assert.ok(args.output_config.format.schema.properties.plot_threads);
  return {text:JSON.stringify({cards:[],plot_threads:[modelProposal(source)]}),model:'fixture'};
 }});
 assert.equal((await curator.run('main',true)).saved,0);assert.equal(calls,1);const item=store.plotThreads.list('main').items[0];assert.ok(item);
 store.plotThreads.setChecked('main',item.id,{checked:true,revision:1});const before=JSON.stringify(store.memory.export()),version=store.memory.version('main');
 assert.ok(!systemPrompt(store,store.preferences()).includes(item.body));assert.ok(!runtimePrompt(store,store.preferences()).includes(item.body));assert.equal(JSON.stringify(store.memory.export()),before);assert.equal(store.memory.version('main'),version);
 assert.match(request.system,/简洁、自足/);assert.match(request.system,/不从全文开头或结尾机械截字/);
});

test('invalid plot evidence and independent plot database failure never undo completed memory/checkpoints or add calls',async t=>{
 for(const failStorage of [false,true]){
  const {store}=storeFixture(t);if(failStorage)store.plotThreads.appendProposals=()=>{throw Error('synthetic storage failure');};let calls=0;
  const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{calls++;const source=JSON.parse(args.messages[0].content).sources[0],p=modelProposal(source);if(!failStorage)p.evidence[0].quote='伪造引文';return {text:JSON.stringify({cards:[{kind:'detail',title:'他留下解释信封来历的承诺',body:'他答应以后解释信封来历。',key:'fixture.memory',evidence:[{source:source.id,quote:source.text}]}],plot_threads:[p]}),model:'fixture'};}});
  assert.equal((await curator.run('main',true)).saved,1);assert.equal(calls,1);assert.equal(store.memory.queueStatus('main').pending,0);assert.equal(store.memory.list('main').length,1);assert.equal(store.plotThreads.list('main').items.length,0);
  assert.ok(store.activity().some(a=>a.action==='plot_threads_append'));
 }
});

test('manual selection uses the same call for a sourced plot proposal and preserves its original literal quote',async t=>{
 const {store,turn}=storeFixture(t);let calls=0;
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{calls++;const source=JSON.parse(args.messages[0].content).selections[0];return {text:JSON.stringify({cards:[{kind:'detail',title:'他承诺解释信封来历',body:'他留下了解释的承诺。',key:'manual.promise',evidence:[]}],plot_threads:[modelProposal({id:source.id,text:source.text})]}),model:'fixture'};}});
 await curator.captureSelection('main',{turnId:turn.id,role:'user',text:turn.user_text,revision:1,context:false});assert.equal(calls,1);assert.equal(store.plotThreads.list('main').items.length,1);assert.equal(store.memory.list('main').length,1);
});

test('APIPod optional plot delivery neither changes completion counts nor triggers an extra round for invalid/missing plots',async()=>{
 const schema={...memorySchema,properties:{...memorySchema.properties,plot_threads:plotThreadSchema({referenced:true})}},options={purpose:'memory:curation',memorySourceAliases:['s1'],system:'fixture',messages:[{role:'user',content:'fixture'}],output_config:{format:{type:'json_schema',schema}}};
 const end={type:'tool_use',id:'finish',name:'finish_memory_candidates',input:{cards:0,plan_updates:0,behaviors:0}};
 for(const mode of ['valid','missing','invalid']){
  let calls=0;const input={key:'mystery.envelope',title:'他答应解释信封来历',body:'原文留下的疑问尚未解开。',category:'mystery',timeline_mode:'source_order',anchor_source:'s1',evidence_refs:mode==='invalid'?'not-a-reference':'s1:q1'};
  const result=await apiMemoryOutput(options,async args=>{calls++;assert.ok(args.tools.some(t=>t.name==='submit_plot_thread'));assert.deepEqual(args.tools.find(t=>t.name==='finish_memory_candidates').input_schema.required,['cards','plan_updates','behaviors']);return {content:[...(mode==='missing'?[]:[{type:'tool_use',id:'plot',name:'submit_plot_thread',input}]),end]};});
  assert.equal(calls,1);assert.equal(JSON.parse(result.text).plot_threads.length,mode==='valid'?1:0);if(mode==='invalid')assert.equal(result.plotThreadDeliveryRejected,1);
 }
});

test('APIPod plot-only unfinished delivery fails without another request, and plot tool IDs cannot corrupt memory tool delivery',async()=>{
 const schema={...memorySchema,properties:{...memorySchema.properties,plot_threads:plotThreadSchema({referenced:true})}},options={purpose:'memory:curation',memorySourceAliases:['s1'],system:'fixture',messages:[{role:'user',content:'fixture'}],output_config:{format:{type:'json_schema',schema}}};
 const plot={type:'tool_use',id:'shared-id',name:'submit_plot_thread',input:{key:'mystery.envelope',title:'信封解释待兑现',body:'原文中的解释尚未兑现。',category:'mystery',timeline_mode:'source_order',anchor_source:'s1',evidence_refs:'s1:q1'}};
 let calls=0;await assert.rejects(apiMemoryOutput(options,async()=>{calls++;return {content:[plot]};}),/未完整提交/);assert.equal(calls,1);
 const card={type:'tool_use',id:'shared-id',name:'submit_memory_card',input:{kind:'event',title:'他留下了解释信封的承诺',body:'他答应解释信封来历。',key:'explain.envelope',character_identity:false,uncertain:false,retrospective:false,salience:'lasting',plan_priority:'routine',evidence_refs:'s1:q1',timeline_mode:'source_order',anchor_source:'s1',story_date:'',due_date:''}};
 calls=0;const result=await apiMemoryOutput(options,async()=>{calls++;return {content:[plot,card,{type:'tool_use',id:'finish',name:'finish_memory_candidates',input:{cards:1,plan_updates:0,behaviors:0}}]};});assert.equal(calls,1);assert.equal(JSON.parse(result.text).cards.length,1);assert.equal(JSON.parse(result.text).plot_threads.length,1);
});

test('mobile boot can fetch the plot module and stylesheet through the actual static asset dispatcher',async t=>{
 const {store}=storeFixture(t);let modelCalls=0;
 const app=createApp({store,provider:async()=>{modelCalls++;throw Error('must not call');},speechOptions:{credentials:()=>({})}});t.after(()=>app.emit('close'));
 for(const [url,mime,expected] of [['/plot-threads.js','text/javascript',/export (?:async )?function openPlotThreads/],['/plot-threads.css','text/css',/\.plot-/]]){
  let status,headers,content;
  const req={method:'GET',url,headers:{host:'127.0.0.1:3210'},socket:{localPort:3210,remoteAddress:'192.0.2.1'}},res={headersSent:false,setHeader(){},writeHead(code,values){status=code;headers=values;this.headersSent=true;},end(bytes){content=String(bytes);}};
  await app.listeners('request')[0](req,res);
  assert.equal(status,200,url+' must be publicly loadable before pairing');assert.match(headers['content-type'],new RegExp(mime));assert.match(content,expected);
 }
 assert.equal(modelCalls,0);
});

test('API dispatch checks session, story scope, PATCH CSRF and CAS without listening or invoking a model',async t=>{
 const {store}=storeFixture(t),sources=store.memory.batch('main'),source=sources[0];store.plotThreads.appendProposals('main',[modelProposal({id:source.id,text:source.body})],{allowedSources:sources.map(s=>s.id)});
 let modelCalls=0;const app=createApp({store,provider:async()=>{modelCalls++;throw Error('must not call');},speechOptions:{credentials:()=>({})}});t.after(()=>app.emit('close'));
 const dispatch=async(method,url,input,headers={},remoteAddress='127.0.0.1')=>{
  let status,body;const req={method,url,headers:{host:'127.0.0.1:3210',...headers},socket:{localPort:3210,remoteAddress},async *[Symbol.asyncIterator](){if(input!==undefined)yield Buffer.from(JSON.stringify(input));}},res={headersSent:false,setHeader(){},writeHead(code){status=code;this.headersSent=true;},end(text){body=text?JSON.parse(text):null;}};
  await app.listeners('request')[0](req,res);return {status,body};
 };
 const list=await dispatch('GET','/api/plot-threads?conversation=main');assert.equal(list.status,200);const id=list.body.items[0].id;
 assert.equal((await dispatch('GET','/api/plot-threads?conversation=main',undefined,{},'192.0.2.1')).status,401);
 assert.equal((await dispatch('GET','/api/plot-threads?conversation=main',undefined,{'sec-fetch-site':'cross-site'})).status,403);
 assert.equal((await dispatch('PATCH','/api/plot-threads/'+id+'?conversation=main',{checked:true})).status,403);
 const csrf=(await dispatch('GET','/api/status')).body.csrfToken,headers={'content-type':'application/json','x-csrf-token':csrf};
 const checked=await dispatch('PATCH','/api/plot-threads/'+id+'?conversation=main',{checked:true,revision:1},headers);assert.equal(checked.status,200);assert.equal(checked.body.item.checked,true);
 assert.equal((await dispatch('PATCH','/api/plot-threads/'+id+'?conversation=main',{checked:false,revision:1},headers)).status,409);
 assert.equal((await dispatch('PATCH','/api/plot-threads/'+id+'?conversation=missing',{checked:false},headers)).status,400);
 assert.equal(modelCalls,0);
});
