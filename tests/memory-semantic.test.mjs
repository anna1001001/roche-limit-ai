import test from 'node:test';import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {converse} from '../server/space.mjs';
import {semanticQueryParts} from '../server/memory-semantic.mjs';
const vector=n=>Array.from({length:384},(_,i)=>i===n?1:0);
function fixture(t,embedChunks=async()=>[vector(0)],extra={}){const s=openStore(':memory:',{semantic:{model:'synthetic-semantic',embedChunks,...extra}});t.after(()=>s.close());const put=(body,extra={})=>s.memory.put('main',{kind:'detail',title:'独立资料',body,...extra});return {s,put};}
test('semantic-only fact reaches runtime prompt before one mocked generation',async t=>{
 const {s,put}=fixture(t),card=put('雨伞放在门边。');await s.memorySemantic.indexBatch('main');const query='如何避免全身淋湿';assert.ok(!s.memory.context('main',query).some(x=>x.id===card.id));
 const turn=s.begin(undefined,query);let calls=0;
 await converse({store:s,provider:async args=>{calls++;assert.ok(JSON.stringify(args.messages).includes('雨伞放在门边'));return {text:'测试回复',model:'fixture',reason:'end_turn'};},apiKey:'fixture',model:'fixture',settings:{connection:'api',model:'fixture',characterMonologue:false},conversation:'main',sourceTurnId:turn.id,messages:s.context(turn)});
 assert.equal(calls,1);const trace=s.memory.diagnostics('main').traces[0];assert.ok(trace.semantic.candidates.some(x=>x.id===card.id));assert.ok(trace.injected.includes(card.id));
});
test('version, scope, cold and deleted facts never cross semantic filters',async t=>{
 const {s,put}=fixture(t),card=put('门口的雨伞');await s.memorySemantic.indexBatch('main');const hits=await s.memorySemantic.search('main','挡雨');
 const other=s.newConversation('other');assert.equal(s.memory.context(other.id,'挡雨',{semantic:hits}).some(x=>x.id===card.id),false);
 assert.equal(s.memory.context('main','其他问题',{semantic:hits}).some(x=>x.id===card.id),false);
 s.memory.edit('main',{id:card.id,revision:card.revision,action:'edit',title:'旧物',body:'已经改成毛巾。'});
 assert.equal(s.memory.context('main','挡雨',{semantic:hits}).some(x=>x.id===card.id),false);assert.equal((await s.memorySemantic.search('main','挡雨')).candidates.length,0);
 await s.memorySemantic.indexBatch('main');const row=s.memory.list('main').find(x=>x.id===card.id);s.memory.lifecycle.edit('main',{id:card.id,action:'lifecycle-activity',activity:'cold',lifecycleRevision:row.lifecycle.revision});
 assert.equal((await s.memorySemantic.search('main','挡雨')).candidates.length,0);assert.equal(s.memorySemantic.status(other.id).last,null);
});
test('editing a card during indexing prevents saving an obsolete vector',async t=>{
 let release;const gate=new Promise(r=>release=r);const {s,put}=fixture(t,async()=>{await gate;return [vector(0)];});const card=put('原来的安排'),job=s.memorySemantic.indexBatch('main');
 s.memory.edit('main',{id:card.id,revision:card.revision,action:'edit',title:'新安排',body:'已改期。'});release();await job;assert.equal(s.memorySemantic.status('main').ready,0);
});
test('an invalidated original source cannot be revived by an already prepared semantic result',async t=>{
 const {s}=fixture(t),turn=s.begin(undefined,'双方约定明天见面');s.complete(turn.id,'已确认','fixture',null);const src=s.memory.stageSelection('main',{turnId:turn.id,role:'user',text:turn.user_text}).source;
 const card=s.memory.put('main',{kind:'event',title:'旧约定',body:src.body,evidence:[{source:src.id,quote:src.body}]});await s.memorySemantic.indexBatch('main');const hits=await s.memorySemantic.search('main','见面');
 s.changeMessage(turn.id,'user','edit','取消该安排',turn.revision);assert.ok(!s.memory.context('main','见面',{semantic:hits}).some(x=>x.id===card.id));
});
test('long-document chunk matches use the matching tail, not only the leading average',async t=>{
 const {s,put}=fixture(t,async(_,{kind})=>kind==='query'?[vector(1)]:[vector(0),vector(1)]),card=put('前半段背景，末尾是目标事实');await s.memorySemantic.indexBatch('main');const hit=await s.memorySemantic.search('main','不重合的询问');assert.equal(hit.candidates[0].id,card.id);assert.equal(hit.candidates[0].score,1);
});
test('failure and timeout degrade to lexical retrieval without changing cards',async t=>{
 const {s,put}=fixture(t,async()=>{throw Error('SENSITIVE_ERROR_TEXT');});put('关键词资料');const baseline=s.memory.context('main','关键词');assert.equal(await s.memorySemantic.search('main','关键词'),null);assert.deepEqual(s.memory.context('main','关键词'),baseline);assert.ok(!JSON.stringify(s.memorySemantic.status('main')).includes('SENSITIVE'));
 const f=fixture(t,()=>new Promise(()=>{}));assert.equal(await f.s.memorySemantic.search('main','query',{timeoutMs:5}),null);
});
test('cancellation aborts generation preparation instead of falling back silently',async t=>{
 const {s}=fixture(t),abort=new AbortController();abort.abort();await assert.rejects(s.memorySemantic.search('main','query',{signal:abort.signal}),/abort/i);
});
test('query views preserve distinct clauses, bound input, and never synthesize a phrase',()=>{
 const q='今天窗外下着细密的雨，她想起了很久以前的一次出行。等到晚上要去朋友家吃饭，路上又突然遇见曾经的老师。';
 const parts=semanticQueryParts(q);assert.equal(parts[0],q);assert.ok(parts.length>1);assert.ok(parts.slice(1).every(p=>p.split(' ').every(word=>q.includes(word))));
 const long=semanticQueryParts(q.repeat(150));assert.ok(long.length<=10);assert.ok(long[0].length<=5001);
});
test('separate semantic views reserve candidates for distinct topics',async t=>{
 const {s,put}=fixture(t,async(text,{kind})=>kind==='query'?[vector(0),vector(1)]:[vector(String(text).includes('蓝色')?1:0)]);
 for(let i=0;i<12;i++)put('橙色主题 '+i);const target=put('蓝色主题');await s.memorySemantic.indexBatch('main',64);
 const hits=await s.memorySemantic.search('main','两种完全不同的意思');assert.ok(hits.candidates.slice(0,2).some(x=>x.id===target.id));assert.equal(hits.candidates.length,8);
});
test('soft-deleted and purged stories cannot leave searchable semantic data',async t=>{
 const {s,put}=fixture(t);put('资料');await s.memorySemantic.indexBatch('main');s.setConversationDeleted('main',true);
 assert.equal((await s.memorySemantic.search('main','查询'))?.candidates.length||0,0);assert.equal(s.purgeConversation('main'),true);
 assert.equal(s.memorySemantic.status('main').ready,0);
});
test('a foreign scene cannot use a prepared semantic result',async t=>{
 const {s,put}=fixture(t);const card=put('只应通过正确场景查询的资料'),turn=s.begin(undefined,'旧场景');s.complete(turn.id,'旧回复','fixture',null);
 await s.memorySemantic.indexBatch('main');const hits=await s.memorySemantic.search('main','完全不同的字');
 const other=s.newConversation('别的场景'),sceneTurnId=s.begin(undefined,'用户',other.id).id;let trace;
 const baseline=s.memory.context('main','完全不同的字',{sceneTurnId});
 assert.deepEqual(s.memory.context('main','完全不同的字',{sceneTurnId,semantic:hits,onTrace:v=>trace=v}),baseline);assert.equal(trace.semantic,undefined);
});
test('empty continuations and grammatical filler do not trigger ungrounded semantic recall',async t=>{
 let called=0;const {s}=fixture(t,async()=>{called++;return [vector(0)];});for(const query of ['', '继续', '嗯', '然后呢'])assert.equal(await s.memorySemantic.search('main',query),null);assert.equal(called,0);
});
test('explicit identity remains before a pool of semantic-only distractors',async t=>{
 const {s,put}=fixture(t),identity=put('人物身份',{key:'character.identity.Kris',title:'Kris'});for(let i=0;i<12;i++)put('别的话题 '+i);
 await s.memorySemantic.indexBatch('main',64);const hits=await s.memorySemantic.search('main','Kris');const out=s.memory.context('main','Kris',{semantic:hits});
 assert.equal(out[0].id,identity.id);assert.ok(JSON.stringify(out).length<=9000);
});
test('semantic additions preserve the first five explicit topic matches within the same budget',async t=>{
 const {s,put}=fixture(t);for(const title of ['灯塔','书店','银杏','山茶','青屿'])put(title+'的独立事项',{title});
 for(let i=0;i<20;i++)put('与问题无关的资料。'.repeat(20),{title:'普通记录 '+i});
 const query='灯塔 书店 银杏 山茶 青屿',baseline=s.memory.context('main',query);assert.equal(baseline.length,5);await s.memorySemantic.indexBatch('main',64);
 const hits=await s.memorySemantic.search('main',query),out=s.memory.context('main',query,{semantic:hits});assert.deepEqual(out.slice(0,5).map(r=>r.id),baseline.map(r=>r.id));assert.ok(JSON.stringify(out).length<=9000);
});

