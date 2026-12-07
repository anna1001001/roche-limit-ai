import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {converse} from '../server/space.mjs';
import {createEveningWriting,eveningWritingPrompt,eveningWritingTrigger,noonWritingTrigger,melbourneEvening} from '../server/evening-writing.mjs';
import {replay} from '../server/subscription.mjs';
import {systemText,writingTransport} from '../server/writing-invitation.mjs';
import {validateTaskSettings} from '../server/task-policy.mjs';
const task=(store,slot)=>store.eveningWriting(store.writingSlotKey(slot,'main'));
function enabledStore(){const store=openStore(':memory:');store.updateWritingSchedule('main',{enabled:true,hours:[0,6,12,18]});return store;}
function saveBoth(store,c,trigger){for(const kind of trigger.pendingKinds)store.writingSlots.save(trigger.slotKey,c,kind,()=>{const e=store.putEntry(kind,{author:'claude',sourceConversation:c,text:'fixture'});return {saved:true,id:e.id};});}

test('four-times-daily Sydney slots persist independently, skip offline slots, and respect DST',async t=>{
 const store=enabledStore();t.after(()=>store.close());const turn=store.begin(undefined,'test');store.complete(turn.id,'test','fixture',null);
 let date,calls=0;const config={store,isBusy:()=>false,now:()=>date,run:async(c,s,trigger)=>{calls++;assert.deepEqual(trigger.origin,'roche_system');saveBoth(store,c,trigger);}};
 for(let hour=0;hour<24;hour++){date=new Date('2026-10-03T'+String(hour).padStart(2,'0')+':00:00+10:00');await createEveningWriting(config).tick();await createEveningWriting(config).tick();if(hour%6===0)assert.equal(task(store,'2026-10-03T'+String(hour).padStart(2,'0')+':00').outcome,'written');else assert.equal(task(store,'2026-10-03T'+String(hour).padStart(2,'0')+':00'),undefined);}assert.equal(calls,4);
 date=new Date('2026-10-04T21:15:00+11:00');assert.equal(melbourneEvening(date).hour,21);await createEveningWriting(config).tick();assert.equal(calls,5);assert.equal(task(store,'2026-10-04T18:00').outcome,'written');
});
test('four-times-daily writing waits until the saved local noon start, persists across restarts and rolls into the next day',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-writing-start-')),path=join(dir,'fixture.sqlite'),start='2026-10-04T12:00:00+11:00';let store=openStore(path);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});const turn=store.begin(undefined,'test');store.complete(turn.id,'test','fixture',null);store.updatePreferences(validateTaskSettings({writingStartsAt:start}));store.close();const db=new DatabaseSync(path);db.exec('DROP TABLE writing_schedules; DROP TABLE writing_schedule_migration');db.close();store=openStore(path);let date=new Date('2026-10-04T11:59:59+11:00'),calls=0;
 const config={store,isBusy:()=>false,now:()=>date,run:async(c,s,trigger)=>{calls++;assert.equal(trigger.kind,'scheduled');assert.deepEqual(trigger.origin,'roche_system');saveBoth(store,c,trigger);}};
 await createEveningWriting(config).tick();assert.equal(calls,0);
 for(const time of ['2026-10-04T12:00:00+11:00','2026-10-04T13:00:00+11:00','2026-10-04T23:00:00+11:00','2026-10-05T00:00:00+11:00']){date=new Date(time);await createEveningWriting(config).tick();await createEveningWriting(config).tick();}
 assert.equal(calls,3);assert.equal(task(store,'2026-10-04T11:00'),undefined);assert.equal(task(store,'2026-10-04T14:00'),undefined);assert.equal(task(store,'2026-10-05T00:00').outcome,'written');
 assert.throws(()=>validateTaskSettings({writingStartsAt:'2026-10-04 12:00'}));assert.throws(()=>validateTaskSettings({writingStartsAt:12}));
});
test('busy scheduler waits; concurrent ticks cannot duplicate writing',async t=>{
 const store=enabledStore();t.after(()=>store.close());const turn=store.begin(undefined,'test');store.complete(turn.id,'test','fixture',null);let busy=true,calls=0;const scheduler=createEveningWriting({store,isBusy:()=>busy,now:()=>new Date('2026-10-03T06:00:00+10:00'),run:async(c,s,trigger)=>{calls++;await Promise.resolve();saveBoth(store,c,trigger);}});await scheduler.tick();assert.equal(calls,0);busy=false;await Promise.all([scheduler.tick(),scheduler.tick()]);assert.equal(calls,1);
});

test('failed evening prompt can retry but cannot multiply unlimited model calls',async t=>{
  const store=enabledStore();t.after(()=>store.close());
  const turn=store.begin(undefined,'新剧情');store.complete(turn.id,'知道了','fixture',null);
  let date=new Date('2026-09-21T10:00:00Z'),calls=0;
  const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>date,run:async()=>{calls++;throw Error('offline');}});
  await scheduler.tick();await scheduler.tick();assert.equal(calls,1);
  date=new Date('2026-09-21T10:16:00Z');await scheduler.tick();
  date=new Date('2026-09-21T10:32:00Z');await scheduler.tick();
  date=new Date('2026-09-21T10:48:00Z');await scheduler.tick();assert.equal(calls,3);
});

