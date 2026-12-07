import test from 'node:test';import assert from 'node:assert/strict';import {openStore} from '../server/store.mjs';import {retrievalTerms} from '../server/memory-index.mjs';import {runtimePrompt} from '../server/space.mjs';
test('long bilingual narration retains late unique event and retrieves its full plan ahead of crowded canon',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());
 const trip=s.memory.put('main',{kind:'plan',title:'旧金山行程',key:'trip',body:'主管通知周二出发去 SF Tech Week，持续两周，同行为同事甲和同事乙。'});
 for(let i=0;i<40;i++)s.memory.put('main',{kind:'canon',title:'背景'+i,key:'canon'+i,body:'已确认的背景设定。'.repeat(30)});
 for(let i=0;i<120;i++)s.memory.put('main',{kind:'event',title:'日常'+i,key:'event'+i,body:'她亲了一下鼻尖，我们很快回家，满分，好不好。'});
 const q='她亲了一下鼻尖，超级满分。可惜我们很快得回去了，窗外阳光照进来，她轻轻叹气。'.repeat(8)+'我讨厌Ｔｅｃｈ　Ｗｅｅｋ。';
 assert.ok(retrievalTerms(q).includes('tech week'));assert.ok(retrievalTerms(q).length<=72);
 assert.ok(s.memory.recall('main',q).some(x=>x.id===trip.id));
 const ctx=s.memory.context('main',q);assert.ok(ctx.some(x=>x.id===trip.id));assert.ok(JSON.stringify(ctx).length<=9000);
 const turn=s.begin(undefined,q);const prompt=runtimePrompt(s,{purpose:'chat',conversation:'main',sourceTurnId:turn.id});assert.match(prompt,/主管通知周二出发/);assert.match(prompt,/同事甲和同事乙/);
 const other=s.newConversation('other');assert.ok(!s.memory.context(other.id,q).some(x=>x.id===trip.id));
 s.memory.edit('main',{action:'archive',id:trip.id,revision:trip.revision});assert.ok(!s.memory.context('main',q).some(x=>x.id===trip.id));
});
test('keyword sampling covers narration tail in Chinese as well as the prefix',()=>{
 const terms=retrievalTerms('开场白描写人物衣着神态天空道路风景家居购物一路散步然后说起旧金山出差');assert.ok(terms.includes('出差'));
});
test('long relevant cards retain every character including their final detail within expanded budget',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());
 const cards=Array.from({length:3},(_,i)=>s.memory.put('main',{kind:'event',title:'极光行程 '+i,key:'journey'+i,body:'极光行程。'+('保留详细事实。'.repeat(245)).slice(0,1750)+'末尾独有事实'+i}));
 s.memory.put('main',{kind:'state',title:'当前剧情',key:'story.current_scene',body:'这是当前场景。'.repeat(160)});
 const result=s.memory.context('main','极光行程');for(const card of cards)assert.equal(result.find(r=>r.id===card.id)?.text,card.body);assert.ok(JSON.stringify(result).length<=9000);
});
