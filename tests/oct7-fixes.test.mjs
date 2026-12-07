import test from 'node:test';import assert from 'node:assert/strict';import {openStore} from '../server/store.mjs';import {createPhone} from '../server/phone.mjs';import {misplacedComposition} from '../public/chat-interaction.js';
test('comma and Latin boundary repairs only the exact misplaced IME commit',()=>{
 const value='我们要出门了，NewYork的阳光',start=value.indexOf('NewYork'),snapshot={value,start,end:start};
 assert.deepEqual(misplacedComposition(snapshot,'我们要出门了今天，NewYork的阳光','今天'),{start:start-1,end:start+2,text:'，今天',caret:start+2});
 assert.equal(misplacedComposition(snapshot,'我们要出门了，今天NewYork的阳光','今天'),null);
 assert.equal(misplacedComposition(snapshot,'其他变化','今天'),null);assert.equal(misplacedComposition({...snapshot,end:start+3},value,'今天'),null);
});
test('phone memory anchored at current story; favorite survives soft deletion and restore',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());const turn=store.begin(undefined,'新的场景');store.complete(turn.id,'场景回复','fixture',null);
 const call=store.calls.start('main'),line=store.calls.add(call.id,'assistant','电话里的话');store.calls.audio(line.id,Buffer.from('audio'));store.calls.end(call.id);
 const phone=createPhone({store,settings:()=>store.preferences(),ready:()=>true});t.after(()=>phone.close());
 const saved=await phone.save(call.id,{lineIds:[line.id],title:'电话记忆',body:'用户确认的电话事项'});const card=store.memory.list('main').find(x=>x.id===saved.id);assert.equal(card.lifecycle.placement,'event');assert.ok(card.lifecycle.display_position>=turn.seq*10000000);assert.match(card.lifecycle.anchor_label,/电话记忆/);
 const f=phone.favorite(line.id);assert.equal(phone.favorite(line.id).id,f.id);phone.trash(call.id,true);assert.equal(phone.list('main').length,0);assert.equal(phone.list('main',true).length,1);assert.ok(store.speech.favoriteAudio(f.id));assert.equal(store.speech.library().rows.find(x=>x.id===f.id).transcript,'电话里的话');assert.equal(store.memory.list('main').length,1);phone.trash(call.id,false);assert.equal(phone.list('main').length,1);assert.equal(store.page().turns.length,1);
});
