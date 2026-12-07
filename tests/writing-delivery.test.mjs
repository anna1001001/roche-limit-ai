import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openStore} from '../server/store.mjs';
import {converse,executeTool,runtimePrompt} from '../server/space.mjs';
import {createEveningWriting} from '../server/evening-writing.mjs';
import {writingFailure} from '../server/writing-errors.mjs';
import {systemText} from '../server/writing-invitation.mjs';

const task=(store,slot)=>store.eveningWriting(store.writingSlotKey(slot,'main'));
const pending=(store,slot)=>store.writingSlots.pending(store.writingSlotKey(slot,'main'));
const slot='2026-10-27T06:00',at=Date.parse('2026-10-27T06:00:00+11:00');
const meta={topic:'测试',angle:'观察',point:'独立表达',sources:[],expression:'wish'};
const drafts={diary:{title:'合成随笔',text:'假如有一天能种满一座小花园，我想留出一条弯曲的石子路。',writing_index:meta},note:{text:'午后窗沿有一小片阳光，想给你留一只温暖的杯子。',writing_index:{...meta,angle:'便笺',point:'窗边的温度'}}};
function receipt(store,key,c,kind){return store.writingSlots.save(key,c,kind,()=>{const e=store.putEntry(kind,{...drafts[kind],author:'claude',sourceConversation:c});return {saved:true,id:e.id};});}
function fixture(t){const store=openStore(':memory:');t.after(()=>store.close());store.updatePreferences({writingConversation:'main'});store.updateWritingSchedule('main',{enabled:true,hours:[0,6,12,18]});return store;}
async function saveWithReview(execute,kind){const args=drafts[kind];const review=await execute('review_writing',{...args,kind});return execute(kind==='note'?'write_note':'write_piece',{...args,review_id:review.reviewId});}

for(const connection of ['subscription','api'])test(`${connection}: partial delivery retries only missing work, enforcing tool permissions and safe errors`,async t=>{
 const store=fixture(t);let date=at,attempt=0;
 const before=JSON.stringify(store.memory.export());
 const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>new Date(date),run:async(c,signal,trigger)=>{
  attempt++;assert.deepEqual(trigger.pendingKinds,attempt===1?['diary','note']:['note']);let phase=0;
  const provider=async({tools,system,messages,labExecute})=>{
   if(attempt===2){assert.ok(!tools.some(t=>t.name==='write_piece'));assert.match(systemText(system),/另一项已经保存，不重写/);}
   if(connection==='subscription'){
    await labExecute('prepare_writing',{query:'合成愿望'});
    if(attempt===1){await saveWithReview(labExecute,'diary');for(let i=0;i<2;i++)await assert.rejects(labExecute('write_note',{...drafts.note,review_id:'invalid'}),/review_writing/);}
    else{await assert.rejects(labExecute('write_piece',drafts.diary),/仅邀请/);await saveWithReview(labExecute,'note');}
    return {text:'DONE'};
   }
   const call=(name,input,id=name)=>({type:'tool_use',id,name,input});
   if(phase++===0)return {content:[call('prepare_writing',{query:'合成愿望'})]};
   if(phase===2)return {content:trigger.pendingKinds.map(kind=>call('review_writing',{...drafts[kind],kind},kind))};
   if(phase===3){const reviews=Object.fromEntries(messages.at(-1).content.map(r=>[r.tool_use_id,JSON.parse(r.content).reviewId]));return {content:attempt===1?[call('write_piece',{...drafts.diary,review_id:reviews.diary}),call('write_note',{...drafts.note,review_id:'invalid'},'bad1'),call('write_note',{...drafts.note,review_id:'invalid'},'bad2')]:[call('write_piece',drafts.diary,'forbidden'),call('write_note',{...drafts.note,review_id:reviews.note})]};}
   return {text:'DONE'};
  };
  await converse({store,provider,model:'fixture',settings:{...store.preferences(),connection},conversation:c,purpose:'writing',writingEvent:trigger,signal});
 }});
 await scheduler.tick();assert.equal(task(store,slot).outcome,'partial');assert.equal(store.entries('diary').length,1);assert.equal(store.entries('note').length,0);
 await scheduler.tick();assert.equal(attempt,1);date+=15*60000;await scheduler.tick();
 assert.equal(attempt,2);assert.equal(task(store,slot).outcome,'written');assert.deepEqual(pending(store,slot),[]);assert.equal(store.entries('diary').length,1);assert.equal(store.entries('note').length,1);
 const errors=store.activity().filter(a=>a.action==='write_note'&&a.outcome==='failed');assert.equal(errors.length,2);assert.ok(errors.every(e=>e.detail.includes('review_mismatch')));assert.doesNotMatch(JSON.stringify(store.activity()),/窗沿|石子路|invalid/);
 assert.equal(JSON.stringify(store.memory.export()),before);assert.doesNotMatch(runtimePrompt(store,{conversation:'main'}),/review_mismatch/);
});

