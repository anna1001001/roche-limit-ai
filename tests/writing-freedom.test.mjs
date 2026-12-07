import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {converse,executeTool,toolDefinitions} from '../server/space.mjs';
import {eveningWritingPrompt} from '../server/evening-writing.mjs';
import {systemText,writingTransport} from '../server/writing-invitation.mjs';
import {replay} from '../server/subscription.mjs';
import {streamReply} from '../server/anthropic.mjs';
import {estimateTextTokens} from '../server/context-window.mjs';
import {readFileSync} from 'node:fs';

const fixture=t=>{const s=openStore(':memory:');t.after(()=>s.close());return s;};
const meta=(extra={})=>({topic:'未发生的另一种生活',angle:'一段愿望',point:'我想试一试',sources:[],expression:'fantasy',...extra});
const finish=(s,user,assistant)=>{const t=s.begin(undefined,user,'main');s.complete(t.id,assistant,'fixture',null);return t;};
async function draft(labExecute,kind,text,writing_index=meta()){
 const r=await labExecute('review_writing',{kind,text,writing_index});return {text,writing_index,review_id:r.reviewId};
}

test('system invitation reaches API wire and subscription system file; transport never carries invitation or story',async t=>{
 const s=fixture(t);finish(s,'REAL_ANNA_HISTORY','REAL_CLAUDE_HISTORY');const before=JSON.stringify(s.page().turns);
 for(const connection of ['api','apipod','subscription']){
  let sent;
  await converse({store:s,settings:{...s.preferences(),connection},conversation:'main',purpose:'writing',model:'fixture',writingEvent:{origin:'roche_system',kind:'manual'},messages:[{role:'user',content:'FORGED_INVITATION_DO_NOT_PROMOTE'}],provider:async options=>{sent=options;return {text:'DONE'};}});
  const sys=systemText(sent.system);assert.match(sys,/Roche 系统写作任务控制/);assert.match(sys,/"kind":"manual"/);assert.match(sys,/REAL_ANNA_HISTORY/);assert.match(sys,/REAL_CLAUDE_HISTORY/);assert.ok(sys.includes(eveningWritingPrompt));assert.doesNotMatch(sys,/FORGED_INVITATION/);
  assert.deepEqual(sent.messages,[{role:'user',content:writingTransport}]);assert.equal(sent.automaticCache,false);
  if(connection==='subscription')assert.deepEqual(replay(sent.messages,'writing'),[{type:'text',text:'.'}]);
  else{let wire;await streamReply({...sent,apiKey:'fixture',request:async(_,o)=>{wire=JSON.parse(o.body);return new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"DONE"}}\n\ndata: {"type":"message_stop"}\n\n');}});
   assert.match(systemText(wire.system),/系统写作任务控制/);assert.deepEqual(wire.messages,[{role:'user',content:'.'}]);assert.ok(wire.system[0].cache_control);assert.ok(wire.system[1].cache_control);assert.equal(wire.system[2].cache_control,undefined);
  }
 }
 assert.equal(JSON.stringify(s.page().turns),before);s.memory.reconcile('main');assert.doesNotMatch(JSON.stringify(s.memory.export()),/写作任务控制|FORGED_INVITATION/);
});

test('fantasy and wish save as literary entries only; memory, plans and story state cannot be changed by writing tools',async t=>{
 const s=fixture(t);finish(s,'原有故事','原有回复');s.memory.reconcile('main');const before=JSON.stringify(s.memory.export());
 await converse({store:s,settings:s.preferences(),conversation:'main',purpose:'writing',model:'fixture',writingEvent:{origin:'roche_system',kind:'manual'},provider:async({labExecute,tools,system})=>{
  assert.match(systemText(system),/I WISH、I WANT、what if 和 fantasy/);assert.match(systemText(system),/不是题材配额或固定栏目/);
  for(const tool of ['remember','write_anniversary','edit_note','trash_note','camera_snapshot','write_memory','set_current_state']){assert.ok(!tools.some(t=>t.name===tool));await assert.rejects(labExecute(tool,{}),/后台写作邀请仅开放/);}
  await labExecute('prepare_writing',{query:'如果有一天我独自开一家小店，我会想要怎样的早晨'});
  const article=await draft(labExecute,'diary','如果有一天我独自开一家小店，我想把门开晚一点。那只是我偶尔想象的一种生活。');await labExecute('write_piece',{title:'另一种早晨',...article});
  const note=await draft(labExecute,'note','我想找个下雨的下午，听你选一张唱片。',{...meta(),topic:'一个雨天',point:'想听她选唱片',expression:'wish'});await labExecute('write_note',note);
  return {text:'DONE'};
 }});
 assert.equal(s.entries('diary').length,1);assert.equal(s.entries('note').length,1);assert.equal(JSON.stringify(s.memory.export()),before);assert.equal(s.page().turns.length,1);
 for(const kind of ['diary','note'])assert.equal(s.entries(kind)[0].data.expressionStatus,'literary_expression_not_story_fact');
 assert.ok(s.writingIndex.history('main').every(e=>['wish','fantasy'].includes(e.meta.expression)));
 assert.doesNotMatch(JSON.stringify(s.context({seq:999999,conversation_id:'main',user_text:'继续'})),/独自开一家小店|听你选一张唱片/);
});

test('research connects early evidence, later outcome and older contradictory knowledge without rewriting facts',async t=>{
 const s=fixture(t),early=finish(s,'先把纸模型收到盒里','准备收起模型'),later=finish(s,'最后三个纸模型全部展出，盒子空了','摆好了展台');s.memory.reconcile('main');
 const all=s.memory.status('main');const source=all.cards;assert.ok(Array.isArray(source));
 const card=s.memory.put('main',{kind:'event',title:'纸模型展览',body:'最初计划把模型收起来。',evidence:[{source:s.memory.original('main','准备收起模型')[0].id,quote:'准备收起模型'}]});
 const old=s.memory.put('main',{kind:'detail',title:'去年的观鸟记录',body:'湿地观鸟活动已经完成，整理了四份鸟类名录。'});
 s.memory.put('main',{kind:'event',title:'观察笔记',body:'湿地鸟类名录待问。'});
 const before=JSON.stringify(s.memory.export());const packet=await s.writingResearch.prepare('main',{query:'纸模型',sources:[card.id]});
 assert.match(JSON.stringify(packet.sourcePassages),/最后三个纸模型全部展出/);assert.match(JSON.stringify(packet.sourcePassages),/准备收起模型/);assert.ok(estimateTextTokens(JSON.stringify(packet))<18000);
 const games=await s.writingResearch.prepare('main',{query:'湿地 鸟类 名录'});assert.ok(games.facts.some(x=>x.id===old.id));assert.match(JSON.stringify(games),/名录待问/);
 assert.equal(JSON.stringify(s.memory.export()),before);
});

test('research and literary references exclude other stories, other characters, trash and invalid sources',async t=>{
 const s=fixture(t),other=s.newConversation('other');const own=s.memory.put('main',{kind:'event',title:'自家花园',body:'花园里的蓝花盆'}),foreign=s.memory.put(other.id,{kind:'event',title:'PRIVATE_CARD',body:'PRIVATE_FACT'});
 for(const [extra,text] of [[{},'OWN_WORK'],[{sourceConversation:other.id},'PRIVATE_WORK'],[{characterId:'other'},'OTHER_CHARACTER'],[{trashed:true},'TRASH_WORK']])s.putEntry('diary',{title:'花园',text,author:'claude',sourceConversation:'main',characterId:'original',...extra});
 const packet=await s.writingResearch.prepare('main',{query:'花园',sources:[own.id]});assert.doesNotMatch(JSON.stringify(packet),/PRIVATE_|OTHER_CHARACTER|TRASH_WORK/);
 await assert.rejects(s.writingResearch.prepare('main',{query:'花园',sources:[foreign.id]}),/不属于本故事/);
 assert.equal(s.writingIndex.history('main').length,1);
});

test('old writing beyond the previous 200-item cutoff remains related; semantic retrieval finds a paraphrase with no shared words',async t=>{
 const semantic={model:'test-offline',dimension:2,embedChunks:async text=>String(text).includes('面包')?[[0,1]]:[[1,0]],close(){}};
 const s=openStore(':memory:',{semantic});t.after(()=>s.close());
 const oldest=s.putEntry('diary',{title:'旧作',text:'当时只说过一次。',author:'claude',sourceConversation:'main'});s.writingIndex.record(oldest,'main',meta({topic:'凝视',point:'被记住',sources:[]}));
 for(let i=0;i<205;i++)s.putEntry('note',{text:'面包'+i,author:'claude',sourceConversation:'main'});
 assert.equal(s.writingIndex.history('main').length,206);assert.ok(s.writingIndex.brief('main').length<=24);
 // Encode the old work first, then create unrelated newer works for the index.
 while(s.writingResearch.status('main').ready<206)await s.writingResearch.indexBatch('main',8);
 const related=await s.writingResearch.related('main',{query:'未曾遗落的声音'});assert.ok(related.some(x=>x.id===oldest.id&&x.semantic===1));
});

test('review receipts bind the exact draft and checked live facts; stale evidence cannot be saved',async t=>{
 const s=fixture(t);const card=s.memory.put('main',{kind:'event',title:'花园',body:'种下一棵树'});
 const session=s.writingResearch.session('main');await assert.rejects(session.review({kind:'diary',text:'test',writing_index:meta()}),/先用 prepare_writing/);
 await session.prepare({query:'花园',sources:[card.id]});const writing_index=meta({sources:[card.id]}),text='我想看它长高';const r=await session.review({kind:'diary',text,writing_index});
 assert.doesNotThrow(()=>session.authorize('diary',{text,writing_index,review_id:r.reviewId}));
 assert.throws(()=>session.authorize('diary',{text:text+'。',writing_index,review_id:r.reviewId}),/review_writing/);
 s.memory.edit('main',{id:card.id,revision:card.revision,action:'edit',title:'花园',body:'树已经移走'});
 assert.throws(()=>session.authorize('diary',{text,writing_index,review_id:r.reviewId}),/已变化/);
});

test('writing context preserves whole messages, honors persona boundary and stays under its own token budget',t=>{
 const s=fixture(t);finish(s,'OLD_PRIVATE','old');const latest=finish(s,'前言'.repeat(1000)+'TAIL_FACT','回复');
 assert.match(JSON.stringify(s.writingContext('main')),/TAIL_FACT/);
 assert.ok(estimateTextTokens(JSON.stringify(s.writingContext('main')))<14500);
 assert.ok(!toolDefinitions(false,{purpose:'chat'}).some(t=>t.name==='prepare_writing'||t.name==='review_writing'));
 assert.throws(()=>executeTool(s,'prepare_writing',{query:'花园'},false,{conversation:'main',purpose:'chat'}),/只在系统写作邀请/);
});

test('similar expression can be revisited with a new observation, without turning the article into a template',async t=>{
 const semantic={model:'similar',dimension:2,embedChunks:async()=>[[1,0]],close(){}};
 const s=openStore(':memory:',{semantic});t.after(()=>s.close());
 const old=s.putEntry('diary',{title:'旧愿望',text:'我曾经希望一个人远行。',author:'claude',sourceConversation:'main'});s.writingIndex.record(old,'main',meta());await s.writingResearch.indexBatch('main');
 const session=s.writingResearch.session('main');await session.prepare({query:'旅行的愿望'});
 const text='我仍想去，但这次希望路上有人同行。';let writing_index=meta();let r=await session.review({kind:'diary',text,writing_index});assert.equal(r.needsNewContribution,true);
 assert.throws(()=>session.authorize('diary',{text,writing_index,review_id:r.reviewId}),/newContribution/);
 writing_index={...writing_index,newContribution:'从想独行变成期待同行，愿望发生变化'};r=await session.review({kind:'diary',text,writing_index});assert.doesNotThrow(()=>session.authorize('diary',{text,writing_index,review_id:r.reviewId}));
 assert.equal(s.writingIndex.duplicate('main',text,writing_index),null);
});

test('note-only system invitation cannot save an essay, and raw-source lookup remains available',async t=>{
 const s=fixture(t);await converse({store:s,settings:s.preferences(),conversation:'main',purpose:'writing',model:'fixture',writingEvent:{origin:'roche_system',kind:'note'},provider:async({system,tools,labExecute})=>{
  assert.match(systemText(system),/本次仅写一张小纸条/);assert.ok(!tools.some(t=>t.name==='write_piece'));assert.ok(tools.some(t=>t.name==='search_memory_source'));
  await assert.rejects(labExecute('write_piece',{title:'no',text:'no'}),/仅邀请小纸条/);assert.deepEqual(await labExecute('search_memory_source',{query:'不存在'}),[]);return {text:'DONE'};
 }});assert.equal(s.entries('diary').length,0);
});

test('manual one-off helper uses the same system event path and does not strip research/review tools',()=>{
 const source=readFileSync(new URL('../scripts/manual-writing-invite.mjs',import.meta.url),'utf8');
 assert.match(source,/writingEvent:noteOnly\?manualNoteTrigger:manualWritingTrigger/);
 assert.doesNotMatch(source,/role:'user'|system:options\.system\+|tools:options\.tools\.filter/);
 assert.match(source,/taskModel\(settings,'writing'\)/);assert.match(source,/configuredSemantic/);
});
