import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {OPEN,CLOSE,monologueStream} from '../server/monologue.mjs';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {converse,runtimePrompt} from '../server/space.mjs';
import {streamReply} from '../server/anthropic.mjs';
import {monologueUsage,melbourneDay,budgetReport} from '../server/budget.mjs';

function split(chunks){let text='',mono='',end=[];const f=monologueStream({onText:s=>text+=s,onMonologue:s=>mono+=s,onEnd:x=>end.push(x)});for(const c of chunks)f.push(c);f.finish();f.finish();return{text,mono,end};}
test('stream splits every tag boundary, preserves ordinary text, marks incomplete without inventing body',()=>{
 const raw=' \n'+OPEN+'角色心情😌'+CLOSE+'你好。';
 for(let i=0;i<=raw.length;i++)assert.deepEqual(split([raw.slice(0,i),raw.slice(i)]),{text:'你好。',mono:'角色心情😌',end:[true]});
 assert.deepEqual(split(raw.split('')),{text:'你好。',mono:'角色心情😌',end:[true]});
 for(const text of ['普通回复','  没有独白',OPEN.slice(0,-1),' '.repeat(300)])assert.deepEqual(split(text.split('')),{text,mono:'',end:[]});
 assert.deepEqual(split([...('正文'+OPEN+'标签不在开头')]),{text:'正文',mono:'标签不在开头',end:[false]});
 assert.deepEqual(split([OPEN+'未结束']),{text:'',mono:'未结束',end:[false]});
 assert.deepEqual(split([OPEN+'一'+CLOSE+'正文'+OPEN+'后续独白'+CLOSE]),{text:'正文',mono:'一后续独白',end:[true,true]});
});

