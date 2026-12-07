import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {executeExtra,extraTools} from '../server/toolkit.mjs';
import {insideQuote,nameSpans} from '../server/memory-person.mjs';

// Synthetic story only (names and events are invented). Memory stage three,
// round two: person dossiers (docs/memory-stage3-design.md §4, ASTRA D35).
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'person-test-')),store=openStore(join(dir,'s.sqlite'));
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const m=store.memory;
 const person=name=>m.put('main',{kind:'detail',key:'character.identity.'+name,title:name,body:name+'是故事里的人物。'});
 const say=text=>{const x=store.begin(undefined,text);store.complete(x.id,'好。','fixture',null);m.recall('main','');return store.get(x.id);};
 const put=(title,body,kind='event',quoteFrom=null)=>{const turn=quoteFrom?say(quoteFrom):null;
  return m.put('main',{kind,key:'k.'+title,title,body,evidence:turn?[{source:m.original('main',quoteFrom).find(s=>s.body.includes(quoteFrom)).id,quote:quoteFrom}]:[]});};
 const id=name=>m.dossiers.people('main').find(p=>p.name===name)?.id;
 return {store,m,person,say,put,id};
}

test('names: Latin names must stand alone, Chinese names match anywhere; quotes are recognised',()=>{
 assert.deepEqual(nameSpans('Lily and Lilyanne','lily'),[[0,4]]);
 assert.deepEqual(nameSpans('白棠和白棠','白棠'),[[0,2],[3,5]]);
 assert.equal(insideQuote('阿岚说：“白棠来过。”',6),true);assert.equal(insideQuote('白棠来过。',0),false);
});

test('a dossier lists mentions in story order, keeps quoted mentions apart, gives a shorter name inside a longer one to the longer, and never claims a first time',t=>{
 const {m,person,put,id}=fixture(t);
 person('Lily');person('Lily Chen');person('白棠');
 const late=put('海边','Lily Chen 和白棠去了海边。','event','Lily Chen 和白棠去了海边。');
 const early=put('客厅','白棠在客厅等雨停。','event','白棠在客厅等雨停。');
 // The earlier turn is said later, so order by story position, not by creation.
 const quoted=put('传话','阿岚说：“白棠昨天来过。”');
 const plan=put('周末计划','周末带白棠去看展。','plan');
 const lily=m.dossiers.dossier('main',id('Lily'));
 assert.equal(lily.experiences.length,0,'"Lily" inside "Lily Chen" belongs to Lily Chen');
 const chen=m.dossiers.dossier('main',id('Lily Chen'));assert.deepEqual(chen.experiences.map(x=>x.id),[late.id]);
 const bai=m.dossiers.dossier('main',id('白棠'));
 assert.deepEqual(bai.experiences.filter(x=>x.position!=null).map(x=>x.id),[late.id,early.id],'story order of the quoted text');
 assert.equal(bai.experiences.find(x=>x.id===quoted.id).via,'quoted','a name inside a quotation is only quoted');
 assert.deepEqual(bai.commitments.map(x=>x.id),[plan.id],'plans and agreements are listed apart, as mentions');
 assert.equal(bai.earliest.id,late.id,'the earliest record that exists, not "the first time"');
 assert.equal(bai.identity.length,1);
});

test('participant links show their role; a name owned by two people is ambiguous and given to no one',t=>{
 const {m,person,put,say,id}=fixture(t);
 person('白棠');person('白露');
 const card=put('信','有人把信塞进了门缝。');m.knowledge.setPerson('main',{cardId:card.id,person:'白棠',role:'lead'},{origin:'anna'});
 assert.equal(m.dossiers.dossier('main',id('白棠')).experiences.find(x=>x.id===card.id)?.via,'participant');
 // User calls both of them 小白 in different turns.
 for(const full of ['白棠','白露']){const turn=say('小白就是'+full);m.aliases.record('main',{terms:[{term:'小白',tier:'explicit'},{term:full,tier:'explicit'}],quote:'小白就是'+full},turn);}
 const mention=put('门口','小白在门口站了很久。');
 for(const name of ['白棠','白露']){const d=m.dossiers.dossier('main',id(name));
  assert.ok(d.ambiguous.some(x=>x.id===mention.id),name+': listed as ambiguous');assert.ok(!d.experiences.some(x=>x.id===mention.id),name+': not given to them');}
 assert.equal(m.dossiers.recall('main','小白').ambiguous,true);
});

test('recall_person: off by default; when used it leaves out secret cards and stays within its budget',t=>{
 const {m,person,put}=fixture(t);
 person('白棠');const open=put('散步','白棠晚饭后去散步。'),hidden=put('旧信','白棠把旧信藏进了书架。');
 m.knowledge.decideSecret('main',{...m.knowledge.proposeSecret('main',{cardId:hidden.id}),decision:'confirm'});
 for(let i=0;i<60;i++)put('日常'+i,'白棠第'+i+'天照常上班，路上买了一杯咖啡。');
 assert.ok(!JSON.stringify(extraTools(false,{purpose:'chat'})).includes('recall_person'),'the live policy keeps it off');
 assert.throws(()=>executeExtra({memory:m},'recall_person',{name:'白棠'},true,{purpose:'chat',conversation:'main'}),/没有开启/);
 const r=m.dossiers.recall('main','白棠',{budget:600});
 assert.ok(r.ids.includes(open.id)||r.total>r.shown);assert.ok(!r.ids.includes(hidden.id),'secret cards are not in the timeline');
 assert.ok(r.text.length<=700&&/另有 \d+ 条未列出/.test(r.text),'budget and an honest "N more"');
});
