import {writingCandidates} from '../server/writing-index.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {openStore} from '../server/store.mjs';import {executeTool,runtimePrompt,toolDefinitions,converse} from '../server/space.mjs';
test('writing index is bounded, scoped, source-aware and absent from main chat',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());const card=store.memory.put('main',{kind:'event',title:'旧事',body:'曾经一起在花园种树。'});
 const settings={...store.preferences(),conversation:'main',purpose:'writing'};
 const text='那天你把小树扶正，我才发现，一起等待它长大也是一种约定。';
 const result=executeTool(store,'write_note',{text,writing_index:{topic:'种树',angle:'等待成长',point:'一起等待',sources:[card.id,'invalid']}},false,settings);
 assert.ok(result.saved);assert.equal(store.writingIndex.brief('main')[0].angle,'等待成长');assert.equal(store.memory.list('main').length,1);assert.equal(store.page().turns.length,0);
 assert.throws(()=>executeTool(store,'write_note',{text},false,settings),/后台去重/);
 const selected=store.writingIndex.select('main',[{id:card.id},{id:'unused'}]);assert.equal(selected[0].id,'unused');
 assert.ok(!JSON.stringify(store.entries('note')[0].data).includes('writing_index'));
 assert.ok(!runtimePrompt(store,{...settings,purpose:'chat'}).includes('writingHistory'));assert.ok(!JSON.stringify(toolDefinitions(false,{purpose:'chat'})).includes('writing_index'));
 for(let i=0;i<12;i++)store.putEntry('note',{author:'claude',sourceConversation:'main',text:'一条独立旧纸条'+i});assert.equal(store.writingIndex.brief('main').length,13);
});
test('duplicate rejection allows a single rewrite, saved works cannot multiply',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());store.putEntry('note',{author:'claude',sourceConversation:'main',text:'这是一张此前已经写过的小纸条，请不要把完全相同的内容再次保存。'});let rejected=false;
 await converse({store,model:'fixture',settings:store.preferences(),conversation:'main',purpose:'writing',provider:async({labExecute})=>{
  await labExecute('prepare_writing',{query:'花盆和等待'});
  const writing_index={topic:'花盆',angle:'一起选蓝色',point:'一起等待成长',sources:[]};
  const old='这是一张此前已经写过的小纸条，请不要把完全相同的内容再次保存。';
  let r=await labExecute('review_writing',{kind:'note',text:old,writing_index});
  await assert.rejects(labExecute('write_note',{text:old,writing_index,review_id:r.reviewId}),/后台去重/);rejected=true;
  const text='突然想起我们上次选花盆，你认真比较了每一种蓝色。';r=await labExecute('review_writing',{kind:'note',text,writing_index});
  await labExecute('write_note',{text,writing_index,review_id:r.reviewId});
  await assert.rejects(labExecute('write_note',{text,writing_index,review_id:r.reviewId}),/最多写一次/);
  return {text:'DONE'};
 }});
 assert.equal(rejected,true);
 assert.equal(store.entries('note').length,2);assert.equal(store.page().turns.length,0);assert.equal(store.memory.list('main').length,0);
});

test('global material selection excludes every cited source before sampling, including old works and duplicate cards',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());const other=store.newConversation('other');
 const cards=Array.from({length:120},(_,i)=>store.memory.put('main',{kind:'event',title:'素材'+i,body:'独立素材内容'+i}));
 const work=store.putEntry('diary',{author:'claude',sourceConversation:'main',text:'历史作品'});
 store.writingIndex.record(work,'main',{sources:cards.slice(0,4).map(c=>c.id)});
 for(let n=4;n<116;n+=4){const e=store.putEntry('note',{author:'claude',sourceConversation:'main',text:'历史便笺'+n});store.writingIndex.record(e,'main',{sources:cards.slice(n,n+4).map(c=>c.id)});}
 for(let n=0;n<205;n++)store.putEntry('note',{author:'claude',sourceConversation:'main',text:'无来源旧作'+n});
 const clone=store.memory.put('main',{kind:'detail',title:'同事的另一张描述',body:cards[0].body});
 store.memory.put(other.id,{kind:'event',title:'FOREIGN',body:'FOREIGN'});
 const before=JSON.stringify(store.memory.export());
 const picked=writingCandidates(store,'main',17);
 assert.equal(picked.length,4);assert.deepEqual(new Set(picked.map(c=>c.id)),new Set(cards.slice(116).map(c=>c.id)));assert.ok(!picked.some(c=>c.id===clone.id));
 assert.equal(JSON.stringify(store.memory.export()),before);
 const last=store.putEntry('diary',{author:'claude',sourceConversation:'main',text:'最后四条也已写'});store.writingIndex.record(last,'main',{sources:cards.slice(116).map(c=>c.id)});
 assert.deepEqual(writingCandidates(store,'main',30),[]);
});
test('global candidates cover the entire pool and rotate even when no work is saved',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 const cards=Array.from({length:60},(_,i)=>store.memory.put('main',{kind:'event',title:'第'+i+'段',body:'不同时段的素材'+i}));
 const pool=store.memory.writingPool('main'),seen=new Set();
 for(let r=0;r<60;r++)for(const m of writingCandidates(store,'main',r))seen.add(m.id);
 assert.equal(seen.size,60);const first=writingCandidates(store,'main',0);
 assert.deepEqual(first.map(m=>pool.findIndex(p=>p.id===m.id)),[0,10,20,30,40,50]);
 assert.notDeepEqual(writingCandidates(store,'main',1),first);
});

test('unindexed legacy prose is excluded when the material was already expressed verbatim',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 const body='她在那条开满蓝色小花的巷子里停下脚步，认真地替我把大衣上快要掉落的扣子重新缝好。';
 store.memory.put('main',{kind:'event',title:'巷子里的扣子',body});
 const fresh=store.memory.put('main',{kind:'event',title:'新的地点',body:'在另一座城市看海'});
 store.putEntry('diary',{author:'claude',sourceConversation:'main',text:'那是一个很冷的下午。'+body+'后来我们慢慢走回了家。'});
 assert.deepEqual(writingCandidates(store,'main',0).map(c=>c.id),[fresh.id]);
});
