import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {executeTool,runtimePrompt,toolDefinitions,colors} from '../server/space.mjs';
import {eveningWritingPrompt} from '../server/evening-writing.mjs';
test('writing compares bounded same-story original notes without treating them as facts',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 for(let i=0;i<15;i++)store.putEntry('note',{text:'OWN_'+i,author:'claude',sourceConversation:'main',characterId:'original',color:'mint'});
 for(const data of [{sourceConversation:'other'},{author:'user'},{trashed:true},{characterId:'other'}])store.putEntry('note',{text:'EXCLUDED',author:'claude',sourceConversation:'main',characterId:'original',color:'mint',...data});
 const before=JSON.stringify(store.memory.export());const prompt=runtimePrompt(store,{purpose:'writing',conversation:'main'});
 assert.match(prompt,/writingHistory/);assert.doesNotMatch(prompt,/EXCLUDED/);assert.equal((prompt.match(/OWN_/g)||[]).length,15);assert.equal(JSON.stringify(store.memory.export()),before);
 assert.match(eveningWritingPrompt,/小纸条单独选材/);assert.match(eveningWritingPrompt,/换几个词不算新内容/);
 assert.doesNotMatch(runtimePrompt(store,{purpose:'chat',conversation:'main'}),/writingHistory/);
});
test('model notes default random, background overrides habitual color and avoids previous; explicit chat colors survive',t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-04T00:00:00Z')});
 const store=openStore(':memory:');t.after(()=>store.close());const settings={conversation:'main',purpose:'writing'};
 let last='mint';store.putEntry('note',{text:'previous',author:'claude',sourceConversation:'main',characterId:'original',color:last});
 for(let i=0;i<20;i++){const result=executeTool(store,'write_note',{text:'note '+i,color:'mint'},false,settings);const row=store.entries('note').find(e=>e.id===result.id);assert.ok(colors.includes(row.data.color));assert.notEqual(row.data.color,last);last=row.data.color;}
 const result=executeTool(store,'write_note',{text:'default'},false,{...settings,purpose:'chat'});assert.ok(colors.includes(store.entries('note').find(e=>e.id===result.id).data.color));
 const explicit=executeTool(store,'write_note',{text:'explicit',color:'rose'},false,{...settings,purpose:'chat'});assert.equal(store.entries('note').find(e=>e.id===explicit.id).data.color,'rose');
 assert.throws(()=>executeTool(store,'write_note',{text:'explicit'},false,settings),/后台去重/);
 assert.deepEqual(toolDefinitions().find(t=>t.name==='write_note').input_schema.required,['text']);
});
