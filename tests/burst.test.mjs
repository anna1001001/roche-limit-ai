import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {splitReply,BREAK,plainReply} from '../public/burst.js';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
test('natural split handles streaming marker, empty segments, code fences and ten-part cap without loss',()=>{
 assert.deepEqual(splitReply('你好\n<|message_',true),[]);
 assert.deepEqual(splitReply('你好\n'+BREAK+'\n再见',true),['你好']);
 assert.deepEqual(splitReply(BREAK+'\n你好\n'+BREAK),['你好']);
 assert.equal(splitReply('```\n'+BREAK+'\n```').length,1);
 const parts=splitReply(Array.from({length:14},(_,i)=>'内容'+i).join('\n'+BREAK+'\n'));
 assert.equal(parts.length,10);assert.ok(parts[9].includes('内容13'));
});
test('control markers never leak in plain or split presentation, including partial and inline tokens',()=>{
 const raw='第一句。'+BREAK+'第二句。';assert.deepEqual(splitReply(raw),['第一句。','第二句。']);assert.equal(plainReply(raw),'第一句。\n\n第二句。');
 for(let i=1;i<=BREAK.length;i++)assert.ok(!plainReply('正文'+BREAK.slice(0,i),true).includes('<'));
 assert.equal(plainReply('正文<|message_bre'),'正文');assert.ok(!splitReply('```\n'+BREAK+'\n```')[0].includes(BREAK));
});
test('off snapshots save one reply; historical model context drops markers without changing stored on replies',()=>{
 const store=openStore(':memory:');try{
 store.setNaturalChat('main',true,0);store.begin('on','one');store.complete('on','A\n'+BREAK+'\nB','fixture',null);
 store.setNaturalChat('main',false,1);const next=store.begin('off','two');assert.ok(!JSON.stringify(store.context(next)).includes(BREAK));assert.ok(store.get('on').assistant_text.includes(BREAK));
 store.complete('off','C\n'+BREAK+'\nD','fixture',null);assert.ok(!store.get('off').assistant_text.includes(BREAK));assert.equal(JSON.parse(store.get('on').persona_json).naturalChat,true);assert.equal(JSON.parse(store.get('off').persona_json).naturalChat,false);
 }finally{store.close();}
});
test('four bubbles use one call, compose with persona, persist by window; segment deletion removes context text',async t=>{
 const store=openStore(':memory:');let calls=0,system='';
 const server=createApp({store,apiKey:'fake',model:'fixture',provider:async args=>{calls++;system=args.system;return {text:['FIRST','SECOND','THIRD','FOURTH'].join('\n'+BREAK+'\n'),model:'fixture'};}});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();store.close();});
 const base='http://127.0.0.1:'+server.address().port,csrf=(await(await fetch(base+'/api/status')).json()).csrfToken;
 const post=(path,data)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(data)});
 assert.equal((await fetch(base+'/api/conversation-natural',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,403);
 store.saveModeSlot({id:'mode-1',name:'test',prompt:'PERSONA_KEEP',revision:0});store.selectMode('main','mode-1',0,1);
 assert.equal((await post('/api/conversation-natural',{conversation:'main',enabled:true,revision:1})).status,200);
 assert.equal((await post('/api/conversation-natural',{conversation:'main',enabled:false,revision:1})).status,409);
 assert.equal(calls,0);assert.equal(store.conversationPersona(store.newConversation('other').id).naturalChat,false);
 const id=randomUUID();await(await post('/api/chat',{id,conversation:'main',text:'hello'})).text();assert.equal(calls,1);assert.ok(system.includes('PERSONA_KEEP'));assert.ok(system.includes('自然社交'));assert.equal(splitReply(store.get(id).assistant_text).length,4);assert.equal(JSON.parse(store.get(id).persona_json).naturalChat,true);
 const turn=store.get(id);assert.equal((await post('/api/messages',{id,conversation:'main',role:'assistant',action:'delete',segment:1,revision:turn.revision})).status,200);
 assert.ok(!store.get(id).assistant_text.includes('SECOND'));assert.ok(store.get(id).assistant_text.includes('FOURTH'));
 assert.equal((await post('/api/messages',{id,conversation:'main',role:'assistant',action:'delete',segment:99,revision:store.get(id).revision})).status,400);
 await post('/api/conversation-natural',{conversation:'main',enabled:false,revision:2});assert.equal(store.conversationPersona('main').modeId,'mode-1');assert.equal(store.conversationPersona('main').naturalChat,false);
 assert.equal(calls,1);
});
