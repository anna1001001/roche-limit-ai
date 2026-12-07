import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {memoryPolicies} from '../server/memory-policy.mjs';

// Synthetic story only. Memory stage four (docs/memory-stage4-design.md).
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'stage4-test-')),path=join(dir,'s.sqlite'),store=openStore(path),db=new DatabaseSync(path);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const m=store.memory;
 const pin=(key,title,body,kind='detail')=>{const r=m.put('main',{kind,key,title,body,salience:'core'});return r;};
 const read=(q,policy)=>{const trace={};const out=m.context('main',q,{record:false,policy,onTrace:x=>Object.assign(trace,x)});
  return {ids:out.map(o=>o.id),core:trace.decisions.filter(d=>d.stage==='core'&&d.reason==='included').map(d=>d.id),retrieval:trace.decisions.filter(d=>d.stage==='retrieval'&&d.reason==='included').map(d=>d.id)};};
 return {store,db,m,pin,read};
}
const long=n=>'回滚验收用的设定说明，'.repeat(n);

test('presets: stableCore and directory are on only in the stage-four evaluation preset; stage1 and live are unchanged',()=>{
 assert.equal(memoryPolicies.live.stableCore,false);assert.equal(memoryPolicies.stage1.stableCore,false);assert.equal(memoryPolicies.baseline.stableCore,false);
 assert.equal(memoryPolicies.stage4.stableCore,true);
 for(const p of ['live','stage1','baseline'])assert.equal(memoryPolicies[p].directory,false);assert.equal(memoryPolicies.stage4.directory,true);
 const {name,stableCore,directory,...rest}=memoryPolicies.stage4,{name:n1,stableCore:s1,directory:d1,...stage1}=memoryPolicies.stage1;
 assert.deepEqual(rest,stage1,'stage4 is stage1 plus the stage-four switches');
});

test('S4-1: with stableCore the core is the same whatever the question, in a fixed order that edits do not change',t=>{
 const {m,db,pin,read}=fixture(t);
 const cards=['猫','狗','鸟','鱼','兔','马'].map((x,i)=>{const r=pin('pin.'+i,'置顶'+x,'置顶设定：家里有'+x+'。'+long(4));db.prepare('UPDATE story_cards SET created_at=? WHERE id=?').run('2026-10-0'+(i+1)+'T00:00:00.000Z',r.id);return r;});
 const a=read('家里的鱼','stage4'),b=read('兔子跑了','stage4'),c=read('今天天气','stage4');
 assert.ok(a.core.length>=1&&a.core.length<cards.length,'the core share holds only some of them');
 assert.deepEqual(a.core,b.core);assert.deepEqual(b.core,c.core);
 assert.deepEqual(a.core,cards.slice(0,a.core.length).map(r=>r.id),'oldest first');
 const first=m.list('main').find(x=>x.id===cards[0].id);m.edit('main',{id:first.id,revision:first.revision,action:'edit',title:first.title,body:first.body+'补一句。'});
 assert.deepEqual(read('家里的鱼','stage4').core,a.core,'an edit does not reshuffle the core');
 // A pinned card that matches the question still reaches Claude, through the retrieval share.
 const fish=cards[3].id;if(!a.core.includes(fish))assert.ok(a.retrieval.includes(fish)&&a.ids.includes(fish),'the matching pinned card leads retrieval');
});

test('S4-1: without the switch the core follows the question as before (live behaviour unchanged)',t=>{
 const {db,pin,read}=fixture(t);
 const cards=['猫','狗','鸟','鱼','兔','马'].map((x,i)=>{const r=pin('pin.'+i,'置顶'+x,'置顶设定：家里有'+x+'。'+long(4));db.prepare('UPDATE story_cards SET created_at=? WHERE id=?').run('2026-10-0'+(i+1)+'T00:00:00.000Z',r.id);return r;});
 const fish=read('家里的鱼','live'),horse=read('马','live');
 assert.ok(fish.core.includes(cards[3].id)&&horse.core.includes(cards[5].id),'a matching pinned card takes the core share');
 assert.notDeepEqual(fish.core,horse.core,'so the core changes with the question');
});

test('S4-1: locked core canon still comes first in the stable core',t=>{
 const {m,db,pin,read}=fixture(t);
 const old=pin('pin.old','早期置顶','很早的置顶设定。'+long(4));db.prepare('UPDATE story_cards SET created_at=? WHERE id=?').run('2026-01-01T00:00:00.000Z',old.id);
 const canon=pin('canon.core','核心设定','故事的核心设定。','canon');
 assert.equal(m.list('main').find(x=>x.id===canon.id).locked,1);
 assert.equal(read('随便聊聊','stage4').core[0],canon.id);
});