test('saved item survives a database reopen and timeout; retry preserves the original story',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-writing-')),path=join(dir,'fixture.sqlite');let store=openStore(path);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 store.updatePreferences({writingConversation:'main'});store.updateWritingSchedule('main',{enabled:true,hours:[0,6,12,18]});let date=at;
 await createEveningWriting({store,isBusy:()=>false,now:()=>new Date(date),run:async(c,s,e)=>{receipt(store,e.slotKey,c,'note');throw new DOMException('private provider payload','TimeoutError');}}).tick();
 assert.equal(task(store,slot).outcome,'partial');assert.match(store.activity()[0].detail,/timeout/);
 store.close();store=openStore(path);store.updatePreferences({writingConversation:'other'});date+=15*60000;
 await createEveningWriting({store,isBusy:()=>false,now:()=>new Date(date),run:async(c,s,e)=>{assert.equal(c,'main');assert.deepEqual(e.pendingKinds,['diary']);receipt(store,e.slotKey,c,'diary');}}).tick();
 assert.equal(task(store,slot).outcome,'written');assert.equal(store.entries('note').length,1);assert.doesNotMatch(JSON.stringify(store.activity()),/private provider/);
});

test('both saved before a transport error count as complete; cancellation retains a partial delivery',async t=>{
 const store=fixture(t);
 await createEveningWriting({store,isBusy:()=>false,now:()=>new Date(at),run:async(c,s,e)=>{receipt(store,e.slotKey,c,'diary');receipt(store,e.slotKey,c,'note');throw Error('connection closed');}}).tick();
 assert.equal(task(store,slot).outcome,'written');
 const next='2026-10-27T12:00';let scheduler;scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>new Date(at+6*3600000),run:async(c,s,e)=>{receipt(store,e.slotKey,c,'note');scheduler.stop();}});
 await scheduler.tick();assert.equal(task(store,next).outcome,'partial');assert.deepEqual(pending(store,next),['diary']);
});

test('partial and empty deliveries respect the three-attempt cap within each six-hour slot',async t=>{
 const store=fixture(t);let date=at,calls=0;
 const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>new Date(date),run:async(c,s,e)=>{if(++calls===1)receipt(store,e.slotKey,c,'note');return true;}});
 for(let i=0;i<5;i++){await scheduler.tick();date+=16*60000;}
 assert.equal(calls,3);assert.equal(task(store,slot).attempts,3);assert.equal(task(store,slot).outcome,'partial');assert.equal(store.entries('note').length,1);
 date=at+6*3600000;await scheduler.tick();assert.equal(task(store,'2026-10-27T12:00').outcome,'failed');
});

test('entry, literary index and delivery receipt commit or roll back together',t=>{
 const store=fixture(t);store.markEveningWriting(slot,'started','main',at);const settings={purpose:'writing',conversation:'main',writingSlot:slot};
 const original=store.writingIndex.record;store.writingIndex.record=()=>{throw Error('private SQL failure');};
 assert.throws(()=>executeTool(store,'write_note',drafts.note,false,settings),/private SQL/);assert.equal(store.entries('note').length,0);assert.deepEqual(pending(store,slot),['diary','note']);
 store.writingIndex.record=original;const saved=executeTool(store,'write_note',drafts.note,false,settings);
 assert.ok(store.writingIndex.history('main').some(e=>e.id===saved.id));assert.deepEqual(pending(store,slot),['diary']);
 assert.throws(()=>executeTool(store,'write_note',{text:'different'},false,settings),/已经保存/);assert.equal(store.entries('note').length,1);
});

