import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {commitmentHint,commitmentLine,commitmentContentLimit} from '../server/memory-commitments.mjs';
import {runCases} from '../scripts/memory-runner.mjs';

// Synthetic story only. Spec 6.3 / R06 / R08.
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'commitments-test-')),path=join(dir,'s.sqlite'),store=openStore(path),db=new DatabaseSync(path);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const put=(kind,key,title,body,extra={})=>store.memory.put('main',{kind,key,title,body,...extra});
 const life=(id,patch)=>{for(const [k,v] of Object.entries(patch))db.prepare(`UPDATE story_card_lifecycle SET ${k}=? WHERE card_id=?`).run(v,id);};
 return {store,db,put,life};
}
const stage1=(store,q='今天天气怎么样')=>{let trace;const output=store.memory.context('main',q,{policy:'stage1',record:false,onTrace:x=>trace=x});return {output,trace,hint:output.find(x=>x.id==='commitments')};};

test('only active plans and standing agreements become lines; review, needs-check, done, cancelled, ended and revoked never do',t=>{
 const {store,db,put,life}=fixture(t);
 const a=put('plan','p.sea','周末去海边','两人约好周末去海边看日出。');
 const b=put('plan','p.paint','一起粉刷书房','正在一起把书房刷成浅绿色。');life(b.id,{plan_status:'in_progress'});
 const f=put('agreement','a.call','睡前通话','每天睡前通一次电话，不管多晚。');
 const c=put('plan','p.check','去看展','原定去看一个展。');life(c.id,{plan_status:'needs_review'});
 const d=put('plan','p.done','买花','买一束向日葵。');life(d.id,{plan_status:'completed'});
 const e=put('plan','p.cancel','露营','去山里露营。');life(e.id,{plan_status:'cancelled'});
 const g=put('agreement','a.ended','周五电影','每周五一起看电影。');life(g.id,{agreement_status:'ended'});
 const h=put('plan','p.review','学潜水','一起去学潜水。');db.prepare("UPDATE story_cards SET status='review' WHERE id=?").run(h.id);
 const i=put('agreement','a.revoked','不许熬夜','约好不许熬夜。');store.memory.edit('main',{id:i.id,revision:i.revision,action:'archive'});
 const {trace,hint}=stage1(store);
 assert.deepEqual(new Set(trace.commitments.lines.map(x=>x.id)),new Set([a.id,b.id,f.id]));assert.equal(trace.commitments.total,3);assert.equal(trace.commitments.overflow,0);
 assert.match(hint.text,/\[计划·待进行\] 两人约好周末去海边看日出。/);assert.match(hint.text,/\[计划·进行中\] 正在一起把书房刷成浅绿色。/);assert.match(hint.text,/\[约定·持续\] 每天睡前通一次电话，不管多晚。/);
 for(const s of ['看展','向日葵','露营','看电影','潜水','不许熬夜'])assert.ok(!hint.text.includes(s),'must not list: '+s);
 assert.ok(trace.decisions.some(x=>x.id==='commitments'&&x.stage==='commitments'&&x.reason==='included'));
});

test('a rescheduled plan shows its current version, and a standing agreement fulfilled once stays listed',t=>{
 const {store,put,life}=fixture(t);
 const a=put('plan','p.sea','周六去海边','周六一起去海边。');life(a.id,{effective_text:'海边之行改到下个月第一个晴天，周六不去了。'});
 const f=put('agreement','a.walk','饭后散步','每天晚饭后一起散步。');
 const {hint}=stage1(store);
 assert.match(hint.text,/\[计划·待进行\] 海边之行改到下个月第一个晴天，周六不去了。/);assert.ok(!hint.text.includes('周六一起去海边'));
 assert.match(hint.text,/\[约定·持续\] 每天晚饭后一起散步。/);assert.ok(f.id);
});

test('a commitment too long for one line is never truncated: it becomes a lookup pointer',t=>{
 const {store,put}=fixture(t);
 const body='每次出差之前都要先告诉对方航班、酒店和回来的日子，'.repeat(8)+'但如果是临时任务，可以落地后再说，不算违约。';
 assert.ok(body.length>commitmentContentLimit);
 const long=put('agreement','a.trip','出差报备',body);
 const {trace,hint}=stage1(store);
 assert.deepEqual(trace.commitments.lines,[{id:long.id,revision:long.revision,form:'recall-only'}]);
 assert.match(hint.text,/\[约定·持续\] 内容较长，需要时用 recall_memory 查询「出差报备」，以查询结果为准/);assert.ok(!hint.text.includes('航班'));
});

