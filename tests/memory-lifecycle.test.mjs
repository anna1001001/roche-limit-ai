import test from 'node:test';import assert from 'node:assert/strict';import {openStore} from '../server/store.mjs';import {createCurator} from '../server/memory-curator.mjs';import {mkdtempSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
const setup=t=>{const s=openStore(':memory:');s.memory.reconcile('main');s.updatePreferences({connection:'api',model:'fixture'});t.after(()=>s.close());return s;};
const turn=(s,user,assistant='收到',c='main')=>{const t=s.begin(undefined,user,c);s.complete(t.id,assistant,'fixture',null);return s.get(t.id);};
const source=(s,t,role='user',text=t[role+'_text'])=>s.memory.stageSelection(t.conversation_id||'main',{turnId:t.id,role,text}).source;
const card=(s,src,extra={})=>s.memory.put(src.conversation,{kind:'event',title:'测试片段',body:src.body,key:'event.'+src.id,evidence:[{source:src.id,quote:src.body}],...extra});
test('manual calibration places default canon and identity cards without changing their content or type',t=>{
 const s=setup(t),src=source(s,turn(s,'合成旧场景的原文。'));
 for(const input of [{kind:'canon',title:'手写旧事',body:'合成手写内容。'},{kind:'detail',key:'character.identity.fixture',title:'合成人物',body:'合成身份内容。'}]){
  const saved=s.memory.put('main',input),find=()=>s.memory.list('main').find(c=>c.id===saved.id);
  assert.equal(find().lifecycle.placement,'timeless');assert.ok(s.memory.status('main').timeline.timeless_ids.includes(saved.id));
  s.memory.lifecycle.edit('main',{action:'lifecycle-time',id:saved.id,lifecycleRevision:find().lifecycle.revision,mode:'source_order',anchor_source:src.id});
  const placed=find();assert.equal(placed.lifecycle.placement,'event');assert.equal(placed.lifecycle.anchor_source,src.id);assert.equal(placed.lifecycle.time.position_confirmed,true);
  assert.equal(placed.kind,saved.kind);assert.equal(placed.body,saved.body);assert.equal(placed.locked,saved.locked);
  const timeline=s.memory.status('main').timeline;assert.ok(timeline.groups.some(g=>g.card_ids.includes(saved.id)));assert.ok(!timeline.timeless_ids.includes(saved.id));
  assert.throws(()=>s.memory.lifecycle.edit('main',{action:'lifecycle-time',id:saved.id,lifecycleRevision:1,mode:'source_order',anchor_source:src.id}),/已更新/);
  s.memory.lifecycle.edit('main',{action:'lifecycle-time',id:saved.id,lifecycleRevision:find().lifecycle.revision,mode:'unknown',anchor_source:''});
  assert.equal(find().lifecycle.placement,'timeless');assert.equal(find().lifecycle.time.position_confirmed,false);assert.equal(find().body,saved.body);
 }
});
test('automatic time metadata cannot opt fixed cards into event order and manual calibration rejects foreign sources',t=>{
 const s=setup(t),src=source(s,turn(s,'合成本故事原文。')),other=s.newConversation('合成其他故事').id,foreign=source(s,turn(s,'合成异故事原文。','收到',other));
 const saved=s.memory.put('main',{kind:'canon',title:'合成固定设定',body:'固定内容。'});
 s.memory.lifecycle.applyTime('main',saved.id,{mode:'source_order',anchor_source:src.id,position_confirmed:true},{allowed:[src.id]});
 let current=s.memory.list('main').find(c=>c.id===saved.id);assert.equal(current.lifecycle.placement,'timeless');assert.equal(current.lifecycle.time.position_confirmed,undefined);
 assert.throws(()=>s.memory.lifecycle.edit('main',{action:'lifecycle-time',id:saved.id,lifecycleRevision:current.lifecycle.revision,mode:'source_order',anchor_source:foreign.id}),/本故事/);
 current=s.memory.list('main').find(c=>c.id===saved.id);assert.equal(current.lifecycle.placement,'timeless');assert.equal(current.body,saved.body);
});
test('late manual capture sorts by original selection position, not insertion time; unanchored recollections stay separate',t=>{
 const s=setup(t),a=turn(s,'早先发生的第一件事'),b=turn(s,'后来发生的第二件事');const sb=source(s,b),sa=source(s,a);const newer=card(s,sb),older=card(s,sa),recalled=card(s,sb,{key:'recalled',retrospective:true,body:'人物回忆更早的往事'});
 const rows=s.memory.list('main');assert.ok(rows.find(c=>c.id===older.id).lifecycle.anchor_position<rows.find(c=>c.id===newer.id).lifecycle.anchor_position);assert.equal(rows.find(c=>c.id===recalled.id).lifecycle.anchor_position,null);assert.equal(s.memory.status('main').timeline.unplaced,0);assert.ok(s.memory.status('main').timeline.mentioned_ids.includes(recalled.id));assert.ok(s.memory.lifecycle.recent('main').cards.some(c=>c.id===older.id));
});
test('relative narrative dates are source-bound; only explicit narrative anchors permit next-day conversion',t=>{
 const s=setup(t),a=turn(s,'故事时间是 2020-12-31。明天去吃午饭。'),src=source(s,a),c=card(s,src,{kind:'plan',title:'明天去吃午饭'});
 s.memory.lifecycle.applyTime('main',c.id,{mode:'source_order',anchor_source:src.id,story_date:'2020-12-31',due_date:''},{allowed:[src.id]});const meta=s.memory.list('main').find(r=>r.id===c.id).lifecycle;assert.equal(meta.time.due_date,'2021-01-01');assert.throws(()=>s.memory.lifecycle.applyTime('main',c.id,{story_date:'2026-10-04',anchor_source:src.id},{allowed:[src.id]}),/依据/);assert.throws(()=>s.memory.lifecycle.applyTime('main',c.id,{story_date:'2020-02-31'}),/无效/);
 const other=s.newConversation('其他故事').id;assert.throws(()=>s.memory.lifecycle.applyTime(other,c.id,{anchor_source:src.id}),/不存在/);
});
test('pending important plans get reserved context, completed plans keep source and leave the pending board',t=>{
 const s=setup(t),a=turn(s,'周二去 Tech Week 两周，和同事甲一起。'),src=source(s,a),c=card(s,src,{kind:'plan',title:'Tech Week 行程'});assert.ok(s.memory.context('main','今天想吃什么').some(r=>r.id===c.id));
 const later=turn(s,'Tech Week 出差已经结束，回到家了。'),end=source(s,later);s.memory.lifecycle.transition('main',{id:c.id,revision:1,status:'completed',summary:'出差已结束。',evidence:[{source:end.id,quote:end.body}]},{automatic:true,allowed:[end.id]});
 assert.equal(s.memory.lifecycle.plans('main').length,0);assert.equal(s.memory.evidence('main',c.id).sources[0].body,src.body);assert.equal(s.memory.recall('main','Tech Week')[0].planStatus,'已完成');assert.ok(!s.memory.context('main','今天想吃什么').some(r=>r.id===c.id));assert.equal(s.memory.evidence('main',c.id).lifecycleVersions.length,1);
});
test('plan transitions reject foreign, stale and missing evidence; edits invalidate completion without deleting original plan',t=>{
 const s=setup(t),a=turn(s,'以后去山里旅行。'),src=source(s,a),c=card(s,src,{kind:'plan'}),b=turn(s,'旅行结束了'),end=source(s,b),other=s.newConversation('other').id,o=turn(s,'旅行结束了','收到',other),os=source(s,o);
 assert.throws(()=>s.memory.lifecycle.transition('main',{id:c.id,status:'completed',summary:'已完成',evidence:[{source:os.id,quote:os.body}]},{automatic:true,allowed:[os.id]}),/证据/);assert.throws(()=>s.memory.lifecycle.transition('main',{id:c.id,status:'completed',summary:'已完成'},{automatic:true}),/证据/);
 s.memory.lifecycle.transition('main',{id:c.id,status:'completed',summary:'已完成',evidence:[{source:end.id,quote:end.body}]},{automatic:true,allowed:[end.id]});assert.throws(()=>s.memory.lifecycle.transition('main',{id:c.id,revision:1,status:'pending'}),/已变化/);s.changeMessage(b.id,'user','edit','旅行尚未发生',b.revision);assert.equal(s.memory.list('main').find(r=>r.id===c.id).lifecycle.plan_status,'needs_review');assert.equal(s.memory.list('main').find(r=>r.id===c.id).status,'active');
});
test('cold memory remains explicitly retrievable, revocation never returns, manual memories do not decay',t=>{
 const s=setup(t),a=turn(s,'浴室牛奶和宵夜'),src=source(s,a),c=card(s,src);s.memory.lifecycle.edit('main',{action:'lifecycle-activity',id:c.id,lifecycleRevision:1,activity:'cold'});assert.equal(s.memory.recall('main','浴室牛奶').length,1);assert.equal(s.memory.context('main','浴室牛奶').some(r=>r.id===c.id),false);assert.equal(s.memory.lifecycle.cool('main'),0);s.memory.edit('main',{action:'archive',id:c.id,revision:c.revision});assert.equal(s.memory.recall('main','浴室牛奶').length,0);
});
test('routine memories from either source cool after narrative progression; lasting facts remain',t=>{
 const s=setup(t),a=turn(s,'喝了牛奶'),src=source(s,a);const routine=s.memory.put('main',{kind:'event',key:'routine',title:'牛奶',body:src.body,salience:'routine',evidence:[{source:src.id,quote:src.body}]},{automatic:true,allowed:[src.id]}),manual=card(s,src,{key:'manual',salience:'routine'}),lasting=s.memory.put('main',{kind:'event',key:'lasting',title:'承诺',body:src.body,salience:'lasting',evidence:[{source:src.id,quote:src.body}]},{automatic:true,allowed:[src.id]});
 assert.equal(s.memory.lifecycle.cool('main'),0);for(let i=0;i<100;i++){const t=turn(s,'新的剧情 '+i);if([20,40,60,99].includes(i)){const r=source(s,t);s.memory.put('main',{kind:'state',key:'story.current_scene',title:'场景 '+i,body:r.body,evidence:[{source:r.id,quote:r.body}]},{automatic:true,allowed:[r.id]});}}
 assert.equal(s.memory.lifecycle.cool('main'),2);const rows=s.memory.list('main');assert.equal(rows.find(c=>c.id===routine.id).lifecycle.activity,'cold');assert.equal(rows.find(c=>c.id===manual.id).lifecycle.activity,'cold');assert.equal(rows.find(c=>c.id===lasting.id).lifecycle.activity,'normal');
});
test('multi-message selection includes scene context and preserves all selected evidence in one queued card',async t=>{
 const s=setup(t),a=turn(s,'我们开始玩剧本杀','好，我拿到了侦探角色'),b=turn(s,'User 说：Claude 我要杀死你','这是剧本中的台词，我们继续游戏。');let payload,calls=0;
 const curator=createCurator({store:s,isChatBusy:()=>false,provider:async args=>{calls++;payload=JSON.parse(args.messages[0].content);return {text:JSON.stringify({cards:[{kind:'event',title:'剧本杀的台词',body:'User 在剧本杀游戏中说了一句角色台词，不是真实意图。',key:'game',uncertain:false,retrospective:false,evidence:[{source:'s1',quote:'User 说：Claude 我要杀死你'},{source:'s2',quote:'这是剧本中的台词'}]}]}),model:'fixture'};}});
 const input={requestKey:'same-request',selections:[{turnId:b.id,role:'user',text:b.user_text,revision:b.revision},{turnId:b.id,role:'assistant',text:b.assistant_text,revision:b.revision}]};const j=s.memory.enqueueSelection('main',input);assert.equal(s.memory.enqueueSelection('main',input).id,j.id);await curator.drainSelections();assert.equal(calls,1);assert.equal(payload.selections.length,2);assert.ok(payload.contextSources.some(c=>c.text.includes('剧本杀')));const saved=s.memory.list('main')[0];assert.equal(s.memory.evidence('main',saved.id).sources.length,2);assert.equal(s.memory.lifecycle.recent('main').jobs[0].state,'complete');assert.equal(saved.lifecycle.origin,'selection');
});
test('queued selections serialize, survive restart and fail safely if source changed',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-queue-')),file=join(dir,'test.sqlite');let s=openStore(file);t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true});});s.memory.reconcile('main');s.updatePreferences({connection:'api',model:'fixture'});const a=turn(s,'先挑选这段');const j=s.memory.enqueueSelection('main',{selections:[{turnId:a.id,role:'user',text:a.user_text}]});s.close();s=openStore(file);assert.equal(s.memory.lifecycle.nextJob().id,j.id);s.changeMessage(a.id,'user','edit','原文修改了',a.revision);let calls=0;const curator=createCurator({store:s,isChatBusy:()=>false,provider:async()=>{calls++;throw Error('must not call');}});assert.match((await curator.drainSelections()).error,/修改/);assert.equal(calls,0);assert.equal(s.memory.lifecycle.recent('main').jobs[0].state,'failed');assert.throws(()=>s.memory.lifecycle.retry('main',j.id),/重新选取/);
});
test('automatic curation updates a plan in the same transaction as new memories',async t=>{
 const s=setup(t),a=turn(s,'约好了以后去看海'),src=source(s,a),c=card(s,src,{kind:'plan'});s.memory.checkpoint('main',s.memory.batch('main').map(s=>s.id));const b=turn(s,'我们看海回来了');const curator=createCurator({store:s,isChatBusy:()=>false,provider:async args=>{const p=JSON.parse(args.messages[0].content),r=p.sources.find(s=>s.text==='我们看海回来了');assert.ok(p.activePlans.some(p=>p.id===c.id));return {text:JSON.stringify({cards:[],plan_updates:[{id:c.id,revision:1,status:'completed',summary:'看海的行程已结束',uncertain:false,evidence:[{source:r.id,quote:r.text}]}]}),model:'fixture'};}});assert.equal((await curator.run('main',true)).saved,0);assert.equal(s.memory.list('main')[0].lifecycle.plan_status,'completed');assert.equal(s.memory.queueStatus('main').pending,0);
});
test('unverified historical plans cannot crowd out confirmed plans or a relevant old plan',t=>{
 const s=setup(t),a=turn(s,'去 Orchard Summit 的原始安排'),src=source(s,a),target=card(s,src,{kind:'plan',title:'Orchard Summit'});
 s.memory.lifecycle.transition('main',{id:target.id,status:'needs_review'});
 for(let i=0;i<35;i++){const p=s.memory.put('main',{kind:'plan',key:'old.'+i,title:'旧安排 '+i,body:'计划内容 '+i});s.memory.lifecycle.transition('main',{id:p.id,status:'needs_review'});}
 const live=s.memory.put('main',{kind:'plan',key:'live',title:'仍在进行的约定',body:'已确认仍需办理的重要事务'});
 assert.ok(s.memory.context('main','普通聊天').some(r=>r.id===live.id));assert.equal(s.memory.lifecycle.contextPlans('main','Orchard Summit 已经结束')[0].id,target.id);
});
test('rescheduling clears stale dates and retrieval matches the effective plan',t=>{
 const s=setup(t),a=turn(s,'2020-12-31 明天去看海'),src=source(s,a),p=card(s,src,{kind:'plan'});
 s.memory.lifecycle.applyTime('main',p.id,{mode:'source_order',anchor_source:src.id,story_date:'2020-12-31',due_date:''},{allowed:[src.id]});
 const b=turn(s,'行程改为以后去 Snowberry Village'),end=source(s,b);s.memory.lifecycle.transition('main',{id:p.id,status:'pending',summary:end.body,evidence:[{source:end.id,quote:end.body}]},{automatic:true,allowed:[end.id]});
 const row=s.memory.recall('main','Snowberry Village')[0];assert.equal(row.id,p.id);assert.equal(row.dueDate,undefined);assert.equal(row.currentPlan,end.body);assert.equal(row.body,src.body);
});
test('invalid narrative metadata rolls back the whole card',t=>{
 const s=setup(t),a=turn(s,'没有具体日期的原文'),src=source(s,a);assert.throws(()=>card(s,src,{timeline:{mode:'source_order',story_date:'invalid'}}),/日期/);assert.equal(s.memory.list('main').length,0);
});
test('subscription evidence handles also support plan lifecycle transitions',async t=>{
 const s=setup(t);s.updatePreferences({connection:'subscription'});const a=turn(s,'计划去看展'),src=source(s,a),p=card(s,src,{kind:'plan'});s.memory.checkpoint('main',s.memory.batch('main').map(r=>r.id));turn(s,'我们已经从展览回来了');
 const curator=createCurator({store:s,isChatBusy:()=>false,provider:async args=>{const input=JSON.parse(args.messages[0].content),r=input.sources.find(s=>s.spans.some(q=>q.text==='我们已经从展览回来了'));return {text:JSON.stringify({cards:[],plan_updates:[{id:p.id,revision:1,status:'completed',summary:'看展结束',uncertain:false,evidence:[{source:r.id,quote_id:r.spans[0].id}]}]}),model:'fixture'};}});
 const result=await curator.run('main',true);assert.equal(result.error,undefined);assert.equal(s.memory.list('main')[0].lifecycle.plan_status,'completed');
});
test('manual selection keeps work structure when optional model dates lack evidence',t=>{
 const s=setup(t),a=turn(s,'Thu 10/15 — Library Day. 小林整理书单，小夏准备书签。'),src=source(s,a);
 const saved=s.memory.finishSelection('main',{kind:'detail',title:'出差工作分工',body:src.body,evidence:[{source:src.id,quote:src.body}],timeline:{mode:'source_order',anchor_source:src.id,story_date:'2026-10-15',due_date:'2026-02-31'}});
 const c=s.memory.list('main').find(c=>c.id===saved.id);assert.equal(c.body,src.body);assert.equal(c.lifecycle.time.story_date,'');assert.equal(c.lifecycle.time.due_date,'');assert.equal(c.lifecycle.anchor_source,src.id);
 assert.throws(()=>s.memory.finishSelection('main',{kind:'detail',title:'坏来源',body:'分工',evidence:[{source:src.id,quote:src.body}],timeline:{mode:'source_order',anchor_source:'foreign',story_date:'2026-10-15'}}),/时间锚点/);
});
