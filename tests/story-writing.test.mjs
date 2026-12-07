import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../server/store.mjs';
import {createEveningWriting} from '../server/evening-writing.mjs';
import * as policy from '../server/task-policy.mjs';
import {writingEvent} from '../server/writing-invitation.mjs';

const at=Date.parse('2026-12-03T18:05:00+11:00'),slot='2026-12-03T18:00';
function fixture(t){const store=openStore(':memory:');t.after(()=>store.close());return store;}
function save(store,c,event,kinds=event.pendingKinds){for(const kind of kinds)store.writingSlots.save(event.slotKey,c,kind,()=>{const entry=store.putEntry(kind,{author:'claude',sourceConversation:c,text:'synthetic '+c});return {saved:true,id:entry.id};});}

test('new stories stay off until each is explicitly enabled, even with a shared Persona',async t=>{
 const store=fixture(t),other=store.newConversation('Same Persona');
 for(const c of ['main',other.id]){const turn=store.begin(undefined,'synthetic',c);store.complete(turn.id,'reply','fixture',null);}
 let calls=0;await createEveningWriting({store,isBusy:()=>false,now:()=>new Date(at),run:async()=>calls++}).tick();
 assert.equal(calls,0);assert.equal(store.writingSchedule('main').enabled,false);assert.equal(store.writingSchedule(other.id).enabled,false);
});

test('legacy paused migration preserves every old preference, delivery and entry value across reopen',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-story-writing-')),path=join(dir,'fixture.sqlite');let store=openStore(path);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 store.updatePreferences({writingConversation:'main',eveningWritingEnabled:false,writingStartsAt:'2026-11-30T12:00:00+11:00'});
 store.markEveningWriting(slot,'started','main',at);store.markEveningWriting(slot,'quiet','main',at);store.putEntry('note',{sourceConversation:'main',text:'OLD_VALUE',author:'claude'});store.close();
 let db=new DatabaseSync(path);db.exec('DROP TABLE IF EXISTS writing_schedules; DROP TABLE IF EXISTS writing_schedule_migration');
 const snapshot=()=>JSON.stringify(['preferences','evening_writing','entries'].map(table=>db.prepare('SELECT * FROM '+table).all()));const before=snapshot();db.close();
 store=openStore(path);assert.deepEqual(store.writingSchedule('main'),{conversation:'main',enabled:false,hours:[0,6,12,18],startsAt:'2026-11-30T12:00:00+11:00'});store.close();
 db=new DatabaseSync(path);assert.equal(snapshot(),before);db.close();store=openStore(path);
 let calls=0;await createEveningWriting({store,isBusy:()=>false,now:()=>new Date(at),run:async()=>calls++}).tick();assert.equal(calls,0);
});

test('two selected stories deliver the same Sydney slot once each, serialized with isolated receipts',async t=>{
 const store=fixture(t),other=store.newConversation('Second');store.updatePreferences({eveningWritingEnabled:false});
 for(const c of ['main',other.id])store.updateWritingSchedule(c,{enabled:true,hours:[6,18]});
 const calls=[],keys=[];let active=0,maximum=0;
 const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>new Date(at),run:async(c,s,e)=>{active++;maximum=Math.max(maximum,active);calls.push(c);keys.push(e.slotKey);assert.equal(e.slot,'18:00');await Promise.resolve();save(store,c,e);active--;}});
 await Promise.all([scheduler.tick(),scheduler.tick()]);await scheduler.tick();
 assert.deepEqual(new Set(calls),new Set(['main',other.id]));assert.equal(calls.length,2);assert.equal(new Set(keys).size,2);assert.equal(maximum,1);
 assert.deepEqual(store.entries('note').map(e=>e.data.sourceConversation).sort(),['main',other.id].sort());
});

test('selected hours use only the current six-hour window and never replay missed selected slots',async t=>{
 const store=fixture(t);store.updateWritingSchedule('main',{enabled:true,hours:[6,18]});let date=Date.parse('2026-12-03T12:15:00+11:00');const calls=[];
 const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>new Date(date),run:async(c,s,e)=>{calls.push(e.slot);save(store,c,e);}});
 await scheduler.tick();assert.deepEqual(calls,[]);date=at;await scheduler.tick();assert.deepEqual(calls,['18:00']);date=Date.parse('2026-12-04T00:05:00+11:00');await scheduler.tick();assert.deepEqual(calls,['18:00']);
});

