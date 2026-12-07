import test from 'node:test';
import assert from 'node:assert/strict';
import {melbourneTime} from '../server/time.mjs';
import {systemPrompt} from '../server/space.mjs';
import {openStore} from '../server/store.mjs';
test('Melbourne timestamps use the correct date and daylight saving offset',()=>{
 assert.match(melbourneTime('2026-09-13T17:19:50.268Z'),/2026年09月14日.*GMT\+10.*03:19:50/);
 assert.match(melbourneTime('2026-12-13T17:19:50.268Z'),/2026年12月14日.*GMT\+11.*04:19:50/);
});
test('timestamp toggle injects explicit local current time only when enabled',()=>{
 const store=openStore(':memory:');try{
  const settings=store.preferences();assert.ok(!systemPrompt(store,settings).includes('本次请求开始时间'));
  const prompt=systemPrompt(store,{...settings,timestamps:true});assert.ok(prompt.includes('Australia/Melbourne'));assert.ok(prompt.includes('不得在回复中复制'));
  const t=store.begin('time-test','hello');assert.ok(JSON.stringify(store.context(t,true)).includes('墨尔本 Australia/Melbourne'));assert.ok(!JSON.stringify(store.context(t,false)).includes('消息时间'));
 }finally{store.close();}
});