test('over budget: everything is either a line, already a full card, or counted in "N more"; retrieval keeps its slot',t=>{
 const {store,put}=fixture(t);
 const ids=Array.from({length:40},(_,i)=>put('agreement','a.n'+i,'约定 '+i,`第 ${i} 条约定：每逢第 ${i} 个满月要一起去河边放一盏纸灯，下雨就改到下一个晴天，谁也不许一个人先去。`).id);
 const {trace,hint}=stage1(store);const c=trace.commitments;
 assert.equal(c.total,40);assert.ok(c.overflow>0);assert.equal(c.lines.length+c.cards.length+c.overflow,40);
 assert.match(hint.text.split('\n').at(-1),new RegExp(`^另有 ${c.overflow} 项生效承诺未列出`));
 assert.ok(trace.decisions.find(x=>x.id==='commitments').cost<=1800);
 assert.ok(c.lines.every(x=>ids.includes(x.id)));
});

test('priority: User-pinned first, then this turn\'s relevant ones, then upcoming by story date; cold last',()=>{
 const row=(id,extra={})=>({id,kind:'agreement',title:id,body:'内容 '+id,revision:1,activity:'normal',priority:0,plan_status:'',effective_text:'',time_json:'{}',lifecycle_updated:'2026-01-01',...extra});
 const rows=[row('cold',{activity:'cold'}),row('plain'),row('dated',{kind:'plan',plan_status:'pending',time_json:JSON.stringify({due_date:'2026-03-01'})}),row('relevant'),row('pinned',{activity:'pinned'}),row('shown')];
 const {trace}=commitmentHint(rows,{delivered:new Set(['shown']),relevant:['relevant'],budget:100000,cost:x=>JSON.stringify(x).length});
 assert.deepEqual(trace.lines.map(x=>x.id),['pinned','relevant','dated','plain','cold']);assert.deepEqual(trace.cards,['shown']);
 assert.equal(commitmentLine(rows[2]),'[计划·待进行] 内容 dated｜剧情日期 2026-03-01');
 const tight=commitmentHint(rows,{relevant:['relevant'],budget:220,cost:x=>JSON.stringify(x).length});
 assert.equal(tight.trace.lines[0]?.id,'pinned');assert.equal(tight.trace.lines.length+tight.trace.overflow,6);
});

test('a commitment already delivered as a full card (pinned core) is not repeated as a line',t=>{
 const {store,put}=fixture(t);
 const pinned=put('agreement','a.core','称呼','私下只叫对方的小名。',{salience:'core'});
 const other=put('agreement','a.other','早安','每天早上互道早安。');
 const {output,trace}=stage1(store);
 assert.ok(output.some(x=>x.id===pinned.id));assert.deepEqual(trace.commitments.cards,[pinned.id]);
 assert.deepEqual(trace.commitments.lines.map(x=>x.id),[other.id]);
});

test('baseline is unchanged: no commitment hint, important plans still arrive as full cards',t=>{
 const {store,put}=fixture(t);
 const a=put('plan','p.sea','周末去海边','两人约好周末去海边看日出。');put('agreement','a.call','睡前通话','每天睡前通一次电话。');
 let trace;const output=store.memory.context('main','今天天气怎么样',{record:false,onTrace:x=>trace=x});
 assert.ok(!output.some(x=>x.id==='commitments'));assert.equal(trace.commitments,undefined);
 assert.ok(trace.decisions.some(x=>x.id===a.id&&x.stage==='plans'&&x.reason==='included'));
});

test('runner lists each hinted commitment with its rendering form',async t=>{
 const {store,db,put}=fixture(t);
 const a=put('plan','p.sea','周末去海边','两人约好周末去海边看日出。');
 const [r]=(await runCases(store,db,{format:'roche-memory-runner-input-v1',cases:[{caseId:'C1',conversation:'main',query:'今天天气怎么样',context:null,asOf:null,purpose:'chat',budget:null}]},{policy:'stage1'})).results;
 assert.ok(r.delivered.some(x=>x.kind==='context'&&x.id==='commitments'&&x.rendering==='lines'));
 assert.ok(r.delivered.some(x=>x.kind==='card'&&x.id===a.id&&x.stage==='commitments'&&x.rendering==='line'));
 assert.deepEqual(r.commitments,{total:1,asCards:0,lines:1,recallOnly:0,overflow:0,delivered:true});
 assert.ok(!JSON.stringify(r).includes('海边'),'runner output carries no text');
});
