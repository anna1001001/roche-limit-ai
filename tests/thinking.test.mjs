import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {streamReply} from '../server/anthropic.mjs';

test('only readable thinking reaches callback; signed blocks survive tool continuation',async()=>{
 let requestBody;const received=[];
 const events=[{type:'message_start',message:{model:'claude-opus-5-5'}},{type:'content_block_start',index:0,content_block:{type:'thinking',thinking:'Initial ',signature:''}},{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'summary'}},{type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'SIGNATURE_NOT_FOR_UI'}},{type:'content_block_start',index:1,content_block:{type:'redacted_thinking',data:'ENCRYPTED_NOT_FOR_UI'}},{type:'content_block_start',index:2,content_block:{type:'text',text:''}},{type:'content_block_delta',index:2,delta:{type:'text_delta',text:'Answer'}},{type:'message_delta',delta:{stop_reason:'end_turn'}},{type:'message_stop'}];
 const result=await streamReply({model:'claude-opus-5-5',thinking:{type:'adaptive',display:'summarized'},messages:[],onThinking:t=>received.push(t),request:async(_,o)=>{requestBody=JSON.parse(o.body);return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));}});
 assert.deepEqual(requestBody.thinking,{type:'adaptive',display:'summarized'});assert.equal(received.join(''),'Initial summary');assert.equal(result.text,'Answer');assert.equal(result.content[0].signature,'SIGNATURE_NOT_FOR_UI');assert.equal(result.content[1].data,'ENCRYPTED_NOT_FOR_UI');
});

async function fixture(t,provider){
 const store=openStore(':memory:');const server=createApp({store,apiKey:'synthetic',model:'claude-opus-5-5',provider});server.listen(0,'127.0.0.1');await once(server,'listening');
 const base='http://127.0.0.1:'+server.address().port;const status=await fetch(base+'/api/status').then(r=>r.json());
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
 return {store,base,send:async input=>{const r=await fetch(base+'/api/chat',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':status.csrfToken},body:JSON.stringify(input)});assert.equal(r.status,200);return(await r.text()).trim().split('\n').map(JSON.parse);}};
}

test('summary streams, persists separately, stays out of future context and memory; edit and regeneration version it',async t=>{
 let calls=0;const received=[];const f=await fixture(t,async o=>{received.push(o);calls++;o.onThinking('SUMMARY_ONLY_'+calls);o.onDelta('ANSWER_'+calls);return{text:'ANSWER_'+calls,model:o.model};});
 const id=randomUUID();const events=await f.send({id,text:'USER_SOURCE'});assert.equal(events.at(-1).type,'done');assert.ok(events.some(e=>e.type==='thinking'));assert.equal(received[0].thinking.display,'summarized');
 const turn=f.store.get(id);assert.equal(JSON.parse(turn.thinking_json).blocks[0].text,'SUMMARY_ONLY_1');assert.equal(turn.assistant_text,'ANSWER_1');
 const next=randomUUID();await f.send({id:next,text:'NEXT_SOURCE'});assert.ok(!JSON.stringify(received[1].messages).includes('SUMMARY_ONLY'));
 f.store.memory.reconcile('main');assert.ok(!JSON.stringify(f.store.memory.export()).includes('SUMMARY_ONLY'));
 f.store.changeMessage(id,'assistant','edit','EDITED',turn.revision);const edited=f.store.get(id);assert.notEqual(JSON.parse(edited.thinking_json).revision,edited.revision);assert.equal(f.store.get(next),undefined);
 const regen=await f.send({id,regenerate:true,revision:edited.revision});assert.equal(regen.at(-1).type,'done');const newSummary=JSON.parse(f.store.get(id).thinking_json);assert.equal(newSummary.blocks[0].text,'SUMMARY_ONLY_3');assert.equal(newSummary.revision,f.store.get(id).revision);
 for(const file of ['thinking.js','thinking.css'])assert.equal((await fetch(f.base+'/'+file)).status,200);
});

test('failed generation keeps partial summary and retry replaces it; no-summary requests remain usable',async t=>{
 let n=0;const f=await fixture(t,async o=>{if(++n===1){o.onThinking('partial summary');throw Error('synthetic interruption');}o.onDelta('Complete');return{text:'Complete',model:o.model};});
 const id=randomUUID();assert.equal((await f.send({id,text:'test'})).at(-1).type,'failed');assert.equal(JSON.parse(f.store.get(id).thinking_json).blocks[0].text,'partial summary');
 assert.equal((await f.send({id,retry:true})).at(-1).type,'done');assert.deepEqual(JSON.parse(f.store.get(id).thinking_json).blocks,[]);
});

test('tool rounds keep their readable summaries in order without putting signatures in UI',async t=>{
 let n=0;const f=await fixture(t,async o=>{n++;o.onThinking('ROUND_'+n);if(n===1)return{model:o.model,text:'',content:[{type:'thinking',thinking:'ROUND_1',signature:'signed'},{type:'tool_use',id:'tool1',name:'recall_memory',input:{query:'synthetic'}}],reason:'tool_use'};
 assert.equal(o.messages.at(-2).content[0].signature,'signed');o.onDelta('Done');return{model:o.model,text:'Done'};});
 const id=randomUUID();assert.equal((await f.send({id,text:'test'})).at(-1).type,'done');assert.deepEqual(JSON.parse(f.store.get(id).thinking_json).blocks,[{round:0,text:'ROUND_1'},{round:1,text:'ROUND_2'}]);
});