test('retry remains on its immutable story and only missing item despite target/title changes',async t=>{
 const store=fixture(t),other=store.newConversation('Second');store.updateWritingSchedule('main',{enabled:true,hours:[18]});let date=at;const calls=[];
 const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>new Date(date),run:async(c,s,e)=>{calls.push(c);save(store,c,e,calls.length===1?['note']:e.pendingKinds);}});
 await scheduler.tick();store.updatePreferences({writingConversation:other.id});store.renameConversation('main','Renamed');date+=16*60000;await scheduler.tick();assert.deepEqual(calls,['main','main']);assert.equal(store.entries('note').length,1);assert.equal(store.entries('diary').length,1);
});

test('custom Sydney hours run once, expire after six hours and yield to the next selected hour',async t=>{
 const store=fixture(t);
 store.updateWritingSchedule('main',{enabled:true,hours:[23,9,8,13,11]});
 let date;const calls=[];
 const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>date,run:async(c,s,e)=>{calls.push(e.slot);save(store,c,e);}});
 for(const time of ['07:59','08:05','08:50','09:01','12:45','20:00','23:55']){
  date=new Date('2026-12-05T'+time+':00+11:00');await scheduler.tick();
 }
 assert.deepEqual(calls,['08:00','09:00','11:00','23:00']);
 assert.equal(store.entries('note').length,4);
 assert.equal(store.entries('diary').length,4);
});

test('legacy completed slots block only their original story and legacy partial retries use original key',async t=>{
 const store=fixture(t),other=store.newConversation('Second');for(const c of ['main',other.id])store.updateWritingSchedule(c,{enabled:true,hours:[18]});
 store.markEveningWriting(slot,'started','main',at-16*60000);save(store,'main',{slotKey:slot,pendingKinds:['note']});
 const calls=[];await createEveningWriting({store,isBusy:()=>false,now:()=>new Date(at),run:async(c,s,e)=>{calls.push([c,e.slotKey,e.pendingKinds]);save(store,c,e);}}).tick();
 assert.deepEqual(calls.find(c=>c[0]==='main'),['main',slot,['diary']]);assert.equal(calls.length,2);
 await createEveningWriting({store,isBusy:()=>false,now:()=>new Date(at+16*60000),run:async()=>assert.fail('replayed saved slot')}).tick();
});

test('pausing or deleting a scheduled story stops retries without moving it to another story',async t=>{
 const store=fixture(t),other=store.newConversation('Second');store.updateWritingSchedule('main',{enabled:true,hours:[18]});let calls=0,date=at;
 const scheduler=createEveningWriting({store,isBusy:()=>false,now:()=>new Date(date),run:async()=>calls++});await scheduler.tick();
 store.updateWritingSchedule('main',{enabled:false});date+=16*60000;await scheduler.tick();assert.equal(calls,1);
 store.updateWritingSchedule('main',{enabled:true});store.setConversationDeleted('main',true);store.updatePreferences({writingConversation:other.id});await scheduler.tick();assert.equal(calls,1);assert.throws(()=>store.updateWritingSchedule('main',{enabled:true}),/有效故事/);
});

test('schedule validation rejects unsafe hours and persists a canonical independent schedule',t=>{
 const store=fixture(t);assert.equal(typeof policy.validateWritingSchedule,'function');
 for(const input of [{enabled:1},{hours:[12,24]},{hours:['6']},{hours:[]},{hours:[6,6]},{hours:null}])assert.throws(()=>policy.validateWritingSchedule(input));
 const patch=policy.validateWritingSchedule({enabled:true,hours:[18,0,6]});assert.deepEqual(patch,{enabled:true,hours:[0,6,18]});
 assert.deepEqual(store.updateWritingSchedule('main',patch),{conversation:'main',enabled:true,hours:[0,6,18],startsAt:''});assert.throws(()=>store.updateWritingSchedule('missing',patch),/有效故事/);
});

test('slot sources are immutable and scoped triggers survive transport normalization',t=>{
 const store=fixture(t),other=store.newConversation('Second');store.markEveningWriting(slot,'started','main',at);
 assert.throws(()=>store.markEveningWriting(slot,'started',other.id,at),/失效/);
 const event={origin:'roche_system',kind:'scheduled',slot:'18:00',slotKey:slot+'@'+encodeURIComponent(other.id),pendingKinds:['note']};assert.deepEqual(writingEvent(event),event);
});