test('S4-4: with the directory switch, the timeline finds a scene by the titles of its memories; secret titles never; off, as before',async t=>{
 const {store,db,m}=fixture(t);
 const {extraTools,executeExtra}=await import('../server/toolkit.mjs');
 const say=text=>{const x=store.begin(undefined,text);store.complete(x.id,'好。','fixture',null);m.recall('main','');return store.get(x.id);};
 const put=(key,title,body)=>{const turn=say(body),src=db.prepare("SELECT id FROM story_sources WHERE turn_id=? AND role='user'").get(turn.id).id;return m.put('main',{kind:'event',key,title,body,evidence:[{source:src,quote:body}]});};
 put('k.sea','去海边','周六去了海边。');put('k.shell','捡到海螺','在沙滩上捡到一只海螺。');
 const letter=put('k.letter','藏起来的信','把信藏进了海螺里。');m.knowledge.decideSecret('main',{...m.knowledge.proposeSecret('main',{cardId:letter.id}),decision:'confirm'});
 const on=m.timeline('main',{query:'海螺'},{directory:true}),off=m.timeline('main',{query:'海螺'});
 assert.equal(off.matchedStages,0,'without the switch only scene titles match');
 assert.ok(on.matchedStages>=1);const hit=on.scenes.find(s=>s.matchedMemories);
 assert.deepEqual(hit.matchedMemories,['捡到海螺'],'the secret card\'s title is not shown');
 assert.ok(!JSON.stringify(on).includes('把信藏进'),'titles only, never memory text');
 assert.match(on.note,/只用于定位/);
 assert.equal(m.timeline('main',{query:'藏起来'},{directory:true}).matchedStages,0,'a secret title does not locate a scene');
 // The tool says so only when the switch is on, and passes the switch through.
 const desc=policy=>extraTools(false,{purpose:'chat',memoryPolicy:policy,conversation:'main'}).find(x=>x.name==='get_story_timeline').description;
 assert.match(desc('stage4'),/记忆标题/);assert.doesNotMatch(desc('live'),/记忆标题/);
 assert.equal(executeExtra(store,'get_story_timeline',{query:'海螺'},false,{purpose:'chat',memoryPolicy:'stage4',conversation:'main'}).matchedStages,on.matchedStages);
 assert.equal(executeExtra(store,'get_story_timeline',{query:'海螺'},false,{purpose:'chat',memoryPolicy:'live',conversation:'main'}).matchedStages,0);
});

test('D01: under a secret-aware policy the timeline hides secret cards everywhere: search, scene expansion, counts and fallback scene titles',async t=>{
 const {store,db,m}=fixture(t);
 const {executeExtra}=await import('../server/toolkit.mjs');
 const say=text=>{const x=store.begin(undefined,text);store.complete(x.id,'好。','fixture',null);m.recall('main','');return store.get(x.id);};
 const put=(key,title,body)=>{const turn=say(body),src=db.prepare("SELECT id FROM story_sources WHERE turn_id=? AND role='user'").get(turn.id).id;return m.put('main',{kind:'event',key,title,body,evidence:[{source:src,quote:body}]});};
 const letter=put('k.letter','藏起来的信','把信藏进了海螺里。');put('k.shell','捡到海螺','在沙滩上捡到一只海螺。');
 m.knowledge.decideSecret('main',{...m.knowledge.proposeSecret('main',{cardId:letter.id}),decision:'confirm'});
 const run=(policy,args)=>executeExtra(store,'get_story_timeline',args,false,{purpose:'chat',memoryPolicy:policy,conversation:'main'});
 const found=run('stage4',{query:'海螺'}),scene=found.scenes.find(s=>s.matchedMemories);
 const opened=run('stage4',{scene_id:scene.id});
 assert.ok(!opened.memories.some(x=>x.id===letter.id),'opening the scene does not show the secret card');
 assert.equal(scene.memoryCount,opened.memories.length,'the count matches what can be opened');
 const all=run('stage4',{});assert.ok(!JSON.stringify(all).includes('藏起来的信'),'not even as a fallback scene title');
 assert.ok(run('stage1',{}).scenes.length>=1,'knowledge on (stage1) hides them too');assert.ok(!JSON.stringify(run('stage1',{})).includes('藏起来的信'));
 // live keeps today's behaviour: with both switches off, secrets carry no special limits anywhere in the read.
 assert.ok(JSON.stringify(run('live',{})).includes('藏起来的信'));
});

