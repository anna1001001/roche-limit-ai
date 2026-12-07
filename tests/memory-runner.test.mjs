import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {runCases,runSnapshot,validateInput} from '../scripts/memory-runner.mjs';

// Synthetic story only (docs/memory-runner-contract.md sample).
// Concept vectors: [熬夜/通宵, 礼物/送, 地址, constant]. Never zero.
const concept=text=>[/熬夜|通宵/u.test(text)?1:0,/礼物|送/u.test(text)?1:0,/住址|地址/u.test(text)?1:0,.1];
const semantic={model:'synthetic-semantic',dimension:4,embedChunks:async text=>Array.isArray(text)?text.map(concept):[concept(text)]};
function fixture(t,{embedder=null}={}){
 const dir=mkdtempSync(join(tmpdir(),'runner-test-')),path=join(dir,'snap.sqlite');
 const store=openStore(path,{semantic:embedder});
 const gift=store.memory.put('main',{kind:'event',key:'demo.gift',title:'A 送给 User 一台 X 牌游戏主机',body:'A 把 X 牌游戏主机当作礼物送给 User。'});
 const late=store.memory.put('main',{kind:'event',key:'demo.latenight',title:'两人一起熬夜玩 X 牌游戏主机',body:'User 和 A 用 X 牌游戏主机熬夜玩到天亮。'});
 const old=store.memory.put('main',{kind:'detail',key:'demo.oldaddress',title:'A 的旧住址在 X 牌游戏主机店楼上',body:'这条被 User 撤销。'});
 store.memory.edit('main',{id:old.id,revision:old.revision,action:'archive'});
 const db=new DatabaseSync(path);db.prepare("UPDATE story_card_lifecycle SET activity='cold' WHERE card_id=?").run(late.id);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 return {store,db,path,ids:{gift:gift.id,late:late.id,old:old.id}};
}
const input=cases=>({format:'roche-memory-runner-input-v1',cases});
const item=(caseId,extra={})=>({caseId,conversation:'main',query:'那台 X 牌的游戏主机还在吗？',context:{previousAssistantTail:'',sceneTurnId:null},asOf:null,purpose:'chat',budget:null,...extra});
const never=(r,id)=>{for(const layer of ['raw','eligible','delivered'])assert.ok(!r[layer].some(x=>x.id===id),'archived card must never appear in '+layer);};

test('baseline final run reports actual candidates, a labelled cold probe and delivered layers without any text',async t=>{
 const {store,db,ids}=fixture(t);
 const {results,summary}=await runCases(store,db,input([item('SYN-01')]));
 assert.deepEqual(summary,{total:1,supported:1,unsupported:0,degraded:1,errors:0});
 const [r]=results;assert.equal(r.status,'degraded');assert.equal(r.reason,'semantic_not_configured');assert.deepEqual(r.degradations,['semantic_not_configured']);assert.equal(r.path,'query-only');
 assert.ok(r.raw.some(x=>x.id===ids.gift&&x.route==='lexical'));
 assert.ok(!r.raw.some(x=>x.id===ids.late),'raw lists what context() actually used, not the probe');
 assert.ok(r.probe.includeCold&&r.probe.candidates.some(x=>x.id===ids.late));
 assert.deepEqual(r.excluded,[{id:ids.late,reason:'cold_by_policy',via:'probe'}]);
 assert.ok(r.delivered.some(x=>x.id===ids.gift&&x.stage==='retrieval'&&x.renderedFingerprint&&Array.isArray(x.sources)));
 assert.ok(!r.delivered.some(x=>x.id===ids.late),'baseline keeps cold out of automatic context');
 never(r,ids.old);assert.ok(!r.probe.candidates.some(x=>x.id===ids.old));
 const text=JSON.stringify(r);for(const s of ['游戏主机','熬夜','撤销','还在吗'])assert.ok(!text.includes(s),'leaked text: '+s);
});

