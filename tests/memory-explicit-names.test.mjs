import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {runtimePrompt} from '../server/space.mjs';

// Synthetic people and incidents only. No provider, network, or real story data.
function fixture(t){
 const s=openStore(':memory:');t.after(()=>s.close());let n=0;
 const put=(title,body,extra={})=>s.memory.put('main',{kind:'event',title,body,key:'fixture.'+n++,...extra});
 const person=name=>put(name,name+'是同事。',{kind:'detail',key:'character.identity.'+name.toLowerCase().replaceAll(' ','-')});
 const pin=card=>s.memory.lifecycle.edit('main',{id:card.id,lifecycleRevision:s.memory.lifecycle.enrich(card).lifecycle.revision,action:'lifecycle-activity',activity:'pinned'});
 const filler=Array.from({length:360},(_,i)=>'detail'+i).join(' ');
 const bury=()=>{for(let i=0;i<90;i++)put('楼梯照片与文件记录 '+i,'楼梯 照片 文件 窗口 茶水 '+Array.from({length:9},(_,j)=>'detail'+((i*7+j)%360)).join(' '));};
 const context=q=>s.memory.context('main',q,{policy:'live',record:false});
 return {s,put,person,pin,filler,bury,context};
}

for(const position of ['start','middle','end'])test('long narration keeps named identity and old promise at '+position,t=>{
 const f=fixture(t),identity=f.person('Mira'),promise=f.put('关于Mira的约定','主人公早已知道Mira是谁，并承诺不擅自干预她与同事的争执。');f.bury();
 const chunks=f.filler.split(' '),at=position==='start'?0:position==='middle'?177:chunks.length;chunks.splice(at,0,'Mira');
 const out=f.context(chunks.join(' ')+' 楼梯 照片 文件 窗口 茶水');
 for(const card of [identity,promise])assert.equal(out.find(x=>x.id===card.id)?.text,card.body);
 assert.ok(JSON.stringify(out).length<=9000);
});

test('multiple named people retain identities, prior incidents and pinned disclosure in the actual prompt',t=>{
 const f=fixture(t),a=f.person('Mira'),b=f.person('Selene');
 const promise=f.put('关于Mira的承诺','双方早已约好不会替对方出头。Mira不是第一次被提起。');
 const witnessed=f.put('在餐厅遇见Selene','主人公亲眼在餐厅看见Selene与某同事亲密相处。');
 const shared=f.put('告知同伴关于Selene的见闻','后来主人公已经把亲眼所见告诉同伴。今天的新情况仍然未知。');f.pin(shared);
 f.bury();const unrelated=new Set();for(let i=0;i<30;i++){const card=f.put('无关置顶 '+i,'完全不同的背景资料。'.repeat(50));unrelated.add(card.id);f.pin(card);}
 const q='Mira修改了文件。'+f.filler+' 楼梯 照片 文件 窗口 茶水。最后说起Selene。';
 const turn=f.s.begin(undefined,q),prompt=runtimePrompt(f.s,{purpose:'chat',conversation:'main',sourceTurnId:turn.id});
 for(const x of [a,b,promise,witnessed,shared])assert.ok(prompt.includes(x.body),x.title);
 let trace;const out=f.s.memory.context('main',q,{policy:'live',record:false,onTrace:x=>trace=x});
 assert.ok(JSON.stringify(out).length<=9000);
 assert.ok(!trace.candidates.some(x=>unrelated.has(x.id)));
});

test('full mixed-language name matches history without matching a longer Latin surname',t=>{
 const f=fixture(t),a=f.person('Mira Vale'),b=f.person('Mirabelle');
 const history=f.put('曾经的排班争执','Mira Vale与同伴谈过排班问题，双方已有明确约定。');f.bury();
 const out=f.context(f.filler+' 今天Mira Vale又来了。');
 assert.ok(out.some(x=>x.id===a.id));assert.ok(out.some(x=>x.id===history.id));assert.ok(!out.some(x=>x.id===b.id));
});

test('name emphasis does not resurrect archived or foreign memories, and keeps negative facts intact',t=>{
 const f=fixture(t);f.person('Selene');const fact=f.put('关于Selene的边界','知道过去的见闻，但不知道Selene今天为什么哭，不能推断。');
 const removed=f.put('Selene旧设定','这条已经撤回。');f.s.memory.edit('main',{id:removed.id,revision:removed.revision,action:'archive'});
 const foreign=f.s.newConversation('foreign'),other=f.s.memory.put(foreign.id,{kind:'detail',key:'character.identity.selene',title:'Selene',body:'另一故事的同名人物'});f.bury();
 const out=f.context(f.filler+' Selene');assert.equal(out.find(x=>x.id===fact.id)?.text,fact.body);
 assert.ok(!out.some(x=>[removed.id,other.id].includes(x.id)));
});

test('a ubiquitous lead does not crowd out an explicit event in long narration',t=>{
 const f=fixture(t);f.person('Avery');const target=f.put('蓝桥约定','Avery与同伴约在蓝桥见面。');
 for(let i=0;i<90;i++)f.put('Avery旧事 '+i,'Avery在楼梯看照片。'+f.filler.split(' ').slice(i,i+10).join(' '));
 const out=f.context(f.filler+' Avery说起蓝桥约定。');assert.ok(out.some(x=>x.id===target.id));
});
