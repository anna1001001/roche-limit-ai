import test from 'node:test';
import assert from 'node:assert/strict';
import {isIdentityCard,isTaggedIdentity,memorySearchText} from '../public/memory-identity.js';

test('legacy identity titles are visible without mutating card kind, key, body or revision',()=>{
 for(const kind of ['canon','detail']){
  const card=Object.freeze({id:'original',kind,title:'ExamplePerson的身份',fact_key:'ExamplePerson的身份',body:'保留手写原文。',revision:7});
  assert.equal(isIdentityCard(card),true);assert.equal(isTaggedIdentity(card),false);assert.equal(card.revision,7);assert.equal(card.kind,kind);
 }
 assert.equal(isIdentityCard({kind:'detail',title:'另一个人',fact_key:'character.identity.other'}),true);
});
test('ordinary facts and events about identity do not become identity cards',()=>{
 for(const title of ['讨论身份披露的办法','某人已经拒绝提前返回','某人是朋友','身份卡'])assert.equal(isIdentityCard({kind:'canon',title}),false,title);
 assert.equal(isIdentityCard({kind:'event',title:'某人的身份'}),false);
});
test('search treats pasted spaces, case and full-width Latin names consistently',()=>{
 assert.equal(memorySearchText('  ＥＸＡＭＰＬＥＰＥＲＳＯＮ  '),'exampleperson');
 assert.ok(memorySearchText('ExamplePerson的身份').includes(memorySearchText(' exampleperson ')));
});