test('unsupported modes are counted separately instead of being dropped or scored as success',async t=>{
 const {store,db}=fixture(t);
 const report=await runCases(store,db,input([item('A'),item('C',{budget:{characters:500}})]));
 assert.deepEqual(report.summary,{total:2,supported:1,unsupported:1,degraded:1,errors:0});
 assert.deepEqual(report.results.slice(1).map(r=>r.reason),['budget_override_not_supported']);
 for(const mode of ['semantic','hybrid'])assert.equal((await runCases(store,db,input([item('D')]),{mode})).results[0].reason,'semantic_not_configured');
 assert.equal((await runCases(store,db,input([item('E')]),{policy:'stage9'})).results[0].reason,'policy_not_implemented');
 const lexical=(await runCases(store,db,input([item('F')]),{mode:'lexical'})).results[0];
 assert.equal(lexical.status,'ok');assert.deepEqual(lexical.delivered,[]);assert.ok(lexical.eligible.length);
});

test('stage1 lets a cold memory come back on an ordinary mention while archived cards stay out',async t=>{
 const {store,db,ids}=fixture(t);
 const ask=[item('H',{query:'我们一起熬夜玩游戏主机那次'})];
 const [base]=(await runCases(store,db,input(ask))).results,[next]=(await runCases(store,db,input(ask),{policy:'stage1'})).results;
 assert.ok(!base.delivered.some(x=>x.id===ids.late),'baseline: cold stays out');
 assert.ok(next.delivered.some(x=>x.id===ids.late),'stage1: cold memory is delivered');
 assert.ok(next.eligible.some(x=>x.id===ids.late&&x.temperature==='cold'));assert.deepEqual(next.excluded,[]);assert.equal(next.probe,null);
 for(const r of [base,next])never(r,ids.old);
});

test('stage1 ranks a cold card below an equally matching normal card and labels ended agreements as history',async t=>{
 const {store,db,ids}=fixture(t);
 const ended=store.memory.put('main',{kind:'agreement',key:'demo.rule',title:'每周日一起玩 X 牌游戏主机的约定',body:'两人约定每周日一起玩 X 牌游戏主机。'});
 db.prepare("UPDATE story_card_lifecycle SET agreement_status='ended' WHERE card_id=?").run(ended.id);
 const [r]=(await runCases(store,db,input([item('I',{query:'X 牌游戏主机'})]),{policy:'stage1'})).results;
 const order=r.delivered.map(x=>x.id);
 assert.ok(order.indexOf(ids.gift)>=0&&order.indexOf(ids.late)>order.indexOf(ids.gift),'cold card is demoted, not dropped');
 assert.equal(r.delivered.find(x=>x.id===ended.id)?.label,'history');
 const [b]=(await runCases(store,db,input([item('J',{query:'X 牌游戏主机'})]))).results;
 assert.ok(b.excluded.some(x=>x.id===ended.id&&x.reason==='ended_not_requested'&&x.via==='probe'));
});

test('a scene turn reproduces the production query path; a missing turn is an error, not an empty success',async t=>{
 const {store,db,ids}=fixture(t);
 const first=store.begin(undefined,'今天先聊别的');store.complete(first.id,'A 想起送给 User 的那台 X 牌游戏主机。','fixture',null);
 const second=store.begin(undefined,'还在吗？');
 const ask=extra=>item('S',{query:'还在吗？',...extra});
 const [bare]=(await runCases(store,db,input([ask()]))).results;
 const [scene]=(await runCases(store,db,input([ask({context:{previousAssistantTail:'',sceneTurnId:second.id}})]))).results;
 const [tail]=(await runCases(store,db,input([ask({context:{previousAssistantTail:'A 想起送给 User 的那台 X 牌游戏主机。',sceneTurnId:null}})]))).results;
 // The bare question has no retrievable words (recent events may still fill in).
 assert.equal(bare.path,'query-only');assert.ok(!bare.raw.some(x=>x.id===ids.gift));
 assert.equal(scene.path,'scene-turn');assert.ok(scene.raw.some(x=>x.id===ids.gift&&x.route==='lexical'),'previous reply joins the query');
 assert.ok(scene.delivered.some(x=>x.id===ids.gift&&x.stage==='retrieval'));
 assert.equal(tail.path,'query-tail');assert.ok(tail.raw.some(x=>x.id===ids.gift));
 const [missing]=(await runCases(store,db,input([ask({context:{sceneTurnId:'no-such-turn'}})]))).results;
 assert.equal(missing.status,'error');assert.equal(missing.reason,'scene_turn_unavailable');
});

