import test from 'node:test';import assert from 'node:assert/strict';
import {reviewSemanticCandidates,reviewClauses,canExpandQuery} from '../server/semantic-review.mjs';
const pool=[{id:'wrong',score:.65,chunk:0},{id:'target',score:.49,chunk:0},{id:'other',score:.46,chunk:0}];
const first=[pool[0]],meta=(values,queryComplete=true,documentsComplete=[true,true,true])=>Object.assign(values,{queryComplete,documentsComplete});
test('confident first-pass mistake is corrected by an independent full-query winner',async()=>{
 const out=await reviewSemanticCandidates({query:'独立询问',pool,candidates:first,score:async()=>meta([-10,-2,-11])});
 assert.equal(out.state,'corrected');assert.deepEqual(out.candidates.map(x=>x.id),['target']);assert.deepEqual(out.rejected,['wrong']);
});
test('natural clauses can corroborate a weaker full-query candidate without synthetic wording',async()=>{
 const seen=[];const query='先描述一种背景，然后描述另一个需求';
 const out=await reviewSemanticCandidates({query,pool,candidates:first,score:async q=>{seen.push(q);return meta(q===query?[-4.5,-5.8,-9]:q==='然后描述另一个需求'?[-8,-2,-9]:[-6,-7,-8]);}});
 assert.equal(out.candidates[0].id,'target');assert.equal(out.candidates[0].method,'clause-review');assert.ok(seen.every(q=>query.includes(q)));
});
test('negation and conditional clauses are not detached from their qualification',()=>{
 for(const q of ['不是想买那个东西，而是问另一件事','如果计划实现了，才考虑后续安排','不需要出门，只想看看窗外','If they agree, then we will go'])assert.deepEqual(reviewClauses(q),[]);
 for(const q of ['有什么办法？','那个东西是哪年买的','没有必要再出门了','谁送来的','How did it happen?'])assert.equal(canExpandQuery(q),false);
});
test('hypothetical hint must agree with the original pair scorer and never reaches output',async()=>{
 const query='这段日常陈述透露一种需求';let expanded=0;
 const out=await reviewSemanticCandidates({query,pool,candidates:first,expand:async()=>{expanded++;return 'PRIVATE_HYPOTHESIS';},score:async q=>meta(q===query?[-10,-7,-9]:[-9,-4,-8])});
 assert.equal(expanded,1);assert.equal(out.candidates[0].id,'target');assert.equal(out.candidates[0].method,'hint-confirmed');assert.ok(!JSON.stringify(out).includes('PRIVATE'));
});
test('a generated hint cannot nominate a different card from the original winner',async()=>{
 const query='一个日常情况';const out=await reviewSemanticCandidates({query,pool,candidates:first,expand:async()=> '假设',score:async q=>meta(q===query?[-10,-7,-9]:[-10,-9,-1])});
 assert.deepEqual(out.candidates,first);assert.equal(out.state,'abstained');
});
test('truncated queries cannot veto, and partial documents cannot be excluded',async()=>{
 const partial=await reviewSemanticCandidates({query:'问题',pool,candidates:first,score:async()=>meta([-10,-2,-11],false)});assert.deepEqual(partial.candidates,first);assert.equal(partial.state,'partial');
 const longCard=await reviewSemanticCandidates({query:'问题',pool,candidates:first,score:async()=>meta([-10,-2,-11],true,[false,true,true])});assert.ok(longCard.candidates.some(x=>x.id==='wrong'));
});
test('multiple plausible answers and poor absolute scores do not force a replacement',async()=>{
 for(const values of [[-2,-3,-4],[-9,-8.5,-10]]){const out=await reviewSemanticCandidates({query:'问题',pool,candidates:first,score:async()=>meta(values)});assert.deepEqual(out.candidates,first);}
});
test('a hint is not requested for an already represented or ungrounded original winner',async()=>{
 for(const candidates of [[pool[1]],first]){const scores=candidates[0].id==='target'?[-10,-7,-9]:[-10,-9,-10];const out=await reviewSemanticCandidates({query:'普通陈述',pool,candidates,score:async()=>meta(scores),expand(){assert.fail('not grounded');}});assert.deepEqual(out.candidates,candidates);}
});
test('candidates outside the CPU-bounded comparison cannot be excluded or used as negative proof',async()=>{
 const unexamined={id:'unexamined',score:.6},out=await reviewSemanticCandidates({query:'查询',pool,candidates:[...first,unexamined],score:async()=>meta([-10,-2,-11])});
 assert.ok(out.candidates.some(c=>c.id==='unexamined'));assert.ok(!out.rejected.includes('unexamined'));
 const uncertain=await reviewSemanticCandidates({query:'普通陈述',pool,candidates:[unexamined],score:async()=>meta([-10,-7,-9]),expand(){assert.fail('unexamined candidate cannot be assumed bad');}});assert.deepEqual(uncertain.candidates,[unexamined]);
});
test('when no call fits the deadline, clause review stops and abstains instead of failing',async()=>{
 const pool=[{id:'a',score:.6,chunk:0},{id:'b',score:.55,chunk:0}];let calls=0;
 const out=await reviewSemanticCandidates({query:'第一段情境描述，第二段情境描述',pool,candidates:[pool[0]],score:async()=>{calls++;return [-6,-7];},affordable:()=>false});
 assert.equal(calls,1);assert.equal(out.state,'abstained');assert.equal(out.skipped,'time_budget');assert.deepEqual(out.candidates,[pool[0]]);
});

test('CX-010: a review cut short after one clause cannot switch to the partial-evidence winner',async()=>{
 // Pair [-3,-4] is undecided; clause one [-1,-5] alone would pick the first card,
 // but the full review ([-10,4] on clause two) keeps the second. Stopping early must keep it too.
 const pool=[{id:'first',score:.6,chunk:0},{id:'second',score:.58,chunk:0}],views=[[-3,-4],[-1,-5],[-10,4]];let call=0,budget=0;
 const out=await reviewSemanticCandidates({query:'第一段情境描述，第二段情境描述',pool,candidates:[pool[1]],score:async()=>views[call++],affordable:()=>budget++<1});
 assert.equal(call,2);assert.equal(out.state,'abstained');assert.equal(out.skipped,'time_budget');assert.deepEqual(out.candidates.map(x=>x.id),['second']);
 call=0;const full=await reviewSemanticCandidates({query:'第一段情境描述，第二段情境描述',pool,candidates:[pool[1]],score:async()=>views[call++]});
 assert.equal(call,3);assert.ok(full.candidates.some(x=>x.id==='second'));
});
