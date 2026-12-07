import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createStoryMemory} from '../server/story-memory.mjs';
import {indexedCards} from '../server/memory-index.mjs';
import {sceneRetrievalQuery,sceneRetrievalLimits} from '../server/scene-retrieval.mjs';
import {runtimePrompt,converse} from '../server/space.mjs';
import {openStore} from '../server/store.mjs';

// Every source/card in these tests is synthetic, in a fresh in-memory DB.
// Explicit timestamps make the target too old for the existing recent fallback.
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE conversations(id TEXT PRIMARY KEY,deleted INTEGER NOT NULL DEFAULT 0,persona_json TEXT NOT NULL DEFAULT '{}');
  CREATE TABLE turns(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,conversation_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'complete',user_text TEXT NOT NULL DEFAULT '',assistant_text TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,user_deleted INTEGER NOT NULL DEFAULT 0,assistant_deleted INTEGER NOT NULL DEFAULT 0,proactive INTEGER NOT NULL DEFAULT 0);
  INSERT INTO conversations(id) VALUES ('main'),('other');`);
 const memory=createStoryMemory(db);memory.reconcile('main');memory.reconcile('other');let clock=0;
 const store={memory,get:id=>db.prepare('SELECT * FROM turns WHERE id=?').get(id),toolReceipts:()=>[],entries:()=>[],writingIndex:{brief:()=>[],select:()=>[]}};
 const turn=(user='',assistant='',options={})=>{
  const id=randomUUID(),at=new Date(Date.UTC(2000,0,2)+clock++*1000).toISOString();
  db.prepare('INSERT INTO turns(id,conversation_id,status,user_text,assistant_text,created_at,user_deleted,assistant_deleted,proactive) VALUES (?,?,?,?,?,?,?,?,?)').run(id,options.conversation||'main',options.status||'complete',user,assistant,at,options.userDeleted||0,options.assistantDeleted||0,options.proactive||0);
  return store.get(id);
 };
 const put=(title,body=title,options={})=>{
  const card=memory.put(options.conversation||'main',{kind:options.kind||'detail',key:randomUUID(),title,body,...options});
  const at=new Date(Date.UTC(2000,0,1)+clock++*1000).toISOString();
  if(card.id)db.prepare('UPDATE story_cards SET created_at=?,updated_at=? WHERE id=?').run(at,at,card.id);
  return card;
 };
 const bury=()=>{for(let i=0;i<24;i++)put('无关资料 '+i,'仅供测试的普通资料编号 '+i);};
 const prompt=(current,options={})=>runtimePrompt(store,{purpose:'chat',conversation:'main',sourceTurnId:current.id,...options});
 return {db,memory,store,turn,put,bury,prompt};
}
function memories(prompt){const text=prompt.split('当前故事的记忆（不适用于其他对话）：\n')[1];return text?JSON.parse(text.split('\n')[0]):[];}
const includes=(prompt,id)=>memories(prompt).some(card=>card.id===id);

test('short user message recalls an old card from the previous effective assistant tail without publishing that tail',t=>{
 const f=fixture(t),target=f.put('旧行程','SF Tech Week 行程包含两个同事与独有末尾资料。');f.bury();
 f.turn('上一句','助手正文中的 SF Tech Week，以及不应被复制进运行时的 UNTRUSTED_TAIL_SENTINEL。');
 const current=f.turn('然后呢','',{status:'pending'});
 assert.ok(!f.memory.context('main','然后呢').some(card=>card.id===target.id));
 const before=f.db.prepare('SELECT * FROM story_cards ORDER BY id').all(),result=f.prompt(current);
 assert.ok(includes(result,target.id));assert.ok(!result.includes('UNTRUSTED_TAIL_SENTINEL'));
 assert.deepEqual(f.db.prepare('SELECT * FROM story_cards ORDER BY id').all(),before);
});

test('continuation has no fabricated user query but follows the previous scene',t=>{
 const f=fixture(t),target=f.put('历史蓝图','AurelianGate 是已确认过的地方。'),control=f.put('系统按钮','继续按钮控制事件资料');f.bury();
 f.turn('上一句','我们站在 AurelianGate。');const current=f.turn('','',{status:'pending'});
 const result=f.prompt(current,{continuation:true});assert.ok(includes(result,target.id));assert.ok(!includes(result,control.id));assert.match(result,/"continuation":true/);
});

test('explicit user candidates outrank extensive incidental assistant and scene matches',t=>{
 const f=fixture(t),target=f.put('用户指定','AtlasVault 的确切资料。');
 const auxiliary=f.put('辅助地点','Borealis Aurora Orion Cedar Willow Maple birch pine elm ash oak juniper fir spruce poplar 与若干附带地点。');
 for(let i=0;i<90;i++)f.put('附带记录 '+i,'Borealis Aurora Orion Cedar Willow Maple birch pine elm ash oak juniper fir spruce poplar '+i);
 const query=sceneRetrievalQuery('我问的是 AtlasVault。',auxiliary.body,{valid:1,title:'Borealis Aurora Orion',body:auxiliary.body});
 const result=indexedCards(f.db,'main',query,80);assert.equal(result[0].id,target.id);
});

test('valid current scene title and bounded body select existing old details',t=>{
 const f=fixture(t),titleTarget=f.put('旧地点资料','CobaltAtrium 的旧细节。'),bodyTarget=f.put('旧物资料','CopperSeal 的独有细节。');f.bury();
 f.memory.put('main',{kind:'state',key:'story.current_scene',title:'CobaltAtrium',body:'本场景正在检查 CopperSeal。'});
 const current=f.turn('好的','',{status:'pending'}),result=f.prompt(current);
 assert.ok(includes(result,titleTarget.id));assert.ok(includes(result,bodyTarget.id));assert.ok(memories(result).some(card=>card.id==='current-state'));
});

test('invalidated scene evidence stops supplying retrieval hints',t=>{
 const f=fixture(t),target=f.put('过去的地点','IvoryWarehouse 的旧资料。');f.bury();
 const earlier=f.turn('IvoryWarehouse 场景来源','普通回复');f.memory.reconcile('main');
 const source=f.db.prepare("SELECT id,body FROM story_sources WHERE turn_id=? AND role='user' AND valid=1 LIMIT 1").get(earlier.id);
 f.memory.put('main',{kind:'state',key:'story.current_scene',title:'IvoryWarehouse',body:'我们在这里。',evidence:[{source:source.id,quote:source.body}]});
 f.db.prepare('UPDATE turns SET user_deleted=1 WHERE id=?').run(earlier.id);
 const result=f.prompt(f.turn('然后呢','',{status:'pending'}));assert.ok(!includes(result,target.id));assert.ok(!memories(result).some(card=>card.id==='current-state'));
});

test('deleted, failed, partial and proactive assistant text cannot replace the previous effective story reply',t=>{
 const f=fixture(t),target=f.put('有效地点','ValidOrchard 的既有资料。');
 const decoys=['DeletedPlace','UserDeletedPlace','FailedPlace','PartialPlace','BackgroundPlace'].map(key=>f.put(key,key+' 的资料。'));f.bury();
 f.turn('有效句子','ValidOrchard');f.turn('被删回复','DeletedPlace',{assistantDeleted:1});f.turn('被删用户句','UserDeletedPlace',{userDeleted:1});
 f.turn('失败句','FailedPlace',{status:'failed'});f.turn('未完句','PartialPlace',{status:'pending'});f.turn('','BackgroundPlace',{proactive:1});
 const result=f.prompt(f.turn('然后呢','',{status:'pending'}));assert.ok(includes(result,target.id));for(const card of decoys)assert.ok(!includes(result,card.id));
});

test('persona startSeq excludes older assistant hints and older sourced scene',t=>{
 const f=fixture(t),target=f.put('旧地点','OldPersonaPlace 的旧资料。');f.bury();
 const previous=f.turn('OldPersonaPlace 的场景','OldPersonaPlace');f.memory.reconcile('main');
 const source=f.db.prepare("SELECT id,body FROM story_sources WHERE turn_id=? AND role='user' LIMIT 1").get(previous.id);
 f.memory.put('main',{kind:'state',key:'story.current_scene',title:'OldPersonaPlace',body:'旧段落',evidence:[{source:source.id,quote:source.body}]});
 const current=f.turn('然后呢','',{status:'pending'});f.db.prepare('UPDATE conversations SET persona_json=? WHERE id=?').run(JSON.stringify({startSeq:current.seq}),'main');
 const result=f.prompt(current);assert.ok(!includes(result,target.id));assert.ok(!memories(result).some(card=>card.id==='current-state'));
});

test('regenerating an earlier turn does not use a later assistant reply',t=>{
 const f=fixture(t),past=f.put('早期地点','EarlierKey 的资料。'),future=f.put('后续地点','FutureKey 的资料。');f.bury();
 f.turn('早期','EarlierKey');const current=f.turn('然后呢','',{status:'pending'});f.turn('之后','FutureKey');
 const result=f.prompt(current);assert.ok(includes(result,past.id));assert.ok(!includes(result,future.id));
});

test('other conversations cannot contribute assistant hints or a foreign sourceTurnId query',t=>{
 const f=fixture(t),target=f.put('本故事资料','ForeignHint 的旧资料。'),other=f.put('另一故事资料','ForeignHint 的另一份资料。',{conversation:'other'});f.bury();
 f.turn('本故事上一句','普通内容');const current=f.turn('然后呢','',{status:'pending'}),foreign=f.turn('ForeignHint','ForeignHint',{conversation:'other'});
 const result=f.prompt(current);assert.ok(!includes(result,target.id));assert.ok(!includes(result,other.id));
 const bad=f.prompt(foreign);assert.ok(!includes(bad,target.id));assert.ok(!includes(bad,other.id));
});

// Live policy (2026-10-24, spec 5.2): cold only lowers the prior, so a cold card
// the scene points to comes back; unconfirmed cards still never do.
test('scene retrieval brings a cold card back but keeps unconfirmed cards outside automatic context; explicit recall still finds cold cards',t=>{
 const f=fixture(t),cold=f.put('冷存地点','PolarArchive 的独有资料。'),review=f.put('待确认地点','PolarArchive 的未确认资料。',{status:'review'});f.bury();
 const meta=f.memory.lifecycle.enrich(cold).lifecycle;
 f.memory.lifecycle.edit('main',{id:cold.id,action:'lifecycle-activity',activity:'cold',lifecycleRevision:meta.revision});
 f.turn('上一句','PolarArchive');const result=f.prompt(f.turn('然后呢','',{status:'pending'}));
 assert.ok(includes(result,cold.id));assert.ok(!includes(result,review.id));assert.ok(f.memory.recall('main','PolarArchive').some(card=>card.id===cold.id));
});

// Live policy: the confirmed plan now arrives as a commitment line (spec 6.3)
// with its full wording, instead of a whole plan card.
test('existing canon, pinned, scene, progress and confirmed-plan layers remain with whole-card 9000-character budget',t=>{
 const f=fixture(t),target=f.put('深处资料','AmberLibrary。'+('原有独立细节。'.repeat(240)).slice(0,1720)+'末尾必须完整保留。');f.bury();
 const canon=f.put('固定设定','固定设定内容。',{kind:'canon'}),pinned=f.put('重点资料','重点保留的资料。');
 const meta=f.memory.lifecycle.enrich(pinned).lifecycle;f.memory.lifecycle.edit('main',{id:pinned.id,action:'lifecycle-activity',activity:'pinned',lifecycleRevision:meta.revision});
 const plan=f.put('已确认计划','重要且未完成的计划。',{kind:'plan'}),prior=f.turn('本场景来源','AmberLibrary');f.memory.reconcile('main');
 const source=f.db.prepare("SELECT id,body FROM story_sources WHERE turn_id=? AND role='user' LIMIT 1").get(prior.id);
 f.memory.put('main',{kind:'state',key:'story.current_scene',title:'稳定书签',body:'本场景内容。',evidence:[{source:source.id,quote:source.body}]});
 const result=memories(f.prompt(f.turn('然后呢','',{status:'pending'})));
 for(const card of [canon,pinned,target])assert.ok(result.some(item=>item.id===card.id),card.title);
 assert.match(result.find(item=>item.id==='commitments')?.text||'',/\[计划·待进行\] 重要且未完成的计划。/,plan.title);
 assert.ok(result.some(card=>card.id==='current-state'));assert.ok(result.some(card=>card.id==='story-progress'));
 assert.equal(result.find(card=>card.id===target.id).text,target.body);assert.ok(JSON.stringify(result).length<=9000);
});

test('phone and background purposes do not borrow scene hints from the latest main-chat reply',t=>{
 const f=fixture(t),target=f.put('主聊天资料','MainChatOnlyKey 的资料。'),phone=f.put('电话查找','PhoneOnlyKey 的资料。');f.bury();
 f.turn('上一句','MainChatOnlyKey');const current=f.turn('然后呢','',{status:'pending'});
 for(const purpose of ['phone','writing','review','proactive']){
  const result=f.prompt(current,{purpose,memoryQuery:purpose==='phone'?'PhoneOnlyKey':undefined});
  assert.ok(!includes(result,target.id),purpose);if(purpose==='phone')assert.ok(includes(result,phone.id));
 }
});

test('auxiliary clues have hard character limits and do not inherit invalid bookmarks',()=>{
 const q=sceneRetrievalQuery('当前用户完整关键词','OldPrefixKey'+'.'.repeat(900)+'TailKey',{valid:1,title:'S'.repeat(200),body:'B'.repeat(700)+'OutOfSceneKey'});
 assert.equal(q.user,'当前用户完整关键词');assert.equal(q.assistant.length,sceneRetrievalLimits.assistantTail);
 assert.ok(!q.assistant.includes('OldPrefixKey'));assert.ok(q.assistant.includes('TailKey'));assert.ok(!q.scene.includes('OutOfSceneKey'));
 assert.equal(sceneRetrievalQuery('user','tail',{valid:0,title:'InvalidScene',body:'InvalidScene'}).scene,'');
});

test('deleted or pre-persona current text is not repurposed as a search query',t=>{
 const f=fixture(t),target=f.put('不应查询的旧资料','DeletedCurrentKey 的资料。');f.bury();
 const deleted=f.turn('DeletedCurrentKey','',{status:'pending',userDeleted:1});assert.ok(!includes(f.prompt(deleted),target.id));
 const old=f.turn('DeletedCurrentKey','',{status:'pending'}),newer=f.turn('新的开始','',{status:'pending'});
 f.db.prepare('UPDATE conversations SET persona_json=? WHERE id=?').run(JSON.stringify({startSeq:newer.seq}),'main');
 assert.ok(!includes(f.prompt(old),target.id));
});

test('exact current-user aliases retain priority over auxiliary words absent from the canonical identity card',t=>{
 const f=fixture(t),identity=f.put('CanonicalPerson 身份','此人的既有身份。',{key:'character.identity.CanonicalPerson'});
 const entity=f.db.prepare('SELECT entity_id FROM story_card_entities WHERE card_id=?').get(identity.id).entity_id;
 f.db.prepare('INSERT INTO story_entity_aliases VALUES (?,?,?)').run('main','character.identity.aliasperson',entity);
 for(let i=0;i<20;i++)f.put('辅助资料 '+i,'AuxiliaryPlace AuxiliaryPerson 很多现有资料。'+i);
 const q=sceneRetrievalQuery('AliasPerson','AuxiliaryPlace AuxiliaryPerson',{valid:1,title:'AuxiliaryPlace',body:'AuxiliaryPerson'});
 assert.equal(indexedCards(f.db,'main',q)[0].id,identity.id);
});

test('scene-assisted ordinary chat completes with one mock provider call and never adds assistant clues to the request as a new fact',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 const target=store.memory.put('main',{kind:'detail',title:'旧资料',key:'old-detail',body:'MockSceneKey 的已确认旧资料。'});
 const prior=store.begin(undefined,'上一句','main');store.complete(prior.id,'MockSceneKey，以及 PRIVATE_ASSISTANT_TAIL_SENTINEL。','fixture',null);
 const current=store.begin(undefined,'然后呢','main');let calls=0,sent;
 await converse({store,model:'fixture',apiKey:'fixture',settings:{connection:'api',model:'fixture',modeSlots:[],characterMonologue:false},conversation:'main',sourceTurnId:current.id,messages:store.context(current),readOnly:true,provider:async options=>{calls++;sent=options;return {text:'测试回复。',model:'fixture',reason:'end_turn',content:[{type:'text',text:'测试回复。'}]};}});
 assert.equal(calls,1);const runtime=JSON.stringify(sent.messages.at(-1));assert.ok(runtime.includes(target.body));assert.ok(!runtime.includes('PRIVATE_ASSISTANT_TAIL_SENTINEL'));
 assert.equal(store.memory.list('main').filter(card=>card.status==='active').length,1);
});