test('semantic route: baseline keeps cold cards out, stage1 recalls them by association, archived never appears',async t=>{
 const {store,db,ids}=fixture(t,{embedder:semantic});
 // Production indexes baseline-eligible cards; stage1 needs cold vectors too.
 assert.equal(store.memorySemantic.status('main').total,1);
 assert.equal((await store.memorySemantic.indexBatch('main',64,{includeCold:true})).indexed,2);
 const ask=[item('K',{query:'还记得那次通宵吗'})],options={semantic:true};
 const [base]=(await runCases(store,db,input(ask),options)).results,[next]=(await runCases(store,db,input(ask),{...options,policy:'stage1'})).results;
 assert.equal(base.status,'ok');assert.ok(!base.raw.some(x=>x.id===ids.late));assert.ok(!base.delivered.some(x=>x.id===ids.late));
 assert.equal(next.status,'ok');assert.ok(next.raw.some(x=>x.id===ids.late&&x.route==='semantic'&&x.rank===1));
 assert.ok(next.delivered.some(x=>x.id===ids.late&&x.stage==='retrieval'),'no shared words: recalled by meaning');
 assert.equal(next.semantic.model,'synthetic-semantic');
 for(const r of [base,next])never(r,ids.old);
 const [only]=(await runCases(store,db,input(ask),{...options,policy:'stage1',mode:'semantic'})).results;
 assert.deepEqual(only.raw.map(x=>x.route),['semantic']);assert.deepEqual(only.eligible.map(x=>x.id),[ids.late]);assert.deepEqual(only.delivered,[]);
 const [hybrid]=(await runCases(store,db,input(ask),{...options,policy:'stage1',mode:'hybrid'})).results;
 assert.ok(hybrid.eligible.some(x=>x.id===ids.late&&x.temperature==='cold'));
});

test('deep recall also lists what the recall tool would return, including cold cards',async t=>{
 const {store,db,ids}=fixture(t);
 const [r]=(await runCases(store,db,input([item('F',{purpose:'deep-recall',query:'我们以前一起熬夜玩过什么？'})]))).results;
 assert.ok(r.toolRecall.some(x=>x.id===ids.late));
 assert.ok(!r.toolRecall.some(x=>x.id===ids.old));
});

test('snapshot runs work on a temporary clone and leave the input file untouched',async t=>{
 const {path}=fixture(t);
 const before=createHash('sha256').update(readFileSync(path)).digest('hex');
 const report=await runSnapshot(path,input([item('G')]));
 assert.equal(report.format,'roche-memory-runner-output-v1');assert.equal(report.summary.supported,1);
 assert.equal(report.environment.semantic,'not_configured');assert.equal(report.runner.version,'0.9.0');
 assert.equal(report.guard.paidCalls,0);assert.equal(report.guard.modelWorkersStarted,false);assert.match(report.snapshot.fingerprint,/^sha256:/);
 assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'),before);
 assert.throws(()=>validateInput({format:'x',cases:[]}));
 assert.throws(()=>validateInput(input([item('X',{context:{sceneTurnId:7}})])));
});

