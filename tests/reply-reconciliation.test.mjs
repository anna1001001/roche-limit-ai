import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {converse} from '../server/space.mjs';
import {monologueStream} from '../server/monologue.mjs';
import {subscriptionResultText} from '../server/subscription.mjs';

test('completed text repairs a partial stream without generating another reply',async()=>{
 const store=openStore(':memory:');let visible='',calls=0;
 try{const result=await converse({store,settings:store.preferences(),conversation:'main',purpose:'chat',model:'claude-opus-5-5',messages:[{role:'user',content:'fixture'}],onDelta:s=>visible+=s,provider:async o=>{calls++;o.onDelta('一');return{text:'一段完整回复。',model:o.model};}});
 assert.equal(result.text,'一段完整回复。');assert.equal(visible,'一段完整回复。');assert.equal(calls,1);
 }finally{store.close();}
});
test('conflicting final text fails without joining two different replies or retrying',async()=>{
 const store=openStore(':memory:');let visible='',calls=0;
 try{await assert.rejects(converse({store,settings:store.preferences(),conversation:'main',purpose:'chat',model:'claude-opus-5-5',onDelta:s=>visible+=s,provider:async o=>{calls++;o.onDelta('已收到的片段');return{text:'另一份内容',model:o.model};}}),/不一致/);
 assert.equal(visible,'已收到的片段');assert.equal(calls,1);
 }finally{store.close();}
});
test('subscription result repairs a prefix and preserves preceding tool-round text',()=>{
 assert.equal(subscriptionResultText('chat',{result:'一段完整回复'},'一'),'一段完整回复');
 assert.equal(subscriptionResultText('chat',{result:'完成了。'},'我查一下。完成了。'),'我查一下。完成了。');
 assert.throws(()=>subscriptionResultText('chat',{result:'不同内容'},'片段'),/不一致/);
});
function split(chunks){let text='',mono='',ends=[];const p=monologueStream({onText:s=>text+=s,onMonologue:s=>mono+=s,onEnd:x=>ends.push(x)});for(const c of chunks)p.push(c);p.finish();return{text,mono,ends};}
test('tagged monologues separate after a preface and across every streamed boundary',()=>{
 for(const [open,close] of [['<roche_monologue>','</roche_monologue>'],['<monologue>','</monologue>'],['[monologue]','[/monologue]'],['【monologue】','【/monologue】']]){
  const raw='前文。'+open+'虚构内心。'+close+'正式回复。';
  for(let i=0;i<=raw.length;i++)assert.deepEqual(split([raw.slice(0,i),raw.slice(i)]),{text:'前文。正式回复。',mono:'虚构内心。',ends:[true]});
  assert.deepEqual(split([...raw]),{text:'前文。正式回复。',mono:'虚构内心。',ends:[true]});
 }
});
test('literal code tags and untagged prose are preserved; truncated tagged material stays separate',()=>{
 for(const raw of ['这里的 monologue 是一个词。','示例 `<monologue>literal</monologue>`。','```xml\n<roche_monologue>literal</roche_monologue>\n```'])assert.deepEqual(split([...raw]),{text:raw,mono:'',ends:[]});
 assert.deepEqual(split([...('前文。【monologue】未完成')]),{text:'前文。',mono:'未完成',ends:[false]});
});

test('tilde fences and longer closing fences preserve examples then resume monologue separation',()=>{
 for(const code of ['~~~xml\n<monologue>literal</monologue>\n~~~','```xml\n<monologue>literal</monologue>\n````','   ~~~~xml\n<monologue>literal</monologue>\n   ~~~~~','```<monologue>literal</monologue>```']){
  const raw=code+'\n【monologue】actual【/monologue】正文';
  for(let i=0;i<=raw.length;i++)assert.deepEqual(split([raw.slice(0,i),raw.slice(i)]),{text:code+'\n正文',mono:'actual',ends:[true]});
  assert.deepEqual(split([...raw]),{text:code+'\n正文',mono:'actual',ends:[true]});
 }
});

test('a large recovered chunk preserves ordinary prose and separates the trailing marker',()=>{
 const plain='普通正文。'.repeat(20000);
 assert.deepEqual(split([plain+'【monologue】aside【/monologue】结束']),{text:plain+'结束',mono:'aside',ends:[true]});
});

test('indented and quoted code survive while escaped backticks do not hide real monologues',()=>{
 const samples=[
  ['    <monologue>literal</monologue>\n\n【monologue】actual【/monologue】正文','    <monologue>literal</monologue>\n\n正文'],
  ['A literal \\` <monologue>actual</monologue>正文','A literal \\` 正文'],
  ['> ```xml\n> <monologue>literal</monologue>\n> ````\n\n【monologue】actual【/monologue】正文','> ```xml\n> <monologue>literal</monologue>\n> ````\n\n正文'],
  ['paragraph\n    <monologue>actual</monologue>正文','paragraph\n    正文']
 ];
 for(const [raw,text] of samples){
  for(let i=0;i<=raw.length;i++)assert.deepEqual(split([raw.slice(0,i),raw.slice(i)]),{text,mono:'actual',ends:[true]});
  assert.deepEqual(split([...raw]),{text,mono:'actual',ends:[true]});
 }
});
test('unexpected tags are isolated even when character-monologue generation is off',async()=>{
 const store=openStore(':memory:');let visible='',mono='',summary='';
 try{const result=await converse({store,settings:store.preferences(),conversation:'main',purpose:'chat',model:'claude-opus-5-5',onDelta:s=>visible+=s,onMonologue:b=>mono+=b.text,onThinking:s=>summary+=s,provider:async o=>{o.onMessageStart();o.onThinking('上游摘要');o.onDelta('前文。【monologue】虚构内心【/monologue】回复');return{text:'前文。【monologue】虚构内心【/monologue】回复',model:o.model};}});
 assert.equal(visible,'前文。回复');assert.equal(result.text,'前文。回复');assert.equal(mono,'虚构内心');assert.equal(summary,'上游摘要');
 }finally{store.close();}
});
