import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {mentionedEntities} from '../server/memory-index.mjs';
import {persistTrace,listTraces} from '../server/memory-diagnostics.mjs';
import {runCases} from '../scripts/memory-runner.mjs';

// Synthetic story only. Spec 6.2: people present or mentioned join the query.
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'entities-test-')),path=join(dir,'s.sqlite'),store=openStore(path),db=new DatabaseSync(path);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const put=(kind,key,title,body)=>store.memory.put('main',{kind,key,title,body});
 const person=name=>put('detail','character.identity.'+name.toLowerCase(),name,name+' 是故事里的人物。');
 // Twelve scene cards share the reply's café words; only one is about Lina.
 for(let i=0;i<12;i++)put('event','scene.cafe'+i,`咖啡馆雨夜 ${i}`,`窗外下着雨，咖啡馆里放着老歌，柜台上摆着第 ${i} 杯热可可。`);
 const lina=person('Lina'),about=put('event','lina.shop','Lina 在花店打工','Lina 每天早上六点开花店的门，最喜欢白色洋桔梗。');
 const turn=(said,reply)=>{const x=store.begin(undefined,said);if(reply!==undefined)store.complete(x.id,reply,'fixture',null);return x.id;};
 return {store,db,put,person,turn,ids:{lina:lina.id,about:about.id}};
}
const rank=(store,q,options)=>{let trace;store.memory.context('main',q,{record:false,...options,onTrace:x=>trace=x});return {trace,order:trace.candidates.map(x=>x.id)};};

test('a pronoun two turns after a name finds that person (stage1); baseline cannot',t=>{
 const {store,turn,ids}=fixture(t);
 turn('Lina 今天来店里了吗？','来了，在后厨帮忙。');
 turn('她看起来累不累？','窗外下着雨，咖啡馆里放着老歌，她靠着柜台喝热可可。');
 const now=turn('她最近怎么样？');
 const base=rank(store,'她最近怎么样？',{sceneTurnId:now}),next=rank(store,'她最近怎么样？',{sceneTurnId:now,policy:'stage1'});
 // Her identity card and the card about her lead; the café words come after.
 assert.deepEqual(new Set(next.order.slice(0,2)),new Set([ids.lina,ids.about]),'the person just mentioned comes first');
 assert.ok(!base.order.slice(0,5).some(id=>id===ids.lina||id===ids.about),'baseline is led by the reply\'s café words');
 assert.deepEqual(next.trace.entities.length,1);assert.equal(base.trace.entities,undefined);
});

test('the runner\'s query-tail path uses the same hints, and the entity count is reported without text',async t=>{
 const {store,db,ids}=fixture(t);
 const cases={format:'roche-memory-runner-input-v1',cases:[{caseId:'E1',conversation:'main',query:'她最近怎么样？',context:{previousAssistantTail:'Lina 靠着柜台，窗外下着雨，咖啡馆里放着老歌。',sceneTurnId:null},asOf:null,purpose:'chat',budget:null}]};
 const [r]=(await runCases(store,db,cases,{policy:'stage1',mode:'lexical'})).results;
 assert.equal(r.path,'query-tail');assert.equal(r.entityHints,1);assert.deepEqual(new Set(r.raw.slice(0,2).map(x=>x.id)),new Set([ids.lina,ids.about]));
 assert.ok(!JSON.stringify(r).toLowerCase().includes('lina'),'no names in runner output');
});

test('an always-present lead and a revoked identity give no hint; a name the user typed is not repeated',t=>{
 const {store,put,person,turn}=fixture(t);
 const lead=person('Mira');for(let i=0;i<40;i++)put('event','mira.'+i,`Mira 的日常 ${i}`,`Mira 第 ${i} 次路过街角。`);
 const gone=person('Theo');store.memory.edit('main',{id:gone.id,revision:gone.revision,action:'archive'});
 turn('Mira 和 Theo 都在吗？','Mira 在，Theo 也在，Lina 刚走。');
 const now=turn('还有谁？');
 const hints=store.memory.retrievalQuery('main','还有谁？',{sceneTurnId:now,entities:true}).query.entities.map(x=>x.names[0]);
 assert.deepEqual(hints.sort(),['lina','mira'],'registry: active identities only (Theo revoked)');
 const {trace}=rank(store,'还有谁？',{sceneTurnId:now,policy:'stage1'});
 const scored=trace.candidates.filter(x=>x.entity>0).map(x=>x.id);
 assert.ok(scored.length>0&&scored.length<=3,'Mira is in over 30% of cards, so only Lina\'s cards gain from the hint');
 assert.equal(trace.entityCandidates,2);assert.equal(trace.entities.length,1,'the trace records the people actually used');
 const typed=store.memory.retrievalQuery('main','Lina 呢？',{sceneTurnId:now,entities:true}).query.entities.map(x=>x.names[0]);
 assert.ok(!typed.includes('lina'),'already in the user\'s words');
});