const weak=n=>Array.from({length:384},(_,i)=>i===0?n:i===1?Math.sqrt(1-n*n):0);
function ambiguous(t,score){const f=fixture(t,async(text,{kind})=>kind==='query'?[vector(0)]:[vector(2),weak(String(text).includes('目标')?.43:.44)],{minScore:.45,confidentScore:.5,reranker:{model:'synthetic-reranker',score}});const wrong=f.put('无关的说明'),target=f.put('目标资料，位于长卡后半部');return {...f,target,wrong};}
test('ambiguous pair rescue finds a lower-ranked candidate without opening the similarity gate',async t=>{
 let pairs;const {s,target,wrong}=ambiguous(t,async(q,docs)=>{assert.equal(q,'完全换一种说法');pairs=docs;return docs.map(d=>d.text.includes('目标')?-4:-11);});
 await s.memorySemantic.indexBatch('main');const hits=await s.memorySemantic.search('main','完全换一种说法');
 assert.equal(hits.candidates.length,1);assert.equal(hits.candidates[0].id,target.id);assert.equal(hits.candidates[0].method,'pair-rescue');assert.equal(hits.rerank.state,'accepted');assert.ok(pairs.every(d=>d.chunk===1));
 assert.ok(s.memory.context('main','完全换一种说法',{semantic:hits}).some(c=>c.id===target.id));assert.ok(!hits.candidates.some(c=>c.id===wrong.id));assert.ok(!JSON.stringify(s.memorySemantic.status('main')).includes('目标资料'));
});
test('pair rescue abstains on a bad absolute winner or a small margin',async t=>{
 for(const scores of [[-7,-11],[-2,-3]]){const {s}=ambiguous(t,async()=>scores);await s.memorySemantic.indexBatch('main');const hits=await s.memorySemantic.search('main','未知问题');assert.equal(hits.candidates.length,0);assert.equal(hits.rerank.state,'abstained');}
});
test('a lone candidate has no alternatives to compare',async t=>{
 const {s,put}=fixture(t,async()=>[vector(0)],{reranker:{score(){assert.fail('Must not rerank confident recall');}}});put('资料');await s.memorySemantic.indexBatch('main');assert.equal((await s.memorySemantic.search('main','查询')).candidates.length,1);
});

