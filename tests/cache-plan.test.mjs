import test from 'node:test';
import assert from 'node:assert/strict';
import {cachePlan,cacheMetrics,cacheStrategy} from '../server/cache-plan.mjs';
import {openStore} from '../server/store.mjs';
import {converse} from '../server/space.mjs';
import {streamReply} from '../server/anthropic.mjs';
import {budgetReport} from '../server/budget.mjs';

test('changing runtime suffix preserves cached history, attachments and source objects',()=>{
  const messages=[{role:'user',content:'past'},{role:'assistant',content:'reply'},{role:'user',content:[{type:'image',source:{type:'base64',media_type:'image/jpeg',data:'fixture'}},{type:'text',text:'look'}]}];
  const original=JSON.stringify(messages),a=cachePlan('persona',messages,[],'time A'),b=cachePlan('persona',messages,[],'time B');
  assert.deepEqual(a.messages.slice(0,-1),b.messages.slice(0,-1));
  assert.equal(a.metadata.stableHash,b.metadata.stableHash);
  assert.equal(a.messages.at(-1).content[0].source.data,'fixture');
  assert.equal(a.messages.at(-1).content[1].text,'look');
  assert.ok(a.messages.at(-1).content.every(x=>!x.cache_control));
  assert.equal(JSON.stringify(messages),original);
  assert.notEqual(cachePlan('other persona',messages,[]).metadata.stableHash,a.metadata.stableHash);
  assert.notEqual(cachePlan('persona',messages,[{name:'other'}]).metadata.stableHash,a.metadata.stableHash);
});

test('next turn can find an earlier history breakpoint; sliding and edits do not pretend to match',()=>{
  const history=Array.from({length:4},(_,i)=>({role:i%2?'assistant':'user',content:`text${i}`}));
  const a=cachePlan('stable',[...history,{role:'user',content:'new'}],[],'clock 1');
  const b=cachePlan('stable',[...history,{role:'user',content:'new'},{role:'assistant',content:'answer'},{role:'user',content:'next'}],[],'clock 2');
  const clean=items=>items.map(m=>({role:m.role,content:typeof m.content==='string'?m.content:m.content.map(x=>x.text).join('')}));
  assert.deepEqual(clean(a.messages.slice(0,4)),clean(b.messages.slice(0,4)));
  assert.notEqual(cachePlan('stable',[...history.slice(2),{role:'user',content:'new'}],[]).metadata.historyHeadHash,a.metadata.historyHeadHash);
});

test('timestamps stay available outside the stable system and never alter saved messages',async t=>{
  const store=openStore(':memory:');t.after(()=>store.close());
  const messages=[{role:'user',content:'hello'}];let sent;
  await converse({store,settings:{...store.preferences(),timestamps:true},messages,conversation:'main',model:'test',provider:async a=>{sent=a;return{text:'hello',model:'test'};}});
  assert.ok(!sent.system.includes('本次请求开始时间'));
  assert.ok(JSON.stringify(sent.messages).includes('本次请求开始时间'));
  assert.ok(JSON.stringify(sent.messages).includes('不得在回复中复制'));
  assert.deepEqual(messages,[{role:'user',content:'hello'}]);
  assert.equal(sent.automaticCache,false);
  assert.equal(store.usage()[0].metadata.cacheStrategy,cacheStrategy);
});