test('S4-1 (CX-034): in the stable core what User marked comes before age; retrieval keeps its five strongest matches and moves up at most two more pinned cards',t=>{
 const {m,db,pin,read}=fixture(t);
 const older=pin('pin.old','早的置顶','较早的置顶设定。'+long(4));db.prepare('UPDATE story_cards SET created_at=? WHERE id=?').run('2026-01-01T00:00:00.000Z',older.id);
 const newer=pin('pin.new','新的置顶','较新的置顶设定。'+long(4));db.prepare('UPDATE story_card_lifecycle SET priority=1 WHERE card_id=?').run(newer.id);
 db.prepare("UPDATE story_card_lifecycle SET salience='lasting' WHERE card_id=?").run(older.id);
 assert.equal(read('随便聊聊','stage4').core[0],newer.id,'core salience and priority outrank an earlier creation time');
 const ordinary=[1,2,3,4,5,6,7,8].map(i=>m.put('main',{kind:'detail',key:'shell.o'+i,title:'海螺记录'+i,body:'关于海螺的普通记录'+i+'。'}));
 const pinnedHits=[1,2,3,4,5,6].map(i=>pin('shell.p'+i,'海螺置顶'+i,'关于海螺的置顶设定'+i+'。'));
 const trace={};const out=m.context('main','海螺',{record:false,policy:'stage4',onTrace:x=>Object.assign(trace,x)});
 const pinnedIds=new Set([older.id,newer.id,...pinnedHits.map(r=>r.id)]),core=new Set(trace.decisions.filter(d=>d.stage==='core'&&d.reason==='included').map(d=>d.id));
 const topPinned=trace.ranked.slice(0,5).filter(x=>pinnedIds.has(x.id)&&!core.has(x.id)).length;
 const retrievedPinned=trace.decisions.filter(d=>d.stage==='retrieval'&&d.reason==='included'&&pinnedIds.has(d.id)).length;
 assert.ok(retrievedPinned<=topPinned+2,'pinned cards beyond the five strongest matches: at most two');
 assert.ok(out.some(o=>ordinary.some(r=>r.id===o.id)),'ordinary matches still arrive');
});

test('S4-4 at a cut: the directory sees only cards written and scenes marked before it; the runner\'s directory mode returns IDs only',async t=>{
 const {store,db,m}=fixture(t);
 const {runCases}=await import('../scripts/memory-runner.mjs');
 const say=text=>{const x=store.begin(undefined,text);store.complete(x.id,'好。','fixture',null);m.recall('main','');return store.get(x.id);};
 const put=(key,title,body)=>{const turn=say(body),src=db.prepare("SELECT id FROM story_sources WHERE turn_id=? AND role='user'").get(turn.id).id;return {card:m.put('main',{kind:'event',key,title,body,evidence:[{source:src,quote:body}]}),turn};};
 const first=put('k.shell','捡到海螺','在沙滩上捡到一只海螺。'),later=put('k.shell2','海螺被摔碎','后来海螺被摔碎了。');
 const cut=(first.turn.seq+1)*10000000;
 const now=m.timeline('main',{query:'海螺'},{directory:true,ids:true}),then=m.timeline('main',{query:'海螺'},{directory:true,ids:true,cut});
 const ids=r=>r.allMatches.flatMap(x=>x.matchedMemoryIds);
 assert.ok(ids(now).includes(later.card.id));assert.ok(!ids(then).includes(later.card.id),'a card written after the cut is not there');assert.ok(ids(then).includes(first.card.id));
 assert.ok(then.allMatches.every(x=>!x.memoryIds.includes(later.card.id)));assert.ok(then.currentPosition<=cut);
 const input={format:'roche-memory-runner-input-v1',cases:[{caseId:'D1',conversation:'main',query:'海螺',context:null,asOf:{turnSeq:first.turn.seq},purpose:'chat',budget:null}]};
 const [on]=(await runCases(store,db,input,{policy:'stage4',mode:'directory'})).results,[off]=(await runCases(store,db,input,{policy:'stage1',mode:'directory'})).results;
 assert.equal(on.status,'ok');assert.ok(on.directory.matches.some(x=>x.matchedMemoryIds.includes(first.card.id)));
 assert.ok(!JSON.stringify(on).includes('海螺'),'IDs only: no titles or text');
 assert.ok(!off.directory.matches.some(x=>x.matchedMemoryIds.length),'without the directory switch only scene titles can match');
});