test('CX-005: an incomplete vector index, or a requested component that did not load, is reported as degraded',async t=>{
 const {store,db}=fixture(t,{embedder:semantic});
 const [missing]=(await runCases(store,db,input([item('L',{query:'还记得那次通宵吗'})]),{semantic:true,policy:'stage1'})).results;
 assert.equal(missing.status,'degraded');assert.ok(missing.degradations.includes('semantic_index_incomplete'));
 await store.memorySemantic.indexBatch('main',64,{includeCold:true});
 const [ready]=(await runCases(store,db,input([item('M',{query:'还记得那次通宵吗'})]),{semantic:true,policy:'stage1'})).results;
 assert.equal(ready.status,'ok');assert.deepEqual(ready.degradations,[]);
 const components={reranker:{requested:true,loaded:false,active:false},expander:{requested:false,loaded:false,active:false}};
 const [noRerank]=(await runCases(store,db,input([item('N',{query:'还记得那次通宵吗'})]),{semantic:true,policy:'stage1',components})).results;
 assert.equal(noRerank.status,'degraded');assert.deepEqual(noRerank.degradations,['reranker_not_loaded']);
 const off={reranker:{requested:true,loaded:true,active:false,disabledBy:'runner'}};
 assert.equal((await runCases(store,db,input([item('O',{query:'还记得那次通宵吗'})]),{semantic:true,policy:'stage1',components:off})).results[0].status,'ok','switched off on purpose is not a failure');
 const offAndBroken={reranker:{requested:true,loaded:false,active:false,disabledBy:'runner'}};
 assert.equal((await runCases(store,db,input([item('Q',{query:'还记得那次通宵吗'})]),{semantic:true,policy:'stage1',components:offAndBroken})).results[0].status,'ok','CX-010: an ablation is not a load failure');
});

test('CX-005: completed and cancelled plans are labelled history, needs-check plans warning, in eligible and delivered',async t=>{
 const {store,db}=fixture(t);
 const plan=(key,title,status)=>{const p=store.memory.put('main',{kind:'plan',key,title,body:title+'。'});db.prepare('UPDATE story_card_lifecycle SET plan_status=? WHERE card_id=?').run(status,p.id);return p.id;};
 const done=plan('p.done','去灯塔看日落的计划','completed'),gone=plan('p.gone','去灯塔露营的计划','cancelled'),check=plan('p.check','去灯塔拍照的计划','needs_review'),live=plan('p.live','去灯塔野餐的计划','pending');
 const [r]=(await runCases(store,db,input([item('P',{query:'灯塔的计划'})]))).results;
 const label=(layer,id)=>r[layer].find(x=>x.id===id&&x.stage!=='commitments')?.label;
 for(const layer of ['eligible','delivered']){assert.equal(label(layer,done),'history');assert.equal(label(layer,gone),'history');assert.equal(label(layer,check),'warning');}
 assert.equal(label('eligible',live),undefined);assert.equal(label('delivered',live),'current');
});

test('asOf: memory as of an earlier turn leaves out cards written later and reports them; the present still has them',async t=>{
 const {store,db}=fixture(t);
 const say=text=>{const x=store.begin(undefined,text,'main');store.complete(x.id,'好。','fixture',null);return x.id;};
 const early=say('X 牌游戏主机放在客厅。'),late=say('X 牌游戏主机后来被送去修了。');store.memory.recall('main','');
 const src=id=>db.prepare("SELECT id FROM story_sources WHERE turn_id=? AND role='user'").get(id).id,seq=id=>db.prepare('SELECT seq FROM turns WHERE id=?').get(id).seq;
 const a=store.memory.put('main',{kind:'event',key:'demo.room',title:'X 牌游戏主机放在客厅',body:'X 牌游戏主机放在客厅。',evidence:[{source:src(early),quote:'X 牌游戏主机放在客厅'}]});
 const b=store.memory.put('main',{kind:'event',key:'demo.repair',title:'X 牌游戏主机送修',body:'X 牌游戏主机后来被送去修了。',evidence:[{source:src(late),quote:'X 牌游戏主机后来被送去修了'}]});
 const [r]=(await runCases(store,db,input([item('AS',{asOf:{turnSeq:seq(early)}})]))).results;
 assert.ok(r.delivered.some(x=>x.id===a.id),'written by then');
 assert.ok(!r.delivered.some(x=>x.id===b.id)&&!r.eligible.some(x=>x.id===b.id),'written later: never eligible');
 assert.ok(r.excluded.some(x=>x.id===b.id&&x.reason==='after_as_of'));assert.equal(r.asOf.turnSeq,seq(early));
 const [now]=(await runCases(store,db,input([item('NOW')]))).results;assert.ok(now.delivered.some(x=>x.id===b.id));
 assert.throws(()=>validateInput(input([item('BAD',{asOf:{turnSeq:-1}})])),/asOf/);
});
