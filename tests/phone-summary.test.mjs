import test from 'node:test';import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';import {createCurator} from '../server/memory-curator.mjs';
const line={id:'line-one',role:'assistant',status:'complete',text:'[softly] 下午三点在书店见，带两本书。'};
const candidate={kind:'plan',title:'书店见面与两本书',body:'这次通话中约定下午三点在书店见面，并带两本书。',key:'bookstore',character_identity:false,uncertain:false,retrospective:false,salience:'lasting',evidence:[{source:'s1',quote:'下午三点在书店见，带两本书。'}]};
function fixture(t,connection,provider){const store=openStore(':memory:');store.updatePreferences({model:'fixture',memoryModel:'follow',connection});t.after(()=>store.close());return {store,curator:createCurator({store,provider,isChatBusy:()=>false})};}
test('official phone summary sends only selected words without audio tags and accounts for its model call',async t=>{
 let sent;const f=fixture(t,'api',async o=>{sent=o;return {text:JSON.stringify({cards:[candidate]}),usage:{input_tokens:20,output_tokens:30}};});
 const cards=await f.curator.summarizePhone('main',[line]);assert.equal(cards[0].title,candidate.title);assert.deepEqual(cards[0].lineIds,[line.id]);
 assert.ok(!sent.messages[0].content.includes('[softly]'));assert.match(sent.system,/不根据声音标签推断新事实/);assert.equal(sent.tools.length,0);assert.equal(f.store.usage()[0].purpose,'memory:phone');assert.equal(f.store.usage()[0].status,'complete');assert.equal(f.store.memory.list('main').length,0);
});
test('APIPod uses existing structured delivery and resolves only provided evidence spans',async t=>{
 const f=fixture(t,'apipod',async o=>{const payload=JSON.parse(o.messages[0].content);assert.equal(payload.selections[0].spans[0].id,'q1');assert.equal(o.purpose,'memory:curation');assert.ok(o.output_config.format.schema.properties.cards.items.properties.evidence.items.properties.quote_id);return {text:JSON.stringify({cards:[{...candidate,evidence:[{source:'s1',quote_id:'q1'}]}]})};});
 assert.equal((await f.curator.summarizePhone('main',[line]))[0].body,candidate.body);
});
test('bad evidence, raw transcript, tags, truncation and malformed JSON are rejected without saving',async t=>{
 for(const result of [{text:'bad json'},{text:JSON.stringify({cards:[{...candidate,evidence:[{source:'s9',quote:'invented'}]}]})},{text:JSON.stringify({cards:[{...candidate,body:'Claude：原文转录'}]})},{text:JSON.stringify({cards:[{...candidate,title:'[chuckles] 标题'}]})},{reason:'max_tokens',text:JSON.stringify({cards:[candidate]})}]){
  const f=fixture(t,'api',async()=>result);await assert.rejects(f.curator.summarizePhone('main',[line]));assert.equal(f.store.memory.list('main').length,0);assert.equal(f.store.usage()[0].status,'failed');assert.equal(f.curator.running,false);
 }
});
test('no useful facts returns no cards; overlong selections fail before billing',async t=>{
 let calls=0;const f=fixture(t,'api',async()=>{calls++;return {text:'{"cards":[]}'};});assert.deepEqual(await f.curator.summarizePhone('main',[{...line,text:'嗯，好。'}]),[]);
 await assert.rejects(f.curator.summarizePhone('main',[{...line,text:'长'.repeat(30001)}]),/分批/);assert.equal(calls,1);assert.equal(f.curator.running,false);
});
