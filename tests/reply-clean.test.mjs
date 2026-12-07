import test from 'node:test';import assert from 'node:assert/strict';
import {cleanReply,replyStream} from '../server/reply-clean.mjs';
import {openStore} from '../server/store.mjs';
test('timestamp imitation is removed before streaming even with single-character chunks',()=>{
 const raw='[消息时间 墨尔本 Australia/Melbourne：2026年09月14日 GMT+10 03:55:22]\n你好\n[消息时间 2026-09-13T17:19:55.123Z]\n现在凌晨三点。';let output='';const stream=replyStream(s=>output+=s);
 for(const c of raw){stream.push(c);assert.ok(!output.includes('消息时间'));}stream.flush();assert.equal(output,'你好\n现在凌晨三点。');assert.equal(cleanReply(raw),output);
});
test('ordinary text, quoted references and natural breaks are retained',()=>{
 const raw='今天 03:55。\n<|message_break|>\n你说的 [消息时间] 是什么？\n[普通括号]';let output='';const stream=replyStream(s=>output+=s);stream.push(raw);stream.flush();assert.equal(output,raw);assert.equal(cleanReply(raw),raw);
});
test('saved assistant text is clean and assistant history contains no timestamp wrapper',()=>{
 const store=openStore(':memory:');try{store.begin('one','hello');store.complete('one','[消息时间 2026-09-13T17:19:55Z]\n你好','fixture',null);assert.equal(store.get('one').assistant_text,'你好');const current=store.begin('two','继续');assert.equal(store.context(current,true).find(m=>m.role==='assistant').content,'你好');assert.equal(store.conversationPersona('main').naturalChat,false);}finally{store.close();}
});