async function fixture(t,provider){
 const store=openStore(':memory:'),server=createApp({store,apiKey:'synthetic',model:'claude-opus-5-5',provider});server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
 const base='http://127.0.0.1:'+server.address().port,csrf=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;
 const post=(path,input)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(input)});
 const mode=()=>fetch(base+'/api/conversation-mode?conversation=main').then(r=>r.json());
 const toggle=async enabled=>{const p=await mode();return post('/api/conversation-mode',{conversation:'main',modeId:p.modeId,revision:p.revision,slotRevision:p.slotRevision,characterMonologue:enabled});};
 const send=async(input={})=>{const id=input.id||randomUUID(),response=await post('/api/chat',{id,text:'日常聊天',...input});return{id,events:(await response.text()).trim().split('\n').map(JSON.parse)};};
 return{store,base,post,mode,toggle,send};
}
test('unrequested tagged content stays in its own panel and never becomes memory or search text',async t=>{
 const f=await fixture(t,async o=>{o.onMessageStart();o.onThinking('UPSTREAM');o.onDelta('前文。【monologue】TAGGED_ONLY【/monologue】回复');return{text:'前文。【monologue】TAGGED_ONLY【/monologue】回复',model:o.model};});
 const {id,events}=await f.send(),turn=f.store.get(id);assert.equal((await f.mode()).characterMonologue,false);
 assert.equal(turn.assistant_text,'前文。回复');assert.equal(JSON.parse(turn.monologue_json).blocks[0].text,'TAGGED_ONLY');assert.equal(JSON.parse(turn.thinking_json).blocks[0].text,'UPSTREAM');
 assert.equal(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),'前文。回复');
 f.store.memory.reconcile('main');assert.equal(f.store.searchMessages('main','TAGGED_ONLY').length,0);assert.ok(!JSON.stringify(f.store.memory.export()).includes('TAGGED_ONLY'));
});
test('per-conversation toggle is revisioned, retains persona/history and rejects wrong types',async t=>{
 const f=await fixture(t,async()=>({text:'ok'}));assert.equal((await f.mode()).characterMonologue,false);
 await f.send();const rev=f.store.conversationRevision('main');assert.equal((await f.toggle(true)).status,200);
 assert.equal((await f.mode()).characterMonologue,true);assert.equal(f.store.conversationRevision('main'),rev);assert.equal(f.store.conversationPersona(f.store.newConversation('other').id).characterMonologue,false);
 assert.equal((await f.post('/api/conversation-mode',{conversation:'main',modeId:null,revision:0,characterMonologue:false})).status,409);
 assert.equal((await f.post('/api/conversation-mode',{conversation:'main',modeId:null,revision:1,characterMonologue:'yes'})).status,400);
});
test('distinct live streams and persistence: no monologue in memory, statistics source, search or character count',async t=>{
 const f=await fixture(t,async o=>{o.onMessageStart();o.onThinking('UPSTREAM_SUMMARY');for(const x of (OPEN+'MONO_ONLY'+CLOSE+'正常正文。'))o.onDelta(x);return{text:OPEN+'MONO_ONLY'+CLOSE+'正常正文。',model:o.model,usage:{input_tokens:50,output_tokens:40}};});
 await f.toggle(true);const {id,events}=await f.send(),turn=f.store.get(id);
 assert.equal(turn.assistant_text,'正常正文。');assert.equal(JSON.parse(turn.monologue_json).blocks[0].text,'MONO_ONLY');assert.equal(JSON.parse(turn.monologue_json).blocks[0].complete,true);
 assert.equal(JSON.parse(turn.thinking_json).blocks[0].text,'UPSTREAM_SUMMARY');assert.ok(events.some(e=>e.type==='monologue'&&e.complete===true));assert.equal(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),'正常正文。');
 f.store.memory.reconcile('main');assert.ok(!JSON.stringify(f.store.memory.export()).includes('MONO_ONLY'));assert.equal(f.store.searchMessages('main','MONO_ONLY').length,0);
 assert.equal(f.store.page().characterCount,9);assert.ok(!JSON.stringify(f.store.writingContext('main')).includes('MONO_ONLY'));
 const call=f.store.usage()[0];assert.equal(call.metadata.characterMonologue,true);assert.equal(call.metadata.monologueChars,9);assert.equal(call.usage.output_tokens,40);
 const usage=await fetch(f.base+'/api/usage').then(r=>r.json());assert.equal(usage.budget.monologue.groups[0].calls,1);
});
test('bounded recent replay is private to enabled chat and drops edited or deleted material',async t=>{
 const f=await fixture(t,async o=>({model:o.model,text:OPEN+'MONO_'+o.messages.at(-1).content[0].text+CLOSE+'正文'}));await f.toggle(true);
 const ids=[];for(let i=0;i<4;i++)ids.push((await f.send({text:'TEST_'+i})).id);
 const pending=f.store.begin(randomUUID(),'下一轮');assert.ok(!JSON.stringify(f.store.context(pending)).includes('MONO_'));const context=JSON.stringify(f.store.recentMonologues(pending));
 assert.ok(context.includes('MONO_TEST_3'));assert.ok(context.includes('MONO_TEST_2'));assert.ok(!context.includes('MONO_TEST_1'));assert.ok(!context.includes('MONO_TEST_0'));
 assert.ok(!JSON.stringify(f.store.context(pending,false,{includeMonologue:false})).includes('MONO_'));
 const settings={purpose:'chat',conversation:'main',sourceTurnId:pending.id,characterMonologue:true};assert.ok(runtimePrompt(f.store,settings).includes('MONO_TEST_3'));assert.ok(!runtimePrompt(f.store,{...settings,purpose:'phone'}).includes('MONO_'));assert.ok(!runtimePrompt(f.store,{...settings,purpose:'writing'}).includes('MONO_'));
 f.store.fail(pending.id,'fixture');await f.toggle(false);assert.deepEqual(f.store.recentMonologues(pending),[]);
 await f.toggle(true);const last=f.store.get(ids.at(-1));f.store.changeMessage(last.id,'assistant','edit','修正正文',last.revision);const after=f.store.begin(randomUUID(),'编辑后');assert.ok(!JSON.stringify(f.store.recentMonologues(after)).includes('MONO_TEST_3'));
 assert.notEqual(JSON.parse(f.store.get(last.id).monologue_json).revision,f.store.get(last.id).revision);
});
test('tool continuation preserves signed blocks while independently splitting each message',async t=>{
 let calls=0;const f=await fixture(t,async o=>{calls++;o.onMessageStart();o.onThinking('SUMMARY_'+calls);
 if(calls===1)return{model:o.model,content:[{type:'thinking',thinking:'summary',signature:'SIGNED'},{type:'tool_use',id:'read',name:'read_notes',input:{}}],reason:'tool_use'};
 assert.equal(o.messages.at(-2).content[0].signature,'SIGNED');o.onDelta(OPEN+'回看后'+CLOSE+'回复');return{model:o.model,text:OPEN+'回看后'+CLOSE+'回复'};});
 await f.toggle(true);const {id}=await f.send();assert.equal(calls,2);assert.equal(f.store.get(id).assistant_text,'回复');assert.deepEqual(JSON.parse(f.store.get(id).monologue_json).blocks.map(b=>b.text),['回看后']);
});
test('an incomplete monologue after a write never retries the write and duplicate tools remain deduplicated',async t=>{
 let calls=0;const f=await fixture(t,async o=>{calls++;o.onMessageStart();if(calls<3)return{model:o.model,content:[{type:'tool_use',id:'note'+calls,name:'write_note',input:{text:'一张测试纸条'}}],reason:'tool_use'};o.onDelta(OPEN+'未结束的独白');return{model:o.model,text:OPEN+'未结束的独白'};});await f.toggle(true);const {events}=await f.send();assert.equal(events.at(-1).type,'failed');assert.equal(calls,3);assert.equal(f.store.entries('note').length,1);assert.equal(f.store.usage().length,3);
});
test('multiple assistant messages inside one subscription-style invocation reset parser without duplicate text',async t=>{
 const f=await fixture(t,async o=>{o.onMessageStart();o.onDelta('我先看看。');o.onMessageStart();o.onDelta(OPEN+'看完后的心情'+CLOSE+'看到了。');return{text:'我先看看。'+OPEN+'看完后的心情'+CLOSE+'看到了。',model:o.model};});
 await f.toggle(true);const {id}=await f.send();assert.equal(f.store.get(id).assistant_text,'我先看看。看到了。');assert.equal(JSON.parse(f.store.get(id).monologue_json).blocks.length,1);
});
test('no-tag reply succeeds; incomplete and interrupted monologues preserve data, never silently regenerate',async t=>{
 let calls=0;const f=await fixture(t,async o=>{calls++;if(calls===1){o.onDelta(OPEN+'未闭合');return{text:OPEN+'未闭合',model:o.model};}if(calls===2){o.onDelta(OPEN+'中断');throw Error('fixture disconnect');}return{text:'普通回复',model:o.model};});await f.toggle(true);
 const first=await f.send();assert.equal(first.events.at(-1).type,'failed');assert.equal(calls,1);assert.equal(f.store.get(first.id).assistant_text,'');assert.equal(JSON.parse(f.store.get(first.id).monologue_json).blocks[0].complete,false);
 const failed=await f.send({id:first.id,retry:true});assert.equal(failed.events.at(-1).type,'failed');assert.equal(JSON.parse(f.store.get(first.id).monologue_json).blocks[0].text,'中断');
 await f.send({id:first.id,retry:true});assert.equal(f.store.get(first.id).assistant_text,'普通回复');assert.equal(JSON.parse(f.store.get(first.id).monologue_json).blocks.length,0);assert.equal(calls,3);
});
test('regeneration replaces monologue and assistant deletion removes it',async t=>{
 let n=0;const f=await fixture(t,async()=>({text:OPEN+'MONO'+(++n)+CLOSE+'body'}));await f.toggle(true);const {id}=await f.send();const old=f.store.get(id);await f.send({id,regenerate:true,revision:old.revision});const latest=f.store.get(id);assert.equal(JSON.parse(latest.monologue_json).blocks[0].text,'MONO2');f.store.changeMessage(id,'assistant','delete',undefined,latest.revision);assert.equal(f.store.get(id).monologue_json,'');
});
test('background writing never receives monologue instructions or changes its output',async()=>{
 const store=openStore(':memory:');try{store.selectMode('main',null,0,undefined,true);await converse({store,settings:store.preferences(),conversation:'main',purpose:'writing',model:'claude-opus-5-5',messages:[{role:'user',content:'fixture'}],provider:async o=>{assert.ok(!o.system.includes('[角色独白'));return{text:'写作结果',model:o.model};}});assert.equal(store.usage()[0].metadata.characterMonologue,false);}finally{store.close();}
});
test('API emits assistant-message start before text and preserves full original signed response',async()=>{
 const order=[],events=[{type:'message_start',message:{model:'fixture'}},{type:'content_block_start',index:0,content_block:{type:'text',text:''}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:OPEN+'mono'+CLOSE+'body'}},{type:'message_stop'}];
 const result=await streamReply({model:'fixture',messages:[],onMessageStart:()=>order.push('start'),onDelta:()=>order.push('text'),request:async()=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''))});assert.deepEqual(order,['start','text']);assert.equal(result.content[0].text,OPEN+'mono'+CLOSE+'body');
});
test('usage compares new on/off cohorts per provider and model without charging subscription dollars or inferring legacy flags',()=>{
 const at=new Date().toISOString(),month=melbourneDay().slice(0,7),row=(id,m,extra={})=>({id,model:'claude-opus-5-5',purpose:'chat',created_at:at,status:'complete',usage:{input_tokens:100,output_tokens:80},metadata:m,...extra});
 const rows=[row('a',{characterMonologue:true,connection:'subscription',turnId:'one',monologueChars:20}),row('b',{characterMonologue:true,connection:'subscription',turnId:'one',monologueChars:10},{purpose:'chat:tool'}),row('c',{characterMonologue:false,connection:'api'}),row('old',{}),row('failed',{characterMonologue:true,connection:'api'},{status:'failed',usage:null})];
 const result=monologueUsage(rows,month);assert.equal(result.groups.length,3);const sub=result.groups.find(g=>g.connection==='subscription');assert.equal(sub.turns,1);assert.equal(sub.calls,2);assert.equal(sub.monologueChars,30);assert.equal(sub.outputTokens,160);assert.equal(sub.paidCost,null);assert.equal(result.groups.find(g=>g.enabled&&g.connection==='api').unknown,1);
 assert.equal(budgetReport({usage:()=>rows,preferences:()=>({})}).monologue.groups.length,3);
});
