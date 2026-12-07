import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {executeTool,runtimePrompt} from '../server/space.mjs';
import * as identity from '../server/identity.mjs';
import {createSpeech} from '../server/speech.mjs';

function fixture(t){
 const store=openStore(':memory:');t.after(()=>store.close());
 const other=store.newConversation('Same Persona, another story');
 const slot=store.saveModeSlot({...store.preferences().modeSlots[0],prompt:'SAME_PERSONA'});
 for(const id of ['main',other.id])store.selectMode(id,slot.id,0,slot.revision);
 assert.equal(store.conversationPersona('main').modeId,store.conversationPersona(other.id).modeId);
 const note=(text,sourceConversation)=>store.putEntry('note',{text,color:'mint',author:'claude',...(sourceConversation?{sourceConversation}:{})});
 return {store,other:other.id,a:note('ONLY_STORY_A','main'),b:note('ONLY_STORY_B',other.id),legacy:note('UNASSIGNED_LEGACY'),settings:{conversation:'main',purpose:'chat'}};
}

test('model note reads use exact story IDs and never all, unassigned or a reused Persona',t=>{
 const {store,other,settings}=fixture(t);
 assert.deepEqual(executeTool(store,'read_notes',{},false,settings).notes.map(n=>n.text),['ONLY_STORY_A']);
 assert.deepEqual(executeTool(store,'read_notes',{},false,{...settings,conversation:other}).notes.map(n=>n.text),['ONLY_STORY_B']);
 for(const conversation of [undefined,'all','unassigned','missing'])assert.deepEqual(executeTool(store,'read_notes',{},false,{...settings,conversation}).notes,[]);
 store.setConversationDeleted('main',true);
 assert.deepEqual(executeTool(store,'read_notes',{},false,settings).notes,[]);
});

test('model cannot mutate another story or unassigned notes by guessing their IDs',t=>{
 const {store,a,b,legacy,settings}=fixture(t),before=JSON.stringify(store.entries('note'));
 for(const entry of [b,legacy])for(const name of ['edit_note','trash_note'])assert.throws(()=>executeTool(store,name,{id:entry.id,revision:entry.revision,text:'WRONG'},false,settings),/本故事|本对话/);
 assert.equal(JSON.stringify(store.entries('note')),before);
 executeTool(store,'edit_note',{id:a.id,revision:a.revision,text:'A_EDITED'},false,settings);
 assert.equal(store.entry(a.id).data.text,'A_EDITED');
});

test('model writes require a valid selected story and preserve its source',t=>{
 const {store,settings}=fixture(t),before=store.entries('note').length;
 for(const conversation of [undefined,'all','unassigned','missing'])assert.throws(()=>executeTool(store,'write_note',{text:'REJECT'},false,{...settings,conversation}),/故事|对话/);
 assert.equal(store.entries('note').length,before);
 const saved=executeTool(store,'write_note',{text:'NEW_A'},false,settings);
 assert.equal(store.entry(saved.id).data.sourceConversation,'main');
 store.setConversationDeleted('main',true);
 assert.throws(()=>executeTool(store,'write_piece',{title:'No',text:'DELETED'},false,settings),/故事|对话/);
});

test('old receipts cannot inject another story or unassigned note labels into runtime context',t=>{
 const {store,a,b,legacy,other,settings}=fixture(t),turn=store.begin(undefined,'CURRENT_A','main');
 for(const entry of [a,b,legacy])store.recordToolReceipt(turn.id,'edit_note','success',{id:entry.id});
 const prompt=runtimePrompt(store,{...settings,sourceTurnId:turn.id});
 assert.match(prompt,/ONLY_STORY_A/);assert.doesNotMatch(prompt,/ONLY_STORY_B|UNASSIGNED_LEGACY/);
 const foreignTurn=store.begin(undefined,'CURRENT_B',other);store.recordToolReceipt(foreignTurn.id,'edit_note','success',{id:b.id});
 assert.doesNotMatch(runtimePrompt(store,{...settings,sourceTurnId:foreignTurn.id}),/ONLY_STORY_B/);
 assert.doesNotThrow(()=>runtimePrompt(store,{}));
});

test('WeChat source tools reject a story deleted during the model request',t=>{
 const {store,settings}=fixture(t);
 store.memory.put('main',{kind:'detail',title:'Private source',key:'source',body:'DELETED_STORY_MEMORY'});
 store.setConversationDeleted('main',true);
 for(const name of ['recall_memory','search_memory_source','get_story_timeline'])assert.throws(()=>executeTool(store,name,{query:'Private'},true,{...settings,purpose:'wechat',wechat:{tools:[]}}),/故事|对话/);
});

test('user browse includes all and unassigned without mutating legacy metadata',t=>{
 const {store,a,b,legacy}=fixture(t),before=JSON.stringify(store.entries('note'));
 assert.equal(typeof identity.filterArtifactEntries,'function');
 const ids=scope=>identity.filterArtifactEntries(store,'note',scope).map(e=>e.id).sort();
 assert.deepEqual(ids('all'),[a.id,b.id,legacy.id].sort());
 assert.deepEqual(ids('main'),[a.id]);assert.deepEqual(ids('unassigned'),[legacy.id]);
 assert.throws(()=>ids('missing'),/故事|对话/);
 assert.equal(JSON.stringify(store.entries('note')),before);
});

test('model writings reject foreign IDs and do not follow caller-supplied browse scope',t=>{
 const {store,other,settings}=fixture(t);
 const a=store.putEntry('diary',{title:'A',text:'A_BODY',sourceConversation:'main'}),b=store.putEntry('diary',{title:'B',text:'B_BODY',sourceConversation:other});
 store.putEntry('diary',{title:'Old',text:'OLD_BODY'});
 assert.deepEqual(executeTool(store,'read_writings',{conversation:'all'},false,settings).map(e=>e.id),[a.id]);
 assert.throws(()=>executeTool(store,'read_writings',{id:b.id,conversation:other},false,settings),/本对话/);
});

test('recordings filter before pagination by immutable story source, preserving shared voice settings',t=>{
 const {store,other}=fixture(t),prefs=store.preferences().speech;
 for(const [conversation,prefix,count] of [['main','a',31],[other,'b',2]]){
  const turn=store.begin(undefined,prefix,conversation);store.complete(turn.id,prefix,'fixture',null);
  for(let i=0;i<count;i++)store.speech.save({id:prefix+i,key:prefix+i,turn:store.get(turn.id),model:'eleven_v4',chars:1,credits:0,text:prefix,audio:Buffer.from('fixture')});
 }
 const speech=createSpeech({store,credentials:()=>({}),request:()=>{throw Error('No external voice calls');}});
 const a=speech.library(0,'main'),a2=speech.library(a.nextOffset,'main'),b=speech.library(0,other);
 assert.equal(a.clips.length,30);assert.equal(a2.clips.length,1);assert.equal(a2.nextOffset,null);
 assert.deepEqual(b.clips.map(c=>c.text),['b','b']);assert.ok(b.clips.every(c=>c.sourceConversation===other));
 assert.equal(speech.library(0,'all').clips.length,30);assert.deepEqual(speech.library(0,'unassigned').clips,[]);
 assert.throws(()=>speech.library(0,'missing'),/故事|对话/);
 assert.deepEqual(store.preferences().speech,prefs);
});