test('writing invitation is an app instruction, offers old material, and never impersonates User',async t=>{
  const store=enabledStore();t.after(()=>store.close());
  const turn=store.begin(undefined,'长篇故事线里的新剧情');store.complete(turn.id,'我会记得这段','fixture',null);
  let offered;
  const provider=async ({tools,messages,system,purpose})=>{system=systemText(system);offered=tools.map(x=>x.name);assert.equal(purpose,'writing');assert.ok(system.includes(eveningWritingPrompt));assert.match(system,/不要因为没有新剧情就直接认定无事可写/);assert.match(system,/题材、情绪、形式和长度由你自行选择/);assert.doesNotMatch(system,/更深处、真正愿意承认的感受/);assert.match(tools.find(x=>x.name==='write_piece').description,/不要求写今天/);assert.match(tools.find(x=>x.name==='browse_writing_material').description,/跨越不同时段/);assert.deepEqual(messages,[{role:'user',content:writingTransport}]);assert.ok(!JSON.stringify(messages.at(-1).content).includes(eveningWritingPrompt));return{text:'NO_WRITE'};};
  const before=JSON.stringify(store.page().turns);
  for(const trigger of [noonWritingTrigger,eveningWritingTrigger])await converse({store,provider,model:'fixture',settings:store.preferences(),conversation:'main',purpose:'writing',messages:[...store.writingContext('main'),{role:'user',content:trigger}]});
  assert.equal(JSON.stringify(store.page().turns),before);store.memory.reconcile('main');assert.ok(!JSON.stringify(store.memory.export()).includes('写作检查'));assert.match(eveningWritingPrompt,/不代表 User 此刻提出了要求/);assert.match(eveningWritingPrompt,/不要把它当作用户发言延续到普通聊天中/);
  assert.match(eveningWritingPrompt,/再给 User 写一张小纸条/);assert.doesNotMatch(eveningWritingPrompt,/可以不写|也可以不写|什么都不写|NO_WRITE/);
  assert.deepEqual(offered,['recall_memory','get_story_timeline','prepare_writing','review_writing','browse_writing_material','search_memory_source','read_writings','write_note','write_piece']);
  assert.equal(store.entries('diary').length,0);assert.equal(store.entries('note').length,0);
});

test('subscription replay labels writing wakeup as an app event while chat remains a user message',()=>{
  const messages=[{role:'assistant',content:'上次的回复'},{role:'user',content:'旧实现曾放在这里的邀请文字'}];
  assert.deepEqual(replay(messages,'writing'),[{type:'text',text:writingTransport}]);
  assert.doesNotMatch(replay(messages,'writing').map(b=>b.text).join(''),/以下是当前用户消息/);
  assert.match(replay(messages).map(b=>b.text).join(''),/以下是当前用户消息/);
});
test('evening writing cannot call unrelated tools or write the same kind twice',async t=>{
 const store=enabledStore();t.after(()=>store.close());
 const provider=async ({labExecute})=>{
  assert.deepEqual(await labExecute('recall_memory',{}),[]);
  await labExecute('prepare_writing',{query:'一句简短的惦记'});
  const writing_index={topic:'惦记',angle:'一个小观察',point:'想起了',sources:[]};
  const reviewed=await labExecute('review_writing',{kind:'note',text:'想留下的一句话',writing_index});
  await labExecute('write_note',{text:'想留下的一句话',writing_index,review_id:reviewed.reviewId,color:'mint'});
  await assert.rejects(labExecute('write_note',{text:'第二张',color:'rose'}),/最多写一次/);
  await assert.rejects(labExecute('read_album',{reason:'闲逛'}),/仅开放.*回忆检索/);
  return{text:'DONE'};
 };
 await converse({store,provider,model:'fixture',settings:store.preferences(),conversation:'main',purpose:'writing',messages:[{role:'user',content:eveningWritingTrigger}]});
 assert.equal(store.entries('note').length,1);assert.equal(store.entries('diary').length,0);
});

test('writing gets scoped recent works and older seeds without feeding works into memory',async t=>{
 const store=enabledStore();t.after(()=>store.close());
 const other=store.newConversation('other');
 for(let i=0;i<12;i++)store.memory.put('main',{kind:'event',title:'素材'+i,key:'seed.'+i,body:'旧事'+i});
 for(const [conversation,title,text,trashed] of [['main','one','FIRST_WORK',false],['main','two','SECOND_WORK',false],[other.id,'private','OTHER_STORY',false],['main','deleted','DELETED_WORK',true]])store.putEntry('diary',{title,text,sourceConversation:conversation,author:'claude',trashed});
 const before=JSON.stringify(store.memory.export());
 const provider=async({system,labExecute})=>{
   const payload=systemText(system);assert.match(payload,/FIRST_WORK/);assert.match(payload,/SECOND_WORK/);assert.match(payload,/olderMaterials/);assert.doesNotMatch(payload,/OTHER_STORY|DELETED_WORK/);
   const rows=await labExecute('read_writings',{});assert.equal(rows.length,2);
   assert.equal((await labExecute('read_writings',{id:rows[0].id})).source,'writing_expression_not_fact');
   return{text:'NO_WRITE'};
 };
 await converse({store,provider,model:'fixture',settings:store.preferences(),conversation:'main',purpose:'writing',messages:[{role:'user',content:eveningWritingTrigger}]});
 assert.equal(JSON.stringify(store.memory.export()),before);
 const all=store.memory.writingSeeds('main',0,8,false),older=store.memory.writingSeeds('main',0,8,true);
 assert.equal(older.length,8);assert.notDeepEqual(older,all);
});
