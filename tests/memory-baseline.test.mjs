import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../server/store.mjs';
import {runSyntheticBaseline,runBudgetStressBaseline,readProductionBaseline,runPrivateStoryBaseline,summarizeCases} from '../scripts/memory-baseline.mjs';

test('baseline keeps misses visible and distinguishes candidate misses from budget misses',()=>{
 const row={expected:true,candidate:false,injected:false,characters:3,milliseconds:1};
 const summary=summarizeCases([row,{...row,candidate:true},{...row,expected:false,candidate:true,injected:true}]);
 assert.equal(summary.candidateMisses,1);assert.equal(summary.budgetMisses,1);
 assert.equal(summary.candidateRecall,.5);assert.equal(summary.injectedRecall,0);
 assert.equal(summary.forbiddenCandidates,1);assert.equal(summary.forbiddenInjections,1);
 assert.equal(summarizeCases([]).candidateRecall,null);
});
test('synthetic baseline reports only case metadata and respects archived and foreign scope',()=>{
 const cases=[
  {id:'positive',category:'exact',split:'holdout',expected:true,title:'紫桥钥匙',body:'紫桥钥匙交给了门房。',query:'紫桥钥匙'},
  {id:'old',category:'archived',split:'development',expected:false,status:'archived',title:'私密旧安排',body:'私密旧安排不可注入。',query:'私密旧安排'},
  {id:'foreign',category:'other-story',split:'holdout',expected:false,other:true,title:'私密异地事件',body:'私密异地事件不可注入。',query:'私密异地事件'}];
 const result=runSyntheticBaseline(cases),serialized=JSON.stringify(result);
 assert.equal(result.summary.injectedRecall,1);assert.equal(result.summary.forbiddenInjections,0);
 assert.equal(result.summary.forbiddenCandidates,0);assert.equal(result.summary.cases,3);
 assert.ok(!serialized.includes('门房'));assert.ok(!serialized.includes('私密旧安排'));assert.ok(!serialized.includes('私密异地事件'));
});
test('production inventory is read-only, anonymized and does not reconcile pending sources',t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-memory-baseline-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=join(dir,'fixture.sqlite'),store=openStore(path);
 const turn=store.begin(undefined,'不可泄漏的原始剧情');store.complete(turn.id,'不可泄漏的回答','test',null);
 const card=store.memory.put('main',{kind:'detail',key:'private.key',title:'不可泄漏的标题',body:'不可泄漏的记忆内容'});
 store.close();
 const writer=new DatabaseSync(path);writer.prepare("UPDATE story_sources SET processed=0").run();writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
 const before=readFileSync(path),snapshot=writer.prepare('SELECT count(*) n FROM story_sources WHERE processed=0').get().n;
 const result=readProductionBaseline(path),after=readFileSync(path);
 assert.deepEqual(before,after);assert.equal(writer.prepare('SELECT count(*) n FROM story_sources WHERE processed=0').get().n,snapshot);
 writer.close();
 assert.deepEqual(result.guard,{readOnly:true,queryOnly:true,mode:'single-read-transaction',openStoreUsed:false,modelWorkersStarted:false,paidCalls:0});
 const serialized=JSON.stringify(result);assert.ok(!serialized.includes('不可泄漏'));assert.ok(!serialized.includes(card.id));
 assert.equal(result.stories[0].story,'story-001');assert.ok(result.stories[0].turns.textCharacters>0);
 assert.equal(result.stories[0].cards.activeWithoutEvidence,1);
});
test('read-only baseline never creates a missing database',t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-memory-baseline-missing-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 assert.throws(()=>readProductionBaseline(join(dir,'missing.sqlite')));
});
test('budget stress exposes intentional capacity drops while retaining explicit short and multiple-topic facts',()=>{
 const result=runBudgetStressBaseline();
 for(const [name,scenario] of Object.entries(result.scenarios)){
  assert.equal(scenario.candidateRecall,1,name);assert.ok(scenario.maxCharacters<=9000,name);
  if(scenario.expectedCapacityMiss)assert.ok(scenario.budgetMisses>0,name);
  else assert.equal(scenario.injectedRecall,1,name);
 }
 assert.ok(result.results.some(r=>r.targetDecisions.some(d=>['stage_budget','total_budget'].includes(d.reason))));
});
test('reviewed story replay writes only to a disposable clone, keeps annotations private and excludes stale references',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-private-baseline-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=join(dir,'fixture.sqlite'),store=openStore(path);
 const card=store.memory.put('main',{kind:'detail',key:'key',title:'秘密灯塔',body:'秘密灯塔寄存过一把钥匙。'});
 store.close();const before=readFileSync(path);
 const fixture={format:'roche-private-memory-cases-v1',cases:[
  {id:'H01',conversation:'main',query:'秘密灯塔的钥匙',expectedCards:[{id:card.id,revision:card.revision}]},
  {id:'H02',conversation:'main',query:'秘密灯塔的钥匙',expectedCards:[{id:card.id,revision:999}]}]};
 const result=await runPrivateStoryBaseline(path,fixture);
 assert.deepEqual(readFileSync(path),before);assert.equal(result.annotationCurrent,1);assert.equal(result.staleAnnotations,1);
 assert.equal(result.summary.cases,1);assert.equal(result.summary.injectedRecall,1);
 assert.ok(!JSON.stringify(result).includes('秘密灯塔'));assert.ok(!JSON.stringify(result).includes(card.id));
 assert.equal(result.guard.paidCalls,0);assert.equal(result.guard.openStoreOnlyOnTemporaryClone,true);
});