test('a nonempty confident pass is reviewed against lower-ranked alternatives',async t=>{
 let sent;const {s,put}=fixture(t,async(text,{kind})=>kind==='query'?[vector(0)]:[weak(String(text).includes('LOWER_TARGET')?.48:Number(String(text).match(/SCORE_(\d+)/)?.[1]||65)/100)],{minScore:.45,confidentScore:.5,reranker:{model:'review-fixture',async score(_,docs){sent=docs;return docs.map(d=>d.text.includes('LOWER_TARGET')?-2:-10);}}});
 for(const n of [65,61,57,55,53])put('SCORE_'+n);const target=put('LOWER_TARGET');await s.memorySemantic.indexBatch('main',64);
 const hits=await s.memorySemantic.search('main','独立询问');assert.equal(sent.length,6);assert.deepEqual(hits.candidates.map(h=>h.id),[target.id]);assert.equal(hits.rerank.state,'corrected');assert.ok(hits.rerank.rejected.length>0);
});

test('review failure and partial query preserve existing semantic candidates',async t=>{
 for(const fail of [async()=>{throw Error('PRIVATE_FAILURE');},async()=>Object.assign([-11,-2],{queryComplete:false})]){
  const {s,put}=fixture(t,async()=>[vector(0)],{reranker:{model:'review-fixture',score:fail}});put('已有资料甲');put('已有资料乙');await s.memorySemantic.indexBatch('main');
  const out=await s.memorySemantic.search('main','查询');assert.equal(out.candidates.length,2);assert.ok(!JSON.stringify(out).includes('PRIVATE'));assert.ok(['unavailable','partial'].includes(out.rerank.state));
 }
});

