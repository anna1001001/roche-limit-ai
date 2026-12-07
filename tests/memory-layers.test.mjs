import test from 'node:test';import assert from 'node:assert/strict';import {openStore} from '../server/store.mjs';import {memorySchema} from '../server/memory-curator.mjs';
const setup=t=>{const s=openStore(':memory:');s.memory.reconcile('main');t.after(()=>s.close());return s;};
test('agreements have an independent lifecycle and retain evidence when reclassified',t=>{
 const s=setup(t),turn=s.begin(undefined,'以后有分歧我们直接说');s.complete(turn.id,'答应了','fixture',null);const src=s.memory.stageSelection('main',{turnId:turn.id,role:'user',text:turn.user_text}).source;
 const p=s.memory.put('main',{kind:'plan',title:'长期沟通约定',body:src.body,evidence:[{source:src.id,quote:src.body}]});const a=s.memory.reclassify('main',{id:p.id,revision:p.revision,kind:'agreement'});
 assert.equal(a.kind,'agreement');assert.equal(a.lifecycle.plan_status,'');assert.equal(a.lifecycle.agreement_status,'active');assert.equal(s.memory.status('main').plans.length,0);assert.equal(s.memory.evidence('main',a.id).sources.length,1);assert.equal(s.memory.evidence('main',a.id).versions[0].revision,1);
 s.memory.lifecycle.edit('main',{id:a.id,lifecycleRevision:a.lifecycle.revision,action:'lifecycle-agreement',status:'ended'});assert.equal(s.memory.context('main','长期沟通约定').some(c=>c.id===a.id),false);assert.equal(s.memory.recall('main','长期沟通约定')[0].agreementStatus,'已结束');
 assert.ok(memorySchema.properties.cards.items.properties.kind.enum.includes('agreement'));
});
test('every memory origin and kind can be cooled manually, including canon and pending plans',t=>{
 const s=setup(t);for(const kind of ['canon','detail','event','agreement','plan']){const p=s.memory.put('main',{kind,title:'测试 '+kind,body:'独有检索词 '+kind,key:kind==='detail'?'character.identity.fixture':kind});const card=s.memory.list('main').find(c=>c.id===p.id);s.memory.lifecycle.edit('main',{id:p.id,lifecycleRevision:card.lifecycle.revision,action:'lifecycle-activity',activity:'cold'});assert.ok(!s.memory.context('main','独有检索词').some(r=>r.id===p.id));assert.ok(s.memory.recall('main','独有检索词').some(r=>r.id===p.id));assert.equal(s.memory.list('main').find(c=>c.id===p.id).lifecycle.activity,'cold');}
});
test('core memory classification applies equally to a selected card and an automatic card',t=>{
 const s=setup(t),turn=s.begin(undefined,'相处边界清楚且长期有效');s.complete(turn.id,'已经确认','fixture',null);const source=s.memory.stageSelection('main',{turnId:turn.id,role:'user',text:turn.user_text}).source;
 for(const automatic of [false,true]){const p=s.memory.put('main',{kind:'agreement',title:'重要沟通承诺',key:'core.'+automatic,body:source.body,salience:'core',origin:automatic?'automatic':'selection',evidence:[{source:source.id,quote:source.body}]},{automatic,allowed:[source.id]});const card=s.memory.list('main').find(c=>c.id===p.id);assert.equal(card.lifecycle.activity,'pinned');assert.equal(card.lifecycle.protected,0);assert.ok(s.memory.context('main','').some(c=>c.id===p.id));}
});
test('pinned memories keep their reserved chance even with many locked canon cards',t=>{
 const s=setup(t);for(let i=0;i<40;i++)s.memory.put('main',{kind:'canon',title:'普通固定资料 '+i,body:'一条普通资料。',key:'canon.'+i});
 const p=s.memory.put('main',{kind:'event',title:'重要的关系转折',body:'双方正式确认关系。',salience:'core'});assert.ok(s.memory.context('main','').some(c=>c.id===p.id));assert.ok(JSON.stringify(s.memory.context('main','')).length<=9000);
});
test('explicit user layer choice is not overwritten by automatic cooling',t=>{
 const s=setup(t),a=s.begin(undefined,'普通旧片段');s.complete(a.id,'继续','fixture',null);const src=s.memory.stageSelection('main',{turnId:a.id,role:'user',text:a.user_text}).source,p=s.memory.put('main',{kind:'event',title:'旧片段',body:src.body,salience:'routine',evidence:[{source:src.id,quote:src.body}]});s.memory.lifecycle.edit('main',{action:'lifecycle-activity',id:p.id,lifecycleRevision:1,activity:'normal'});
 for(let i=0;i<100;i++){const t=s.begin(undefined,'场景'+i);s.complete(t.id,'继续','fixture',null);if(i%20===0||i===99){const r=s.memory.stageSelection('main',{turnId:t.id,role:'user',text:t.user_text}).source;s.memory.put('main',{kind:'state',title:'场景'+i,body:r.body,key:'story.current_scene',evidence:[{source:r.id,quote:r.body}]});}}assert.equal(s.memory.lifecycle.cool('main'),0);
});
test('character totals cover the whole conversation and track edits, deletion and regeneration',t=>{
 const s=setup(t);const a=s.begin(undefined,'你 好\nHi，😀');s.complete(a.id,'回\t答<|message_break|>Yes','fixture',null);assert.equal(s.page().characterCount,11);for(let i=0;i<60;i++){const r=s.begin(undefined,'甲');s.complete(r.id,'乙','fixture',null);}assert.equal(s.page().turns.length,50);assert.equal(s.page().characterCount,131);
 const other=s.newConversation('其他故事').id,r=s.begin(undefined,'别的',other);s.complete(r.id,'故事','fixture',null);assert.equal(s.page(undefined,other).characterCount,4);assert.equal(s.page().characterCount,131);
 const last=s.latest();s.changeMessage(last.id,'assistant','delete',null,last.revision);assert.equal(s.page().characterCount,130);const current=s.get(last.id);s.changeMessage(last.id,'user','edit','改\u3000好\u00a0了',current.revision);assert.equal(s.page().characterCount,132);
 const background=s.begin(undefined,'SYSTEM MESSAGE','main',true);s.complete(background.id,'正文','fixture',null);assert.equal(s.page().characterCount,134);
});
