import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createCurator} from '../server/memory-curator.mjs';

function fixture(t){const store=openStore(':memory:');t.after(()=>store.close());store.memory.reconcile('main');store.statistics.enable('main',false);store.updatePreferences({connection:'openai',model:'gpt-6.2-sol',memoryModel:'follow'});return store;}
function turn(store,text){const row=store.begin(undefined,text);store.complete(row.id,'合成确认。','fixture',null);return store.get(row.id);}
function plan(store,row){const src=store.memory.batch('main').find(s=>s.turn_id===row.id&&s.role==='user');return store.memory.put('main',{kind:'plan',title:'合成出行安排',body:src.body,key:'fixture.plan.'+row.id,evidence:[{source:src.id,quote:src.body}]});}
function update(p,source){return {id:p.id,revision:p.revision,status:'completed',summary:'合成出行已经结束。',uncertain:false,evidence:[{source:source.id,quote:source.text}]};}
const reply=value=>({model:'gpt-6.2-sol',text:JSON.stringify(value)});

test('a historical source batch cannot receive a future plan as an update target',async t=>{
 const store=fixture(t),old=turn(store,'早先的一次出行已经结束。'),later=turn(store,'以后还有一次新的出行安排。'),future=plan(store,later);
 const batch=store.memory.batch.bind(store.memory);store.memory.batch=(...args)=>batch(...args).filter(s=>s.turn_id===old.id);
 let offered;
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{offered=JSON.parse(args.messages[0].content);return reply({cards:[]});}});
 assert.equal((await curator.run('main',true)).saved,0);
 assert.equal(offered.activePlans.some(p=>p.id===future.id),false);assert.equal(offered.sources.length,2);
 assert.equal(store.memory.list('main').find(p=>p.id===future.id).lifecycle.plan_status,'pending');
 assert.equal(batch('main').filter(s=>s.turn_id===later.id).length,2);
});

test('a plan anchored before the batch remains updatable with explicit eligible source aliases',async t=>{
 const store=fixture(t),first=turn(store,'约好稍后去看展。'),saved=plan(store,first);store.memory.checkpoint('main',store.memory.batch('main').map(s=>s.id));
 turn(store,'看展已经结束，回来了。');
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{
  const data=JSON.parse(args.messages[0].content),p=data.activePlans.find(p=>p.id===saved.id);
  assert.ok(p);assert.deepEqual(p.updateSources,data.sources.map(s=>s.id));assert.match(args.system,/updateSources/);
  return reply({cards:[],plan_updates:[update(p,data.sources[0])]});
 }});
 assert.equal((await curator.run('main',true)).saved,0);assert.equal(store.memory.queueStatus('main').pending,0);
 assert.equal(store.memory.list('main').find(p=>p.id===saved.id).lifecycle.plan_status,'completed');
});

test('a mixed historical batch offers only aliases at or after each plan anchor',async t=>{
 const store=fixture(t);turn(store,'旧的出行已经结束。');const middle=turn(store,'约好新的出行。'),saved=plan(store,middle);turn(store,'新的出行已经结束。');
 let captured;
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{
  captured=JSON.parse(args.messages[0].content);const p=captured.activePlans.find(p=>p.id===saved.id);
  assert.deepEqual(p.updateSources,['s3','s4','s5','s6']);
  return reply({cards:[],plan_updates:[update(p,captured.sources[4])]});
 }});
 assert.equal((await curator.run('main',true)).saved,0);assert.equal(captured.sources.length,6);
 assert.equal(store.memory.list('main').find(p=>p.id===saved.id).lifecycle.plan_status,'completed');
});

test('an update citing an old alias still rejects the whole result without consuming cards or sources',async t=>{
 const store=fixture(t);turn(store,'旧的出行已经结束。');const middle=turn(store,'约好新的出行。'),saved=plan(store,middle);turn(store,'新的出行正在进行。');
 const before=store.memory.queueStatus('main').pending;let validationError='';
 const transition=store.memory.lifecycle.transition;store.memory.lifecycle.transition=(...args)=>{try{return transition(...args);}catch(error){validationError=error.message;throw error;}};
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{
  const data=JSON.parse(args.messages[0].content),p=data.activePlans.find(p=>p.id===saved.id);
  assert.ok(!p.updateSources.includes('s1'));
  return reply({cards:[{kind:'event',title:'合成旧事',body:'旧的出行已经结束。',key:'fixture.old',character_identity:false,uncertain:false,retrospective:false,salience:'lasting',evidence:[{source:'s1',quote:data.sources[0].text}]}],plan_updates:[update(p,data.sources[0])]});
 }});
 assert.ok((await curator.run('main',true)).error);assert.equal(store.memory.queueStatus('main').pending,before);
 assert.match(validationError,/早于原计划/);
 assert.equal(store.memory.list('main').length,1);assert.equal(store.memory.list('main')[0].lifecycle.plan_status,'pending');
});