test('deleting a delivered work does not regenerate it; wrong story cannot claim a receipt',t=>{
 const store=fixture(t);store.markEveningWriting(slot,'started','main',at);const saved=receipt(store,slot,'main','diary');store.deleteEntry(saved.id,1);
 assert.deepEqual(pending(store,slot),['note']);assert.throws(()=>receipt(store,slot,'other','note'),/失效/);assert.equal(store.entries('note').length,0);
});

test('historical written and quiet slots are not replayed or backfilled on upgrade',async t=>{
 const store=fixture(t);let date=at,calls=0;for(const [key,outcome] of [[slot,'written'],['2026-10-27T12:00','quiet']]){store.markEveningWriting(key,'started','main',at);store.markEveningWriting(key,outcome,'main',at);}
 const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>new Date(date),run:async()=>calls++});await scheduler.tick();date+=6*3600000;await scheduler.tick();assert.equal(calls,0);
});

test('safe writing reasons never copy unknown or appended sensitive messages',()=>{
 for(const message of ['private-key story text','请先用 review_writing secret payload','后台去重：private draft'])assert.doesNotMatch(writingFailure(Error(message)),/private|secret|payload|draft/);
 assert.match(writingFailure(Error('请填写有效的文字，最多 280 个字符。')),/invalid_input/);
 assert.match(writingFailure(Error('核对过的原文已变化')),/source_changed/);
});

test('crash recovery at the last attempt uses committed receipts without another model call',async t=>{
 const store=fixture(t);for(let i=0;i<3;i++)store.markEveningWriting(slot,'started','main',at);
 receipt(store,slot,'main','diary');receipt(store,slot,'main','note');let calls=0;
 await createEveningWriting({store,isBusy:()=>false,now:()=>new Date(at+60000),run:async()=>calls++}).tick();
 assert.equal(calls,0);assert.equal(task(store,slot).outcome,'written');
});

test('purging a story clears its receipts and cannot reassign the unfinished task',async t=>{
 const store=fixture(t),story=store.newConversation('合成故事');store.updateWritingSchedule('main',{enabled:false});store.markEveningWriting(slot,'started',story.id,at);receipt(store,slot,story.id,'note');
 store.setConversationDeleted(story.id,true);store.purgeConversation(story.id);let calls=0;
 await createEveningWriting({store,isBusy:()=>false,now:()=>new Date(at+16*60000),run:async()=>calls++}).tick();
 assert.equal(calls,0);assert.deepEqual(pending(store,slot),['diary','note']);
});

for(const connection of ['api','subscription'])test(`${connection}: scheduled slot survives a delayed run, transport and partial retry`,async t=>{
 const store=fixture(t);let date=at+30*60000;
 const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>new Date(date),run:async(c,signal,event)=>{
  assert.equal(event.slot,'06:00');assert.equal(event.slotKey,'2026-10-27T06:00@main');
  await converse({store,conversation:c,settings:{...store.preferences(),connection},model:'fixture',purpose:'writing',writingEvent:event,signal,provider:async({system,labExecute})=>{
   assert.match(systemText(system),/2026-10-27T06:00/);
   await labExecute('prepare_writing',{query:'合成愿望'});
   await saveWithReview(labExecute,event.pendingKinds.length===2?'diary':'note');return {text:'DONE'};
  }});
 }});
 await scheduler.tick();assert.equal(task(store,'2026-10-27T06:00').outcome,'partial');
 date+=15*60000;await scheduler.tick();assert.equal(task(store,'2026-10-27T06:00').outcome,'written');
 assert.equal(store.entries('note').length,1);assert.equal(store.entries('diary').length,1);
});