test('baseline queries carry no entity field and rank exactly as before',t=>{
 const {store,turn}=fixture(t);
 turn('Lina 今天来店里了吗？','来了。');const now=turn('她最近怎么样？');
 const q=store.memory.retrievalQuery('main','她最近怎么样？',{sceneTurnId:now}).query;
 assert.equal('entities' in q,false);
});

test('entity hints are matched only against registered names and the stored trace holds IDs only',t=>{
 const {store,db,turn}=fixture(t);
 assert.deepEqual(mentionedEntities(db,'main',['Carolina 来了','Linaa 来了']),[]);
 assert.deepEqual(mentionedEntities(db,'main',['lina推门进来'])[0].names,['lina']);
 turn('Lina 来了吗？','来了。');const now=turn('她呢？');
 let trace;store.memory.context('main','她呢？',{sceneTurnId:now,policy:'stage1',record:false,onTrace:x=>trace=x});
 assert.ok(persistTrace(db,'main',trace));const [saved]=listTraces(db,'main',1);
 assert.equal(saved.entities.length,1);assert.ok(!JSON.stringify(saved).toLowerCase().includes('lina'));
});

test('CX-012 S1: filtered names free their slot, so the next person moves up to the limit of six',t=>{
 const {store,db,put,person,turn}=fixture(t);
 const entityOf=card=>db.prepare('SELECT entity_id FROM story_card_entities WHERE card_id=?').get(card.id).entity_id;
 // Mira and Ivo appear in over 30% of cards; they are named first in the reply.
 const leads=['Mira','Ivo'].map(person).map(entityOf);for(let i=0;i<40;i++)put('event','lead.'+i,`Mira 和 Ivo 的日常 ${i}`,`Mira 和 Ivo 第 ${i} 次路过街角。`);
 for(const n of ['Ada','Ben','Cleo','Dax','Eli','Finn','Gus']){person(n);put('event','own.'+n,`${n} 的小事`,`${n} 修好了自行车。`);}
 turn('大家都在吗？','Gus、Finn、Eli、Dax、Cleo、Ben、Ada、Ivo 和 Mira 都在。');const now=turn('那他们呢？');
 const {trace}=rank(store,'那他们呢？',{sceneTurnId:now,policy:'stage1'});
 assert.equal(trace.entityCandidates,9,'nine registered people are named');
 assert.equal(trace.entities.length,6,'six useful people remain after dropping the two leads');
 assert.ok(leads.every(id=>!trace.entities.includes(id)),'always-present leads never use a slot');
});

test('CX-012 S2: within one text the person mentioned last comes first, not alphabetical order',t=>{
 const {db,person}=fixture(t);person('Mira');
 const order=text=>mentionedEntities(db,'main',[text]).map(x=>x.names[0]);
 assert.deepEqual(order('mira 先走了，后来 lina 来了'),['lina','mira']);
 assert.deepEqual(order('lina 先走了，后来 mira 来了'),['mira','lina']);
 assert.deepEqual(mentionedEntities(db,'main',['mira 在这里','lina 在那里']).map(x=>x.names[0]),['mira','lina'],'an earlier (more recent) text still wins');
});

test('CX-012 S3: one person is one hint across aliases; naming them by any alias removes the hint',t=>{
 const {store,db,turn,ids}=fixture(t);
 const entity=db.prepare('SELECT entity_id FROM story_card_entities WHERE card_id=?').get(ids.lina).entity_id;
 db.prepare('INSERT INTO story_entity_aliases VALUES (?,?,?)').run('main','character.identity.小林',entity);
 const [one]=mentionedEntities(db,'main',['小林和 Lina 是同一个人']);assert.deepEqual(one.names.sort(),['lina','小林']);
 assert.equal(mentionedEntities(db,'main',['Lina 推门进来'],{exclude:'小林呢？'}).length,0,'named by another alias');
 turn('Lina 来了吗？','Lina 来了。');const now=turn('小林呢？');
 const q=store.memory.retrievalQuery('main','小林呢？',{sceneTurnId:now,entities:true}).query;assert.deepEqual(q.entities,[]);
});