test('an unanchored plan can use valid turn sources but never an import-only batch',async t=>{
 const store=fixture(t),saved=store.memory.put('main',{kind:'plan',title:'未定位的合成安排',body:'此前确定的合成出行。'});
 const doc=store.memory.preview('main','合成导入','外部材料声称出行结束。');store.memory.commit('main',doc.id);
 let mode='import';const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{
  const data=JSON.parse(args.messages[0].content);
  if(mode==='import'){assert.ok(data.sources.every(s=>s.role==='import'));assert.deepEqual(data.activePlans,[]);return reply({cards:[]});}
  const p=data.activePlans.find(p=>p.id===saved.id);assert.equal(p.storyOrder,null);assert.deepEqual(p.updateSources,data.sources.map(s=>s.id));return reply({cards:[],plan_updates:[update(p,data.sources[0])]});
 }});
 assert.equal((await curator.run('main',true)).saved,0);assert.equal(store.memory.list('main')[0].lifecycle.plan_status,'pending');
 mode='turn';turn(store,'合成出行已经结束。');assert.equal((await curator.run('main',true)).saved,0);assert.equal(store.memory.list('main')[0].lifecycle.plan_status,'completed');
});

function updatedPlan(store){
 const first=turn(store,'约好去看展。'),saved=plan(store,first),old=turn(store,'看展临时取消了。'),latest=turn(store,'恢复看展安排，现在已经出发。');
 const sources=store.memory.batch('main'),oldSource=sources.find(s=>s.turn_id===old.id&&s.role==='user'),latestSource=sources.find(s=>s.turn_id===latest.id&&s.role==='user');
 store.memory.lifecycle.transition('main',{id:saved.id,status:'in_progress',summary:latestSource.body,evidence:[{source:latestSource.id,quote:latestSource.body}]},{automatic:true,allowed:[latestSource.id]});
 return {saved,old,latest,oldSource,latestSource};
}

test('automatic transition cannot use old evidence to overwrite a newer established plan status',t=>{
 const store=fixture(t),{saved,oldSource,latestSource}=updatedPlan(store);
 const before=store.memory.list('main').find(p=>p.id===saved.id);
 assert.throws(()=>store.memory.lifecycle.transition('main',{id:saved.id,revision:before.lifecycle.revision,status:'cancelled',summary:oldSource.body,evidence:[{source:oldSource.id,quote:oldSource.body}]},{automatic:true,allowed:[oldSource.id]}),/计划更新证据/);
 const after=store.memory.list('main').find(p=>p.id===saved.id);assert.deepEqual(after,before);
 const offered=store.memory.lifecycle.contextPlans('main').find(p=>p.id===saved.id);
 assert.equal(offered.updateBoundary,latestSource.position);assert.ok(offered.storyOrder<offered.updateBoundary);
 const next=turn(store,'看展已经结束。'),nextSource=store.memory.batch('main').find(s=>s.turn_id===next.id&&s.role==='user');
 store.memory.lifecycle.transition('main',{id:saved.id,revision:before.lifecycle.revision,status:'completed',summary:nextSource.body,evidence:[{source:nextSource.id,quote:nextSource.body}]},{automatic:true,allowed:[nextSource.id]});
 assert.equal(store.memory.list('main').find(p=>p.id===saved.id).lifecycle.plan_status,'completed');
});

test('curator excludes a historical-only status rollback and shares the latest-state boundary for mixed batches',async t=>{
 const store=fixture(t),{saved,old,latestSource}=updatedPlan(store),batch=store.memory.batch.bind(store.memory);
 store.memory.batch=(...args)=>batch(...args).filter(s=>s.turn_id===old.id);let mode='historical';
 const curator=createCurator({store,isChatBusy:()=>false,provider:async args=>{
  const data=JSON.parse(args.messages[0].content);
  if(mode==='historical'){assert.equal(data.activePlans.some(p=>p.id===saved.id),false);return reply({cards:[]});}
  const p=data.activePlans.find(p=>p.id===saved.id);assert.equal(p.updateBoundary,latestSource.position);assert.deepEqual(p.updateSources,['s3','s4','s5','s6']);
  const last=data.sources.find(s=>s.text==='看展已经结束。');return reply({cards:[],plan_updates:[update(p,last)]});
 }});
 assert.equal((await curator.run('main',true)).saved,0);assert.equal(store.memory.list('main').find(p=>p.id===saved.id).lifecycle.plan_status,'in_progress');
 store.memory.batch=batch;mode='mixed';turn(store,'看展已经结束。');assert.equal((await curator.run('main',true)).saved,0);
 assert.equal(store.memory.list('main').find(p=>p.id===saved.id).lifecycle.plan_status,'completed');
});