test('wire request disables trailing automatic cache; mixed read/write token ratios stay truthful',async()=>{
  let wire;const plan=cachePlan('stable',[{role:'user',content:'past'},{role:'assistant',content:'reply'},{role:'user',content:'now'}],[],'clock');
  await streamReply({apiKey:'fake',model:'test',system:'stable',...plan,request:async(_,a)=>{wire=JSON.parse(a.body);return new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\ndata: {"type":"message_stop"}\n\n');}});
  assert.equal(wire.cache_control,undefined);assert.ok(wire.system[0].cache_control);
  assert.equal(wire.system[0].cache_control.ttl,'1h');
  assert.equal(wire.messages[1].content[0].cache_control.ttl,'1h');
  assert.ok(wire.messages[2].content.every(b=>!b.cache_control));
  assert.deepEqual(cacheMetrics({input_tokens:100,cache_read_input_tokens:700,cache_creation_input_tokens:200,cache_creation:{ephemeral_1h_input_tokens:50}}),{input:100,read:700,write:200,miss:300,total:1000,hour:50,five:0,unknown:150,hit:.7,hitRate:.7,missRate:.3});
  assert.equal(cacheMetrics(null),null);
});

test('rolling monologue and continuation keep prior cached history and system identical; regeneration stays read-only',async t=>{
  const store=openStore(':memory:');t.after(()=>store.close());store.selectMode('main',null,0,undefined,true);
  const complete=(turn,n)=>{store.saveMonologue(turn.id,turn.revision,[{text:'PRIVATE_MONO_'+n,complete:true}]);store.complete(turn.id,'BODY_'+n,'test',null);};
  for(let n=0;n<3;n++)complete(store.begin(undefined,'USER_'+n,'main'),n);
  let sent;const provider=async o=>{sent=structuredClone({system:o.system,messages:o.messages,tools:o.tools});return{text:'BODY_3',model:'test'};};
  const current=store.begin(undefined,'USER_3','main');
  const call=extra=>converse({store,settings:store.preferences(),conversation:'main',sourceTurnId:current.id,messages:store.context(current),model:'test',provider,...extra});
  await call();const normal=sent,clean=messages=>messages.map(m=>({...m,content:typeof m.content==='string'?m.content:m.content.map(b=>b.text).join('')}));
  assert.ok(!JSON.stringify(normal.messages.slice(0,-1)).includes('PRIVATE_MONO_'));
  assert.match(JSON.stringify(normal.messages.at(-1)),/PRIVATE_MONO_2/);
  assert.doesNotMatch(JSON.stringify(normal.messages.at(-1)),/PRIVATE_MONO_0/);
  await call({continuation:true});assert.equal(sent.system,normal.system);assert.deepEqual(sent.tools,normal.tools);
  assert.match(sent.messages.at(-1).content.at(-1).text,/"continuation":true/);
  await call();assert.match(sent.messages.at(-1).content.at(-1).text,/"continuation":false/);
  await call({readOnly:true});assert.deepEqual(sent.tools,normal.tools);assert.equal(sent.system,normal.system);
  const policy=sent.messages.at(-1).content.at(-1).text.split('本轮工具权限').at(-1);
  assert.match(policy,/"readOnly":true/);assert.doesNotMatch(policy,/"write_note"/);
  complete(current,3);const next=store.begin(undefined,'USER_4','main');
  await converse({store,settings:store.preferences(),conversation:'main',sourceTurnId:next.id,messages:store.context(next),model:'test',provider});
  assert.deepEqual(clean(sent.messages.slice(0,normal.messages.length-1)),clean(normal.messages.slice(0,-1)));
  assert.match(JSON.stringify(sent.messages.at(-1)),/PRIVATE_MONO_3/);assert.doesNotMatch(JSON.stringify(sent.messages.at(-1)),/PRIVATE_MONO_1/);
  assert.ok(!JSON.stringify(store.context(next)).includes('PRIVATE_MONO_'));
});

test('cache diagnostics compare the whole previous breakpoint and persist only hashes, including middle edits',t=>{
  const store=openStore(':memory:');t.after(()=>store.close());
  const history=Array.from({length:4},(_,i)=>({role:i%2?'assistant':'user',content:'TEXT_'+i}));
  const record=messages=>{const plan=cachePlan('stable',messages,[]);const id=store.startUsage('test','chat','main',plan.metadata);store.updateUsage(id,'test',{input_tokens:1},'complete');return store.usage().find(r=>r.id===id).metadata;};
  const first=record([...history,{role:'user',content:'NEXT'}]);assert.equal(first.historyPrefixChanged,null);assert.equal(first.historyPrefixHashes,undefined);
  const second=record([...history,{role:'user',content:'NEXT'},{role:'assistant',content:'ANSWER'},{role:'user',content:'MORE'}]);assert.equal(second.historyPrefixChanged,false);
  const edited=structuredClone(history);edited[2].content='EDITED_MIDDLE';const third=record([...edited,{role:'user',content:'NEXT'},{role:'assistant',content:'ANSWER'},{role:'user',content:'MORE'}]);
  assert.equal(third.historyHeadChanged,false);assert.equal(third.stableChanged,false);assert.equal(third.historyPrefixChanged,true);
  assert.ok(!JSON.stringify(third).includes('EDITED_MIDDLE'));
});

test('cache report separates all calls from comparable chat and requested TTL from reported TTL',()=>{
  const at=new Date().toISOString(),rows=[];
  const add=(purpose,metadata,usage)=>rows.push({id:String(rows.length),model:'claude-opus-5-5',purpose,created_at:at,status:'complete',metadata:{connection:'api',cacheStrategy,configurationChanged:false,cacheTtl:'1h-system+1h-history',...metadata},usage});
  add('chat',{previousGapSeconds:30,stableChanged:false,historyPrefixChanged:false},{input_tokens:10,cache_read_input_tokens:900,cache_creation_input_tokens:90,cache_creation:{ephemeral_5m_input_tokens:90}});
  add('chat',{previousGapSeconds:30,stableChanged:false,historyHeadChanged:false,historyPrefixChanged:true},{input_tokens:100,cache_creation_input_tokens:900});
  add('chat:tool',{}, {input_tokens:10,cache_read_input_tokens:990});
  add('writing',{}, {input_tokens:1000});
  add('chat',{connection:'subscription'}, {cache_read_input_tokens:9000000});
  add('chat',{cacheStrategy:'anchored-v3',previousGapSeconds:30,stableChanged:false,historyHeadChanged:false}, {cache_read_input_tokens:9000000});
  const cache=budgetReport({usage:()=>rows,preferences:()=>({})}).cache;
  assert.equal(cache.strategy,cacheStrategy);assert.equal(cache.reportedCalls,4);assert.equal(cache.hitRate,1890/4000);
  assert.equal(cache.scopes.chat.calls,2);assert.equal(cache.scopes.chat.hitRate,.45);assert.equal(cache.scopes.continuousChat.calls,1);assert.equal(cache.scopes.continuousChat.hitRate,.9);
  assert.equal(cache.scopes.tool.hitRate,.99);assert.equal(cache.scopes.background.hitRate,0);
  const current=cache.cohorts.find(c=>c.strategy===cacheStrategy&&c.connection==='api');assert.deepEqual(current.reportedWrites,{hour:0,five:90,unknown:900});assert.equal(current.shorterWriteCalls,1);assert.equal(current.conditions['历史前缀变化'],1);
  assert.equal(cache.cohorts.find(c=>c.strategy==='anchored-v3').conditions['旧记录未校验完整前缀'],1);
  assert.deepEqual(cacheMetrics({cache_read_input_tokens:100}).unknown,0);
});