test('hint timeout cannot erase existing candidates or mutate memory',async t=>{
 const {s,put}=fixture(t,async(text,{kind})=>kind==='query'?[vector(0)]:[weak(String(text).includes('目标')?.48:.65)],{minScore:.45,confidentScore:.5,reranker:{model:'review-fixture',score:async(_,docs)=>docs.map(d=>d.text.includes('目标')?-7:-10)},queryExpansion:{expand:()=>new Promise(()=>{})}});
 const wrong=put('原有候选'),target=put('目标资料');await s.memorySemantic.indexBatch('main');const before=s.memory.list('main');
 // No time left for a hint: the review stops instead of waiting out the deadline.
 const out=await s.memorySemantic.search('main','普通情境陈述',{rerankTimeoutMs:10});assert.deepEqual(out.candidates.map(h=>h.id),[wrong.id]);assert.equal(out.rerank.state,'abstained');assert.equal(out.rerank.skipped,'time_budget');assert.deepEqual(s.memory.list('main'),before);assert.ok(!out.candidates.some(h=>h.id===target.id));
});
test('a hint that times out is skipped; existing candidates stay and memory is untouched',async t=>{
 const {s,put}=fixture(t,async(text,{kind})=>kind==='query'?[vector(0)]:[weak(String(text).includes('目标')?.48:.65)],{minScore:.45,confidentScore:.5,reranker:{model:'review-fixture',score:async(_,docs)=>docs.map(d=>d.text.includes('目标')?-7:-10)},queryExpansion:{expand:async()=>{throw Error('LOCAL_QUERY_TIMEOUT');}}});
 const wrong=put('原有候选'),target=put('目标资料');await s.memorySemantic.indexBatch('main');const before=s.memory.list('main');
 const out=await s.memorySemantic.search('main','普通情境陈述');
 assert.deepEqual(out.candidates.map(h=>h.id),[wrong.id]);assert.equal(out.rerank.state,'abstained');assert.equal(out.rerank.expander,'deadline');assert.equal(out.rerank.expanded,false,'a failed hint is not an expansion');
 assert.deepEqual(s.memory.list('main'),before);assert.ok(!out.candidates.some(h=>h.id===target.id));
});
test('editing a candidate while the second model runs invalidates the whole comparison',async t=>{
 let release;const gate=new Promise(r=>release=r);let entered;const ready=new Promise(r=>entered=r);
 const {s,target}=ambiguous(t,async(_,docs)=>{entered();await gate;return docs.map(d=>d.text.includes('目标')?-3:-11);});await s.memorySemantic.indexBatch('main');const pending=s.memorySemantic.search('main','查询');await ready;
 s.memory.edit('main',{id:target.id,revision:target.revision,action:'edit',title:'已变更',body:'新的事实'});release();const hits=await pending;assert.equal(hits.candidates.length,0);assert.equal(hits.rerank.state,'changed');
});
test('second-model failure, malformed scores and timeout preserve lexical fallback',async t=>{
 for(const score of [async()=>{throw Error('PRIVATE_ERROR');},async()=>[NaN],()=>new Promise(()=>{})]){const {s}=ambiguous(t,score);await s.memorySemantic.indexBatch('main');const before=s.memory.context('main','无关');const hits=await s.memorySemantic.search('main','无关',{rerankTimeoutMs:5});assert.equal(hits.candidates.length,0);assert.equal(hits.rerank.state,'unavailable');assert.deepEqual(s.memory.context('main','无关',{semantic:hits}),before);assert.ok(!JSON.stringify(s.memorySemantic.status('main')).includes('PRIVATE'));}
});
test('aborting during second-model scoring does not silently continue generation',async t=>{
 const abort=new AbortController();const {s}=ambiguous(t,async()=>{abort.abort();return [-3,-11];});await s.memorySemantic.indexBatch('main');await assert.rejects(s.memorySemantic.search('main','查询',{signal:abort.signal}),/abort/i);
});
test('foreign and cold cards are excluded before sending pairs to the second model',async t=>{
 let sent;const {s,put}=ambiguous(t,async(_,docs)=>{sent=docs;return [-3,-11];});const other=s.newConversation('另一条故事');s.memory.put(other.id,{kind:'detail',title:'禁止越界',body:'FOREIGN_PRIVATE'});
 const cold=put('COLD_PRIVATE'),row=s.memory.list('main').find(c=>c.id===cold.id);s.memory.lifecycle.edit('main',{id:cold.id,action:'lifecycle-activity',activity:'cold',lifecycleRevision:row.lifecycle.revision});await s.memorySemantic.indexBatch(other.id);await s.memorySemantic.indexBatch('main');await s.memorySemantic.search('main','查询');assert.ok(sent.length>=2);assert.ok(sent.every(d=>!d.text.includes('PRIVATE')));
});
test('a cold reranker is warmed in the background; the turn does not wait and says why',async t=>{
 let calls=0,state={running:false,warm:false,busy:false,coolingDown:false};
 const reranker={model:'review-fixture',status:()=>state,score:async(_,docs)=>{calls++;return docs.map(()=>0);}};
 const {s,put}=fixture(t,async(text,{kind})=>kind==='query'?[vector(0)]:[weak(String(text).includes('目标')?.48:.65)],{minScore:.45,confidentScore:.5,reranker});
 const wrong=put('原有候选');put('目标资料');await s.memorySemantic.indexBatch('main');
 const started=performance.now(),out=await s.memorySemantic.search('main','普通情境陈述');
 assert.equal(out.rerank.state,'unavailable');assert.equal(out.rerank.reason,'warming');assert.equal(calls,1,'one background warm-up call');
 assert.deepEqual(out.candidates.map(h=>h.id),[wrong.id]);assert.ok(performance.now()-started<1000);
 state={...state,coolingDown:true};assert.equal((await s.memorySemantic.search('main','普通情境陈述')).rerank.reason,'cooldown');assert.equal(calls,1);
 state={running:true,warm:true,busy:false,coolingDown:false};assert.notEqual((await s.memorySemantic.search('main','普通情境陈述')).rerank.state,'unavailable');
});
test('a busy reranker fails fast with a reason instead of waiting out the deadline',async t=>{
 const reranker={model:'review-fixture',score:async()=>{throw Error('LOCAL_RERANK_BUSY');}};
 const {s,put}=fixture(t,async(text,{kind})=>kind==='query'?[vector(0)]:[weak(String(text).includes('目标')?.48:.65)],{minScore:.45,confidentScore:.5,reranker});
 const wrong=put('原有候选');put('目标资料');await s.memorySemantic.indexBatch('main');
 const out=await s.memorySemantic.search('main','普通情境陈述');
 assert.equal(out.rerank.state,'unavailable');assert.equal(out.rerank.reason,'busy');assert.deepEqual(out.candidates.map(h=>h.id),[wrong.id]);
});
