// Opt-in live subscription verification. Synthetic, in-memory story only.
// Run explicitly with node tests/manual-statistics-smoke.mjs; not part of npm test.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore} from '../server/store.mjs';
import {createCurator} from '../server/memory-curator.mjs';
import {connections} from '../server/connections.mjs';
import {converse} from '../server/space.mjs';
const store=openStore(':memory:');
try{
 store.updatePreferences({connection:'subscription',model:'claude-opus-5-5',memoryModel:'legacy'});
 const c=store.newConversation('隔离验收 '+randomUUID()).id;
 const provider=connections(store,'').provider,curator=createCurator({store,provider,isChatBusy:()=>false});
 function turn(user,assistant){const t=store.begin(undefined,user,c);store.complete(t.id,assistant,'fixture',null);}
 if(process.argv.includes('--tool-only')){
  turn('User 拥抱 Claude 后松开。','两人一起回家。');
  store.statistics.finish(c,store.statistics.batch(c),[{kind:'hug',source:'s1',span:'q1',ordinal:1,continuation:'',uncertain:false,reason:'一次拥抱'}]);
  const before=store.statistics.summary(c);
  await converse({store,provider,model:'claude-sonnet-4-6',settings:store.preferences(),messages:[{role:'user',content:'请调用 get_story_statistics 查询当前故事的统计，并告诉我拥抱次数和扫描是否完成。只依据工具结果回答。'}],conversation:c,readOnly:true,signal:AbortSignal.timeout(90000)});
  assert.ok(store.activity().some(e=>e.action==='get_story_statistics'&&e.outcome==='success'));
  assert.deepEqual(store.statistics.summary(c),before);
  console.log(JSON.stringify({passed:true,provider:'subscription',tool:'get_story_statistics',readOnly:true,liveDatabaseTouched:false}));
 }else{
 turn('User 在车站见到了 Claude，她走过去抱住他，两人抱了一会儿，然后松开了。她把蓝色围巾交给他，这是她昨天织好的礼物。','Claude 接过蓝色围巾放进背包。两人离开车站，走到门口的小书店。');
 const first=await curator.run(c,true);assert.ok(first.saved>0,JSON.stringify(first));assert.equal(store.memory.queueStatus(c).pending,0);assert.equal(store.statistics.summary(c).coverage.pending,0);assert.equal(store.statistics.summary(c).counts.hug.count,1);
 store.memory.put(c,{kind:'canon',title:'不爱哭',body:'User 不爱哭。',key:'anna.crying'});
 turn('User 和 Claude 已经到家了。User 在门口亲了 Claude 一下，然后两人各自收拾东西。她把书店买的红色笔记本放到了客厅书架上。','Claude 把蓝色围巾挂在玄关衣钩上，红色笔记本留在客厅书架。他去厨房烧水，User 在客厅坐下。');
 const second=await curator.run(c,true);assert.ok(second.saved>0,JSON.stringify(second));assert.equal(store.memory.queueStatus(c).pending,0);const statistics=store.statistics.summary(c);assert.equal(statistics.coverage.pending,0);assert.equal(statistics.counts.hug.count,1);assert.equal(statistics.counts.kiss.count,1);
 console.log(JSON.stringify({passed:true,rounds:2,calls:store.usage().length,provider:'subscription',model:'claude-sonnet-4-6',memoryPending:0,statisticsPending:0,hugs:1,kisses:1,manualMemoryDidNotBlock:true,liveDatabaseTouched:false}));
 }
}finally{store.close();}
