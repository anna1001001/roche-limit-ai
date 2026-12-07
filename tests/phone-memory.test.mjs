import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createPhone} from '../server/phone.mjs';

function fixture(t,summarizer){
 const store=openStore(':memory:');store.updatePreferences({eveningWritingEnabled:false});
 const turn=store.begin(undefined,'合成剧情背景');store.complete(turn.id,'合成背景回复','fixture',null);
 const call=store.calls.start('main');store.calls.end(call.id);let invocations=0;
 const phone=createPhone({store,settings:()=>store.preferences(),summarizeMemory:async(c,lines)=>{invocations++;return summarizer?await summarizer(c,lines):[{kind:'event',title:'海边散步的下午安排',body:'双方在通话中约定，于该次通话的次日下午去海边散步。',lineIds:lines.map(l=>l.id)}];},provider:()=>{throw Error('Must not call chat model');},request:()=>{throw Error('Must not call speech');}});
 t.after(()=>{phone.close();store.close();});
 return {store,call,phone,invocations:()=>invocations,add:(role,text,status='complete')=>store.calls.add(call.id,role,text,status)};
}
test('blank fields summarize ordered selected words; cards have semantic titles without audio tags',async t=>{
 let selected;
 const f=fixture(t,(c,lines)=>{selected=lines;return [{kind:'event',title:'海边散步的下午安排',body:'双方在这次通话中约定次日下午去海边散步。',lineIds:lines.map(l=>l.id)}];});
 const a=f.add('user','嗯，明天去海边散步。'),b=f.add('assistant','[chuckles] 好，[short pause] 下午再出发。'),other=f.add('user','不要选这段。');
 const before=f.store.page().turns.length,result=await f.phone.save(f.call.id,{lineIds:[b.id,a.id,a.id],body:' ',title:''});
 const card=f.store.memory.list('main').find(c=>c.id===result.id);
 assert.equal(card.title,'海边散步的下午安排');assert.ok(!/\[chuckles\]|用户：|Claude：/.test(card.body));
 assert.deepEqual(selected.map(l=>l.id),[a.id,b.id]);assert.equal(result.summarized,true);assert.equal(card.status,'active');assert.ok(card.lifecycle.anchor_position>0);
 assert.equal(f.store.calls.saved(a.id),card.id);assert.equal(f.store.calls.saved(b.id),card.id);assert.equal(f.store.calls.saved(other.id),undefined);assert.equal(f.store.page().turns.length,before);
 const again=await f.phone.save(f.call.id,{lineIds:[a.id,b.id]});assert.equal(again.duplicate,true);assert.equal(f.invocations(),1);
});
test('topics are separate cards; uncertainty is preserved without overwriting current scene',async t=>{
 const f=fixture(t,(c,lines)=>[{kind:'event',title:'午后出行安排',body:'双方商量午后出行，目的地仍待确定。',lineIds:[lines[0].id],status:'review'},{kind:'agreement',title:'有事提前联系',body:'双方约定行程变化时提前联系。',lineIds:[lines[1].id]}]);
 const a=f.add('user','明天下午大概去海边？'),b=f.add('assistant','行程有变，我们提前联系。');
 const result=await f.phone.save(f.call.id,{lineIds:[a.id,b.id]});assert.equal(result.savedCount,2);
 const cards=f.store.memory.list('main');assert.equal(cards.find(c=>c.title==='午后出行安排').status,'review');assert.equal(cards.find(c=>c.title==='有事提前联系').kind,'agreement');
 assert.ok(cards.every(c=>c.lifecycle.anchor_position>0));assert.notEqual(f.store.calls.saved(a.id),f.store.calls.saved(b.id));
});
test('user-written content is saved exactly without invoking a model; mixed new selections still summarize',async t=>{
 const f=fixture(t),a=f.add('user','原始发言。'),b=f.add('assistant','后来补充。');
 const first=await f.phone.save(f.call.id,{lineIds:[a.id],title:'自定标题',body:'我确认的概括。'});
 const card=f.store.memory.list('main').find(c=>c.id===first.id);assert.equal(card.title,'自定标题');assert.ok(card.body.startsWith('我确认的概括。'));assert.equal(f.invocations(),0);
 const second=await f.phone.save(f.call.id,{lineIds:[a.id,b.id]});assert.equal(second.savedCount,1);assert.notEqual(second.id,first.id);assert.equal(f.store.calls.saved(a.id),first.id);assert.equal(f.store.calls.saved(b.id),second.id);
});
test('invalid or cross-story selections never invoke summarization',async t=>{
 const f=fixture(t),a=f.add('user','可选片段'),system=f.add('system','系统事件'),empty=f.add('assistant',''),pending=f.add('assistant','还在生成','pending');
 const otherStory=f.store.newConversation('另一合成故事'),otherCall=f.store.calls.start(otherStory.id),foreign=f.store.calls.add(otherCall.id,'user','外部故事');f.store.calls.end(otherCall.id);
 for(const lineIds of [[],['missing'],[system.id],[empty.id],[pending.id],[foreign.id]])await assert.rejects(f.phone.save(f.call.id,{lineIds}));
 await assert.rejects(f.phone.save(f.call.id,{lineIds:[a.id],body:'长'.repeat(1501)}),/最多1500/);
 await assert.rejects(f.phone.save(f.call.id,{lineIds:[a.id],title:'长'.repeat(101)}),/最多100/);
 await assert.rejects(f.phone.save(f.call.id,{lineIds:[a.id],body:123}),/格式/);
 f.store.calls.trash(f.call.id,true);await assert.rejects(f.phone.save(f.call.id,{lineIds:[a.id]}),/恢复/);
 assert.equal(f.invocations(),0);assert.equal(f.store.memory.list('main').length,0);
});
test('summary or write failure never falls back to raw transcript and rolls back all cards',async t=>{
 let fail=true;
 const f=fixture(t,(c,lines)=>{if(fail)throw Error('fixture model failure');return [{kind:'event',title:'第一件事',body:'第一项已确定的事实。',lineIds:[lines[0].id]},{kind:'event',title:'第二件事',body:'第二项独立的事实。',lineIds:[lines[0].id]}];});
 const a=f.add('user','完整原文');
 await assert.rejects(f.phone.save(f.call.id,{lineIds:[a.id]}),/fixture model failure/);assert.equal(f.store.memory.list('main').length,0);assert.equal(f.store.calls.saved(a.id),undefined);
 fail=false;const original=f.store.memory.placePhone;let n=0;
 f.store.memory.placePhone=(...args)=>{if(++n===2)throw Error('fixture storage failure');return original(...args);};
 await assert.rejects(f.phone.save(f.call.id,{lineIds:[a.id]}),/fixture storage failure/);
 assert.equal(f.store.memory.list('main').length,0);assert.equal(f.store.calls.saved(a.id),undefined);
 f.store.memory.placePhone=original;const result=await f.phone.save(f.call.id,{lineIds:[a.id]});assert.equal(result.savedCount,2);
});
test('empty summary leaves selection unsaved; concurrent requests do not double-generate',async t=>{
 let release;const f=fixture(t,()=>new Promise(resolve=>{release=resolve;})),a=f.add('user','嗯，好。');
 const first=f.phone.save(f.call.id,{lineIds:[a.id]});await assert.rejects(f.phone.save(f.call.id,{lineIds:[a.id]}),/正在整理/);release([]);
 assert.equal((await first).noMemories,true);assert.equal(f.store.calls.saved(a.id),undefined);assert.equal(f.invocations(),1);
});
test('a call trashed during summarization cannot acquire new memory',async t=>{
 let release;const f=fixture(t,(c,lines)=>new Promise(resolve=>{release=()=>resolve([{kind:'event',title:'标题',body:'事实。',lineIds:[lines[0].id]}]);})),a=f.add('user','事实。');
 const work=f.phone.save(f.call.id,{lineIds:[a.id]});f.store.calls.trash(f.call.id,true);release();
 await assert.rejects(work,/已变化/);assert.equal(f.store.memory.list('main').length,0);assert.equal(f.store.calls.saved(a.id),undefined);
});
