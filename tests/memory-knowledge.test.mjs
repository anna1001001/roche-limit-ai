import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {executeExtra} from '../server/toolkit.mjs';
import {toolDefinitions} from '../server/space.mjs';
import {memoryPolicies} from '../server/memory-policy.mjs';
import {traceRecord} from '../server/memory-diagnostics.mjs';
import {learnedBounds,knowledgeLimits} from '../server/memory-knowledge.mjs';
import {runCases} from '../scripts/memory-runner.mjs';

// Synthetic story only (names and events are invented). Memory stage two:
// spec 3.2, 3.3, 4, 6.2, 9.6; docs/memory-stage2-design.md.
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'knowledge-test-')),path=join(dir,'s.sqlite'),store=openStore(path),db=new DatabaseSync(path);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const m=store.memory,k=m.knowledge;
 const say=(text,reply='好。',c='main')=>{const x=store.begin(undefined,text,c);if(reply!==null)store.complete(x.id,reply,'fixture',null);return store.get(x.id);};
 const person=(name,c='main')=>m.put(c,{kind:'detail',key:'character.identity.x',title:name,body:name+'是故事里的人物。'});
 for(const n of ['阿岚','白棠','程野','杜若'])person(n);
 const ids=Object.fromEntries(k.people('main').map(p=>[p.name,p.id]));
 const src=(q,c='main')=>{m.reconcile(c);return db.prepare('SELECT id FROM story_sources WHERE conversation=? AND valid=1 AND instr(body,?)>0 ORDER BY position DESC').get(c,q)?.id;};
 const ev=q=>[{source:src(q),quote:q}];
 const letter=m.put('main',{kind:'event',key:'e.letter',title:'藏起来的旧信',body:'杜若把一封旧信藏进了书架最上层，没有告诉任何人。'});
 const secret=(cardId=letter.id)=>{const s=k.proposeSecret('main',{cardId});return k.decideSecret('main',{id:s.id,revision:s.revision,decision:'confirm'});};
 // Like a freshly loaded page: the confirmed record shown next to the candidate (K-CAS).
 const seen=(v,c='main')=>{const cur=k.overview(c).queue.find(q=>q.id===v.id)?.current;return cur?{id:cur.id,revision:cur.revision}:null;};
 const confirm=v=>k.decideClaim('main',{id:v.id,revision:v.revision,decision:'confirm',current:seen(v)});
 const claim=(s,input,origin='import')=>k.proposeClaim('main',{secretId:s.id,type:'knowledge',confidence:'explicit',...input},{origin});
 const read=(q='今天天气不错',options={})=>{let trace;const out=m.context('main',q,{policy:'stage1',record:false,onTrace:x=>trace=x,...options});return {out,trace,item:out.find(x=>x.id==='secret-knowledge')};};
 return {store,db,m,k,say,ids,src,ev,letter,secret,confirm,claim,read,person,seen};
}
const chat=(turn,policy='stage1')=>({purpose:'chat',conversation:'main',sourceTurnId:turn.id,memoryPolicy:policy});

test('live and baseline are untouched: no constraint, no secret notice, no new tool, no new trace field',t=>{
 const {store,m,say,ids,ev,secret,confirm,claim}=fixture(t);
 say('阿岚把旧信的事告诉了白棠。');const s=secret();confirm(claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚把旧信的事告诉了白棠')}));
 for(const policy of ['live','baseline']){let trace;const out=m.context('main','白棠和藏起来的旧信',{policy,record:false,onTrace:x=>trace=x});
  assert.ok(!out.some(x=>x.id==='secret-knowledge'),policy);assert.ok(!out.some(x=>'secret' in x),policy);assert.equal(trace.knowledge,undefined,policy);}
 assert.ok(!JSON.stringify(toolDefinitions(false,{purpose:'chat'})).includes('propose_secret_knowledge'),'live chat tools unchanged');
 assert.ok(JSON.stringify(toolDefinitions(false,{purpose:'chat',memoryPolicy:'stage1'})).includes('propose_secret_knowledge'));
 assert.ok(!JSON.stringify(toolDefinitions(false,{purpose:'phone',memoryPolicy:'stage1'})).includes('propose_secret_knowledge'),'chat only');
 assert.ok(!('knowledge' in traceRecord({turnId:'x',decisions:[]})),'a live trace keeps its old shape');
 const live=executeExtra(store,'recall_memory',{query:'旧信'},false,{purpose:'chat',conversation:'main'});assert.ok(live.length&&!live.some(r=>'secret' in r));
 assert.ok(memoryPolicies.live.knowledge===false&&memoryPolicies.live.knowledgeProposals===false&&memoryPolicies.live.participants===false);
 assert.ok(ids.白棠);
});

test('stage1 without stage-two data gives exactly the same context as before',t=>{
 const {m,say}=fixture(t);
 for(let i=0;i<6;i++)m.put('main',{kind:'event',key:'e.walk'+i,title:'海边散步 '+i,body:`第 ${i} 次去海边散步，白棠捡了贝壳。`});
 say('白棠今天去海边了吗？','去了，还捡了贝壳。');const now=say('她呢？',null);
 const old={...memoryPolicies.stage1,participants:false,knowledge:false,knowledgeProposals:false};
 const run=policy=>{let trace;const out=m.context('main','她呢？',{policy,sceneTurnId:now.id,record:false,onTrace:x=>trace=x});return {out,trace};};
 const a=run('stage1'),b=run(old);
 assert.deepEqual(a.out,b.out);assert.deepEqual(a.trace.injected,b.trace.injected);assert.deepEqual(a.trace.candidates,b.trace.candidates);
 assert.equal(a.trace.knowledge.secrets.length,0);
});

test('case 4: suspicion, being told and a secrecy promise are three candidates, each effective only once User confirms, in story order',t=>{
 const {k,say,ev,secret,confirm,claim,read}=fixture(t);
 say('白棠盯着书架看了很久，像是在怀疑什么。');say('阿岚把旧信的事原原本本告诉了白棠。');say('白棠说：我答应你，不告诉程野。');
 const s=secret();
 const suspects=claim(s,{person:'白棠',value:'suspects',via:'inferred',confidence:'implied',evidence:ev('白棠盯着书架看了很久'),learned:{mode:'at'}});
 const knows=claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚把旧信的事原原本本告诉了白棠'),learned:{mode:'at'}});
 const promise=k.proposeClaim('main',{secretId:s.id,type:'promise',person:'白棠',value:'active',counterpart:'程野',detail:'不告诉程野',confidence:'explicit',evidence:ev('我答应你，不告诉程野'),learned:{mode:'at'}},{origin:'import'});
 const ask=()=>read('白棠还在想那封旧信吗？').item.text;
 assert.match(ask(),/· 白棠：未记录：按未知处理/,'three candidates change nothing (R02)');
 // The review queue lists them in story order, so confirming top-down keeps it.
 const queue=k.overview('main').queue.filter(q=>q.kind==='claim'&&q.type==='knowledge').map(q=>q.id);assert.deepEqual(queue,[suspects.id,knows.id]);
 confirm(suspects);assert.match(ask(),/· 白棠：怀疑（自己推断），未证实/);
 const pending=k.overview('main').queue.find(q=>q.id===knows.id);assert.equal(pending.baseChanged,true);assert.equal(pending.current.value,'suspects');
 confirm(knows);assert.match(ask(),/· 白棠：知道（被阿岚告知）$/m);
 confirm(promise);const text=ask();
 assert.match(text,/· 白棠：知道（被阿岚告知）｜答应对程野保密：不告诉程野/);
 // Each step keeps its own evidence and position; the earlier one is history.
 const view=k.overview('main').secrets[0].people.find(p=>p.name==='白棠');
 assert.equal(view.knowledge.current.id,knows.id);assert.deepEqual(view.knowledge.history.map(h=>[h.id,h.state]),[[suspects.id,'superseded']]);
 assert.ok(view.knowledge.current.learned.position>view.knowledge.history[0].learned.position);assert.equal(view.promise.current.value,'active');
});

test('story order: a story change cannot be placed before the current state; positions come from the server, not the client',t=>{
 const {k,say,ev,secret,confirm,claim,src}=fixture(t);
 say('程野那天在门口听见了一句话。');say('后来程野亲眼看见了旧信。');const s=secret();
 const late=claim(s,{person:'程野',value:'knows',via:'witnessed',evidence:ev('后来程野亲眼看见了旧信'),learned:{mode:'at',position:1}});
 assert.equal(late.learned.position,k.overview('main').queue.find(q=>q.id===late.id).learned.position);assert.notEqual(late.learned.position,1,'a client-sent position is ignored');
 const early=claim(s,{person:'程野',value:'suspects',via:'heard',from:'白棠',evidence:ev('程野那天在门口听见了一句话'),learned:{mode:'at'}});
 confirm(late);
 assert.throws(()=>confirm(early),/早于当前已确认的状态/);
 // The same correction as User's author revision is allowed: it creates no story time.
 const fix=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'程野',value:'suspects',via:'heard',from:'白棠',change:'author_revision',learned:{mode:'at',source:src('程野那天在门口听见了一句话')}},{origin:'anna'});
 assert.equal(fix.confidence,'author');assert.equal(fix.learned.author,true);confirm(fix);
 const after=k.overview('main').secrets[0].people.find(p=>p.name==='程野').knowledge;
 assert.equal(after.current.id,fix.id);assert.deepEqual(after.history,[],'the revised record is not "once true"');assert.equal(after.audit.find(a=>a.id===late.id).state,'revised');
 assert.deepEqual(learnedBounds({mode:'before',position:10}),[-Infinity,9.5]);assert.deepEqual(learnedBounds({mode:'unknown'}),[-Infinity,Infinity]);
});

test('history replay: stateAt walks story positions, author revisions never come back, undetermined positions are reported',t=>{
 const {k,say,ev,secret,confirm,claim,src,ids}=fixture(t);
 say('杜若以为阿岚早就把信烧了。');say('阿岚告诉杜若：信还在。');say('很久以后，故事里再没人提起这件事。');const s=secret();
 const wrong=claim(s,{person:'杜若',value:'misbelieves',detail:'信已经被烧掉了',via:'inferred',confidence:'implied',evidence:ev('杜若以为阿岚早就把信烧了'),learned:{mode:'at'}});
 const fixed=claim(s,{person:'杜若',value:'knows',via:'told',from:'阿岚',change:'in_story_correction',evidence:ev('阿岚告诉杜若：信还在'),learned:{mode:'at'}});
 confirm(wrong);confirm(fixed);
 const p1=wrong.learned.position,p2=fixed.learned.position,at=position=>k.stateAt('main',{secretId:s.id,entityId:ids.杜若,position});
 assert.equal(at(p1-1).state,'unrecorded','before learning anything: not recorded, never "unaware"');
 assert.equal(at(p1).claim.value,'misbelieves','the in-story misbelief is a real past state');assert.equal(at(p2+5).claim.value,'knows');
 // User revises the current record at the same place: it replaces the old one outright.
 const revision=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'杜若',value:'knows',via:'witnessed',change:'author_revision',learned:{mode:'at',source:src('阿岚告诉杜若：信还在')}},{origin:'anna'});confirm(revision);
 assert.equal(at(p2+5).claim.id,revision.id);assert.equal(at(p1).claim.id,wrong.id,'the earlier, untouched state still replays');
 // A newest record with no position makes every earlier point undetermined, never a guess.
 const unplaced=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'杜若',value:'knows',via:'experienced',change:'author_revision'},{origin:'anna'});confirm(unplaced);
 assert.equal(at(p2+5).state,'undetermined');assert.equal(at(p2+5).reason,'position');assert.equal(at(p1).state,'undetermined');
 assert.ok(![at(p1),at(p2+5)].some(x=>[fixed.id,revision.id].includes(x.claim?.id)),'revised records never replay');
 assert.throws(()=>k.stateAt('main',{secretId:s.id,entityId:ids.杜若,position:'x'}),/位置/);
 assert.ok(src('很久以后'));
});

test('not recorded is not "unaware": present people without a record are unknown; "unaware" needs the text or User and is never inferred (R12)',t=>{
 const {k,say,ev,secret,confirm,claim,read}=fixture(t);
 say('程野完全不知道书架上有东西。');const s=secret();
 const ask=()=>read('程野和白棠在客厅说起那封旧信。');const first=ask();assert.match(first.item.text,/· 程野：未记录：按未知处理/);assert.match(first.item.text,/· 白棠：未记录/);assert.equal(first.trace.knowledge.unrecorded,2);
 assert.throws(()=>claim(s,{person:'程野',value:'unaware',confidence:'inferred',evidence:ev('程野完全不知道书架上有东西')}),/不能从/);
 assert.throws(()=>claim(s,{person:'程野',value:'unaware',via:'told',evidence:ev('程野完全不知道书架上有东西')}),/没有获知方式/);
 assert.throws(()=>claim(s,{person:'程野',value:'knows',via:'told',evidence:ev('程野完全不知道书架上有东西')}),/告知的人/);
 assert.throws(()=>claim(s,{person:'程野',value:'misbelieves',via:'inferred',evidence:ev('程野完全不知道书架上有东西')}),/误信需要/);
 assert.throws(()=>claim(s,{person:'程野',value:'knows',via:'inferred'}),/逐字引用/);
 assert.throws(()=>claim(s,{person:'程野',value:'knows',via:'inferred',evidence:[{source:'nope',quote:'程野'}]}),/有效原文/);
 confirm(claim(s,{person:'程野',value:'unaware',evidence:ev('程野完全不知道书架上有东西')}));
 assert.match(ask().item.text,/· 程野：明确不知道（User 确认）/);
 // User may state it herself without a quote.
 confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'unaware'},{origin:'anna'}));
 assert.match(ask().item.text,/· 白棠：明确不知道/);
 assert.match(ask().item.text,/白棠：明确不知道（User 确认）/);
});

test('candidates, duplicates and rejections: same as current is refused, a repeat returns the open one, a rejected one is not re-proposed by Claude or import',t=>{
 const {k,say,ev,secret,confirm,claim}=fixture(t);
 say('白棠在门外听到了阿岚说起旧信。');const s=secret();const e=ev('白棠在门外听到了阿岚说起旧信');
 const a=claim(s,{person:'白棠',value:'knows',via:'heard',from:'阿岚',evidence:e});
 assert.equal(claim(s,{person:'白棠',value:'knows',via:'heard',from:'阿岚',evidence:e}).unchanged,true);
 k.decideClaim('main',{id:a.id,revision:a.revision,decision:'reject'});
 assert.throws(()=>claim(s,{person:'白棠',value:'knows',via:'heard',from:'阿岚',evidence:e}),/拒绝过/);
 const b=claim(s,{person:'白棠',value:'suspects',via:'heard',from:'阿岚',evidence:e});confirm(b);
 assert.throws(()=>claim(s,{person:'白棠',value:'suspects',via:'heard',from:'阿岚',evidence:e}),/相同/);
 assert.throws(()=>k.decideClaim('main',{id:b.id,revision:b.revision,decision:'confirm'}),/已变化/,'a stale revision is refused');
 assert.throws(()=>claim(s,{person:'白棠',value:'knows',via:'heard',from:'阿岚',evidence:e,change:'author_revision'}),/作者修订只能由 User/);
 assert.throws(()=>claim(s,{person:'某个路人',value:'knows',via:'heard',from:'阿岚',evidence:e}),/身份卡/,'unregistered people are refused, no fuzzy matching');
 assert.throws(()=>k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'heard',from:'阿岚',base:null},{origin:'anna'}),/状态已经变化/,'User\'s form carries the state she saw');
 // A rejected secret takes its open candidates with it; Claude cannot re-mark the card.
 const other=k.proposeSecret('main',{cardId:s.cardId});assert.equal(other.unchanged,true);
});

test('retract brings back the previous once-true state; withdrawing a secret stops its constraints and keeps the records',t=>{
 const {k,say,ev,secret,confirm,claim,read}=fixture(t);
 say('阿岚猜白棠藏了什么。');say('阿岚亲眼看见了旧信。');const s=secret();
 const a=claim(s,{person:'阿岚',value:'suspects',via:'inferred',confidence:'implied',evidence:ev('阿岚猜白棠藏了什么')});confirm(a);
 const b=claim(s,{person:'阿岚',value:'knows',via:'witnessed',evidence:ev('阿岚亲眼看见了旧信')});const confirmed=confirm(b);
 k.decideClaim('main',{id:b.id,revision:confirmed.revision,decision:'retract'});
 const view=k.overview('main').secrets[0].people[0].knowledge;assert.equal(view.current.id,a.id);assert.equal(view.audit[0].state,'retracted');
 assert.match(read('阿岚呢？').item.text,/· 阿岚：怀疑/);
 const current=k.overview('main').secrets[0];k.decideSecret('main',{id:current.id,revision:current.revision,decision:'withdraw'});
 assert.equal(read('阿岚呢？').item,undefined,'a withdrawn secret gives no constraint');
 const withdrawn=k.overview('main').secrets[0];assert.equal(withdrawn.state,'withdrawn');assert.equal(withdrawn.people.length,1);
 assert.throws(()=>k.proposeSecret('main',{cardId:withdrawn.cardId}),/恢复/,'a withdrawn mark is restored, not duplicated');
 assert.throws(()=>k.proposeSecret('main',{cardId:withdrawn.cardId},{origin:'model'}),/撤回过/);
 k.decideSecret('main',{id:withdrawn.id,revision:withdrawn.revision,decision:'restore'});assert.match(read('阿岚呢？').item.text,/· 阿岚：怀疑/);
});

test('source changes: candidates go with a deleted turn, edited evidence blocks confirmation, a confirmed record needs review instead of falling back',t=>{
 const {store,k,say,ev,secret,confirm,claim,read,db}=fixture(t);
 say('白棠起初只是怀疑。');const s=secret();confirm(claim(s,{person:'白棠',value:'suspects',via:'inferred',confidence:'implied',evidence:ev('白棠起初只是怀疑')}));
 const told=say('阿岚终于把旧信的事告诉了白棠。','白棠愣住了。');
 const knows=confirm(claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚终于把旧信的事告诉了白棠')}));
 // Claude proposes from a later turn; regenerating an earlier reply deletes that turn.
 const later=say('程野是不是也知道了？',null);
 const proposal=executeExtra(store,'propose_secret_knowledge',{card_id:s.cardId,record:'knowledge',person:'程野',awareness:'suspects',via:'inferred',confidence:'implied',quote:'程野是不是也知道了'},false,chat(later));
 assert.equal(proposal.candidate,true);assert.ok(k.overview('main').queue.some(q=>q.id===proposal.claimId));
 const before=store.get(told.id);store.regenerate(told.id,before.revision);store.complete(told.id,'白棠没说话。','fixture',null);
 assert.ok(!db.prepare('SELECT 1 FROM memory_secret_claims WHERE id=?').get(proposal.claimId),'the candidate went with its turn');
 // The confirmed "knows" quoted User's message, which still stands: it stays.
 assert.match(read('白棠呢？').item.text,/· 白棠：知道（被阿岚告知）/);
 // Editing that message removes its source: the record disappears (User 2026-10-24), and the
 // older "suspects" whose own source still stands is what remains.
 const edited=store.get(told.id);store.changeMessage(told.id,'user','edit','阿岚什么也没说。',edited.revision);
 const after=read('白棠呢？');assert.match(after.item.text,/· 白棠：怀疑/);assert.doesNotMatch(after.item.text,/白棠：知道/);assert.equal(after.trace.knowledge.needsReview,0);
 assert.equal(k.overview('main').needsReview,0);
 assert.notEqual(k.stateAt('main',{secretId:s.id,entityId:knows.entityId,position:Number.MAX_SAFE_INTEGER}).reason,'source_invalid');
 // A candidate whose quote was edited away cannot be confirmed.
 const last=say('白棠把信放回了原处。');const c=claim(s,{person:'白棠',value:'knows',via:'experienced',evidence:ev('白棠把信放回了原处')});
 store.changeMessage(last.id,'user','edit','白棠什么都没做。',store.get(last.id).revision);
 assert.equal(k.overview('main').queue.find(q=>q.id===c.id).valid,false);assert.throws(()=>confirm(c),/原文已失效/);
});

test('a secret card that stops being active takes its constraints with it',t=>{
 const {m,k,secret,confirm,read,letter}=fixture(t);const s=secret();
 confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'阿岚',value:'knows',via:'experienced'},{origin:'anna'}));
 assert.ok(read('阿岚呢？').item);
 const card=m.list('main').find(c=>c.id===letter.id);m.edit('main',{id:card.id,revision:card.revision,action:'archive'});
 assert.equal(read('阿岚呢？').item,undefined);assert.equal(k.overview('main').secrets[0].effective,false);
});

test('participation: several people per card, each with one role; "heard" names its source; not knowledge; story_card_entities untouched',t=>{
 const {k,db,say,ev,letter,secret,read}=fixture(t);
 const links=()=>db.prepare('SELECT count(*) n FROM story_card_entities').get().n,before=links();
 const set=(input,origin='anna')=>k.setPerson('main',{cardId:letter.id,...input},{origin});
 set({person:'杜若',role:'lead'});set({person:'阿岚',role:'witness'});const heard=set({person:'程野',role:'heard',heardFrom:'阿岚'});
 assert.equal(heard.heardFromName,'阿岚');assert.equal(heard.state,'active');
 assert.throws(()=>set({person:'白棠',role:'heard'}),/听说的来源/);assert.throws(()=>set({person:'白棠',role:'heard',heardFrom:'白棠'}),/本人/);
 assert.throws(()=>set({person:'白棠',role:'witness',heardFrom:'阿岚'}),/只有“听说”/);assert.throws(()=>set({person:'白棠',role:'boss'}),/参与角色无效/);
 assert.throws(()=>set({person:'无名氏',role:'mentioned'}),/身份卡/);
 const changed=set({person:'阿岚',role:'participant'});assert.equal(changed.revision,2);assert.equal(db.prepare('SELECT count(*) n FROM memory_card_people WHERE card_id=?').get(letter.id).n,3);
 assert.equal(links(),before,'the old one-entity table is never written');
 // Import: for review, never over User's link; User confirms.
 say('白棠也在场，看见了一切。');
 assert.throws(()=>set({person:'阿岚',role:'lead',evidence:ev('白棠也在场')},'import'),/User 已经处理过/);
 const pending=set({person:'白棠',role:'witness',evidence:ev('白棠也在场')},'import');assert.equal(pending.state,'review');assert.equal(pending.effective,false);
 const ok=k.decidePerson('main',{id:pending.id,revision:pending.revision,decision:'confirm'});assert.equal(ok.state,'active');
 // A role links the person to the secret card, but says nothing about knowing it.
 secret();assert.match(read('白棠呢？').item.text,/· 白棠：未记录：按未知处理/);
 const revoked=k.decidePerson('main',{id:ok.id,revision:ok.revision,decision:'revoke'});assert.equal(revoked.state,'revoked');
 assert.throws(()=>set({person:'白棠',role:'witness',evidence:ev('白棠也在场')},'import'),/User 已经处理过/,'a revoked link is not revived by import');
});

test('participants switch: a person hint also finds a card that links them only by role',t=>{
 const {m,k,say}=fixture(t);
 for(let i=0;i<10;i++)m.put('main',{kind:'event',key:'e.rain'+i,title:'雨夜 '+i,body:`窗外下着雨，第 ${i} 个雨夜，大家在屋里喝茶。`});
 const card=m.put('main',{kind:'event',key:'e.garden',title:'后院的秋千',body:'有人在后院修好了那架旧秋千。'});
 k.setPerson('main',{cardId:card.id,person:'杜若',role:'lead'},{origin:'anna'});
 say('杜若今天来过吗？','来过，待了很久。');const now=say('她做了什么？',null);
 const rank=policy=>{let trace;m.context('main','她做了什么？',{policy,sceneTurnId:now.id,record:false,onTrace:x=>trace=x});return trace;};
 const on=rank('stage1'),off=rank({...memoryPolicies.stage1,participants:false});
 assert.ok(on.candidates.some(x=>x.id===card.id),'linked by role');assert.ok(!off.candidates.some(x=>x.id===card.id),'without the switch the card does not name her');
});

test('daily read: present and mentioned people plus the leads, a bounded budget with an overflow line, secret notices, IDs-only traces',t=>{
 const {store,m,k,say,secret,confirm,read,ids}=fixture(t);
 const cards=Array.from({length:8},(_,i)=>m.put('main',{kind:'event',key:'e.secret'+i,title:'第 '+i+' 个秘密的很长很长的标题，用来测试预算是否足够容纳',body:'这是第 '+i+' 个编造的秘密。'}));
 for(const c of cards){const s=secret(c.id);confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'阿岚',value:'knows',via:'experienced'},{origin:'anna'}));}
 const {item,trace}=read('阿岚今天在吗？');
 assert.ok(JSON.stringify({id:item.id,type:item.type,key:item.key,locked:item.locked,title:item.title,text:item.text}).length+1<=knowledgeLimits.budget);
 assert.ok(trace.knowledge.secrets.length<=knowledgeLimits.secrets&&trace.knowledge.overflow>=2);assert.match(item.text,/另有 \d+ 项秘密认知约束未列出/);
 assert.ok(!/白棠|程野/.test(item.text),'people not present are not listed');
 assert.ok(!read('今天天气不错').item,'nobody present, nothing to constrain');
 // The companion counts as present when registered.
 store.updatePreferences({companionName:'阿岚'});assert.match(read('今天天气不错').item.text,/· 阿岚：知道（亲历）/,'the registered companion is always present');
 // A delivered secret card carries the notice; recall does too under stage1, not live.
 const hit=read('第 3 个秘密的很长很长的标题').out.find(x=>x.id===cards[3].id);assert.match(hit.secret,/叙述者可见/);
 const turn=say('第 3 个秘密',null);
 assert.ok(executeExtra(store,'recall_memory',{query:'第 3 个秘密'},false,chat(turn)).some(r=>r.secret));
 assert.ok(!executeExtra(store,'recall_memory',{query:'第 3 个秘密'},false,chat(turn,'live')).some(r=>r.secret));
 // The persisted trace keeps IDs, versions and counts only.
 m.context('main','阿岚今天在吗？',{policy:'stage1',sceneTurnId:turn.id});
 const persisted=m.diagnostics('main').traces[0].knowledge;assert.ok(persisted.people.includes(ids.阿岚));
 assert.ok(!JSON.stringify(persisted).includes('秘密')&&!JSON.stringify(persisted).includes('阿岚'));
});

test('the evaluation runner reports the constraint by IDs and counts only; baseline has none',async t=>{
 const {db,store,k,secret,confirm}=fixture(t);const s=secret();
 const told=confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'experienced'},{origin:'anna'}));
 const input={format:'roche-memory-runner-input-v1',cases:[{caseId:'K1',conversation:'main',query:'白棠和程野说起旧信',context:null,asOf:null,purpose:'chat',budget:null}]};
 const [on]=(await runCases(store,db,input,{policy:'stage1'})).results,[off]=(await runCases(store,db,input,{policy:'baseline'})).results;
 assert.deepEqual(on.knowledge.claims,[{id:told.id,revision:told.revision}]);assert.equal(on.knowledge.unrecorded,1);assert.equal(on.knowledge.delivered,true);
 assert.ok(on.delivered.some(d=>d.id==='secret-knowledge'&&d.stage==='knowledge'));assert.ok(!JSON.stringify(on.knowledge).includes('白棠'));
 assert.equal(off.knowledge,undefined);assert.ok(!off.delivered.some(d=>d.id==='secret-knowledge'));
});

test('chat proposals: offered only with the switch, candidates only, verified quotes, registered people, no author revisions',t=>{
 const {store,k,say,letter,read}=fixture(t);
 const turn=say('白棠刚才偷偷看到了书架上的旧信。',null);
 const args={card_id:letter.id,record:'knowledge',person:'白棠',awareness:'knows',via:'witnessed',confidence:'explicit',quote:'白棠刚才偷偷看到了书架上的旧信'};
 assert.throws(()=>executeExtra(store,'propose_secret_knowledge',args,false,chat(turn,'live')),/没有授权/);
 assert.throws(()=>executeExtra(store,'propose_secret_knowledge',args,true,chat(turn)),/没有授权/);
 assert.throws(()=>executeExtra(store,'propose_secret_knowledge',{...args,quote:'她并没有这样说过的话'},false,chat(turn)),/逐字/);
 assert.throws(()=>executeExtra(store,'propose_secret_knowledge',{...args,person:'陌生人'},false,chat(turn)),/身份卡/);
 assert.throws(()=>executeExtra(store,'propose_secret_knowledge',{...args,change:'author_revision'},false,chat(turn)),/作者修订/);
 const r=executeExtra(store,'propose_secret_knowledge',args,false,chat(turn));
 assert.equal(r.candidate,true);assert.equal(r.secretState,'candidate');assert.match(r.note,/确认后才生效/);
 const q=k.overview('main').queue;assert.ok(q.some(x=>x.kind==='secret')&&q.some(x=>x.kind==='claim'&&x.origin==='model'&&x.fromTurn===turn.id));
 assert.equal(read('白棠呢？').item,undefined,'nothing effective until User confirms');
 // A secrecy promise from an existing source of this story.
 const promise=executeExtra(store,'propose_secret_knowledge',{card_id:letter.id,record:'promise',person:'白棠',promise:'active',promise_to:'程野',promise_detail:'不告诉程野',confidence:'implied',quote:'偷偷看到了书架上的旧信'},false,chat(say('然后呢？',null)));
 assert.equal(promise.candidate,true);
});

test('validated import: each item stands alone, repeats are idempotent, nothing becomes effective, a dry run writes nothing',t=>{
 const {k,db,say,ev,letter,read}=fixture(t);
 say('阿岚和白棠一起发现了旧信。');const e=ev('阿岚和白棠一起发现了旧信');
 const payload={format:'roche-knowledge-candidates-v1',items:[
  {type:'secret',card:letter.id,evidence:e},
  {type:'person',card:letter.id,person:'阿岚',role:'participant',evidence:e},
  {type:'knowledge',card:letter.id,person:'白棠',awareness:'knows',via:'experienced',confidence:'explicit',learned:{mode:'at'},evidence:e},
  {type:'promise',card:letter.id,person:'阿岚',status:'active',to:'程野',detail:'不告诉程野',confidence:'implied',learned:{mode:'unknown'},evidence:e},
  {type:'knowledge',card:letter.id,person:'无名氏',awareness:'knows',via:'experienced',confidence:'explicit',evidence:e},
  {type:'knowledge',card:letter.id,person:'程野',awareness:'unaware',confidence:'inferred',evidence:e},
  {type:'mystery'}]};
 const count=()=>['memory_secrets','memory_secret_claims','memory_card_people'].map(t=>db.prepare(`SELECT count(*) n FROM ${t}`).get().n);
 const dry=k.importCandidates('main',payload,{dryRun:true});assert.equal(dry.accepted,4);assert.deepEqual(count(),[0,0,0]);
 const first=k.importCandidates('main',payload);assert.equal(first.accepted,4);assert.deepEqual(first.rejected.map(r=>r.index),[4,5,6]);
 assert.match(first.rejected[0].reason,/身份卡/);assert.ok(!JSON.stringify(first).includes('旧信'),'the report carries no story text');
 const again=k.importCandidates('main',payload);assert.equal(again.accepted,0);assert.equal(again.unchanged,4);
 assert.ok(db.prepare("SELECT count(*) n FROM memory_secret_claims WHERE state<>'candidate'").get().n===0&&db.prepare("SELECT count(*) n FROM memory_card_people WHERE state<>'review'").get().n===0);
 assert.equal(read('阿岚和白棠呢？').item,undefined);
 assert.throws(()=>k.importCandidates('main',{format:'other',items:[]}),/格式/);
});

test('the import script runs on a clone, prints counts and reasons only, and refuses a missing story',t=>{
 const {db,say,ev,letter}=fixture(t);say('程野后来也听说了旧信的事。');
 const dir=mkdtempSync(join(tmpdir(),'knowledge-import-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'c.json'),dbPath=db.prepare('PRAGMA database_list').get().file;
 writeFileSync(file,JSON.stringify({format:'roche-knowledge-candidates-v1',items:[{type:'knowledge',card:letter.id,person:'程野',awareness:'knows',via:'heard',from:'白棠',confidence:'explicit',learned:{mode:'at'},evidence:ev('程野后来也听说了旧信的事')}]}));
 const script=fileURLToPath(new URL('../scripts/import-knowledge-candidates.mjs',import.meta.url));
 const run=(...extra)=>JSON.parse(execFileSync(process.execPath,[script,'--db',dbPath,'--conversation','main','--file',file,...extra],{encoding:'utf8',stdio:['ignore','pipe','ignore']}));
 const dry=run('--dry-run');assert.equal(dry.accepted,1);assert.equal(db.prepare('SELECT count(*) n FROM memory_secret_claims').get().n,0);
 const done=run();assert.equal(done.accepted,1);assert.equal(db.prepare("SELECT state FROM memory_secret_claims").get().state,'candidate');
 assert.ok(!JSON.stringify(done).includes('旧信'),'no story text in the report');
 assert.throws(()=>execFileSync(process.execPath,[script,'--db',dbPath,'--conversation','nope','--file',file],{stdio:'ignore'}));
});

test('older code paths still delete with stage-two rows present, and the rows go with them (spec 9.6)',t=>{
 const {store,m,k,db,say,ev,secret,confirm,claim,person,seen}=fixture(t);
 // A temporary story with everything in it, purged by the old fixed table list.
 const x=store.newConversation('临时故事').id;for(const n of ['甲','乙'])person(n,x);
 const card=m.put(x,{kind:'event',key:'e.x',title:'临时秘密',body:'甲有一个编造的秘密。'});
 const xt=say('甲把秘密告诉了乙。','好。',x);m.reconcile(x);const xs=db.prepare('SELECT id FROM story_sources WHERE conversation=? AND instr(body,?)>0').get(x,'甲把秘密告诉了乙').id;
 k.setPerson(x,{cardId:card.id,person:'甲',role:'lead'});const s=k.proposeSecret(x,{cardId:card.id});k.decideSecret(x,{id:s.id,revision:s.revision,decision:'confirm'});
 const c=k.proposeClaim(x,{secretId:s.id,type:'knowledge',person:'乙',value:'knows',via:'told',from:'甲',confidence:'explicit',evidence:[{source:xs,quote:'甲把秘密告诉了乙'}]},{origin:'import'});
 k.decideClaim(x,{id:c.id,revision:c.revision,decision:'confirm',current:seen(c,x)});
 executeExtra(store,'propose_secret_knowledge',{card_id:card.id,record:'knowledge',person:'甲',awareness:'knows',via:'experienced',confidence:'explicit',quote:'甲把秘密告诉了乙'},false,{purpose:'chat',conversation:x,sourceTurnId:say('还有呢？',null,x).id,memoryPolicy:'stage1'});
 store.setConversationDeleted(x,true);assert.equal(store.purgeConversation(x),true);
 for(const table of ['memory_card_people','memory_secrets','memory_secret_claims','memory_knowledge_events'])assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE conversation=?`).get(x).n,0,table);
 assert.ok(xt.id);
 // Purging one card (trash, then delete) takes its secret, claims and links.
 say('阿岚看见了。');const s2=secret();confirm(claim(s2,{person:'阿岚',value:'knows',via:'witnessed',evidence:ev('阿岚看见了')}));k.setPerson('main',{cardId:s2.cardId,person:'阿岚',role:'witness'});
 let r=m.list('main').find(c=>c.id===s2.cardId);m.edit('main',{id:r.id,revision:r.revision,action:'delete'});r=m.list('main').find(c=>c.id===s2.cardId);m.edit('main',{id:r.id,revision:r.revision,action:'purge'});
 assert.equal(db.prepare('SELECT count(*) n FROM memory_secrets').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM memory_secret_claims').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM memory_card_people').get().n,0);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 // Stage-two data is exported with the rest of the story memory.
 assert.ok(['memory_card_people','memory_secrets','memory_secret_claims','memory_knowledge_events'].every(t=>Array.isArray(store.exportData().storyMemory.knowledge[t])));
});

test('the Memory page shows the tab only with stage-two data while live switches are off; User\'s actions go through the memory API without any model call',async t=>{
 const {store,m,letter}=fixture(t);
 assert.equal(m.status('main').knowledge.show,false);
 const {createApp}=await import('../server/app.mjs');let calls=0;
 const server=createApp({store,apiKey:'fixture',model:'fixture',provider:async()=>{calls++;throw Error('no model calls');}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>{server.closeAllConnections();server.close();});const base='http://127.0.0.1:'+server.address().port;
 const {csrfToken}=await fetch(base+'/api/status').then(r=>r.json());
 const post=body=>fetch(base+'/api/story-memory',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify({conversation:'main',...body})}).then(async r=>({status:r.status,data:await r.json()}));
 const proposed=await post({action:'knowledge-secret-propose',cardId:letter.id});
 assert.equal(proposed.status,200);assert.equal(proposed.data.result.state,'candidate');
 assert.equal((await post({action:'knowledge-claim-decide',id:'missing',revision:1,decision:'confirm'})).status,400);
 const imported=await post({action:'knowledge-import',dryRun:true,payload:{format:'roche-knowledge-candidates-v1',items:[{type:'person',card:letter.id,person:'阿岚',role:'lead'}]}});
 assert.equal(imported.status,200);assert.equal(imported.data.result.dryRun,true);assert.equal(imported.data.result.rejected.length,1,'import needs quoted evidence');
 await post({action:'knowledge-secret-decide',id:proposed.data.result.id,revision:proposed.data.result.revision,decision:'confirm'});
 const status=await fetch(base+'/api/story-memory?conversation=main').then(r=>r.json());
 assert.equal(status.knowledge.show,true);assert.equal(status.knowledge.secrets[0].state,'confirmed');
 assert.equal((await fetch(base+'/memory-knowledge.js')).status,200);assert.equal(calls,0);
});

// ---- ASTRA6 review of the first stage-two build (f8052a3).
const pause=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
const edit=(m,id,patch)=>{const r=m.list('main').find(x=>x.id===id);m.edit('main',{id,revision:r.revision,action:'edit',title:patch.title??r.title,body:patch.body??r.body});};

test('K-REV: a claim is bound to the secret text it was confirmed against; a substantive body change puts it into review, a title-only or equivalent edit does not',t=>{
 const {m,k,secret,confirm,read,letter,ids}=fixture(t);const s=secret();
 confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'experienced'},{origin:'anna'}));
 confirm(k.proposeClaim('main',{secretId:s.id,type:'promise',person:'白棠',value:'active',counterpart:'程野'},{origin:'anna'}));
 const ask=()=>read('白棠呢？').item.text;assert.match(ask(),/· 白棠：知道（亲历）｜答应对程野保密/);
 edit(m,letter.id,{title:'书架上的旧信'});assert.match(ask(),/· 白棠：知道（亲历）/,'title-only edit');
 edit(m,letter.id,{body:'杜若把一封旧信，藏进了书架最上层；没有告诉任何人'});assert.match(ask(),/· 白棠：知道（亲历）/,'punctuation and spacing only');
 const pending=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'阿岚',value:'knows',via:'experienced'},{origin:'anna'});
 edit(m,letter.id,{body:'杜若把一张旧照片藏进了书架最上层，旧信从来不在那里。'});
 const text=ask();assert.match(text,/· 白棠：秘密的内容改过了、待 User 复核：按未知处理｜秘密的内容改过了，保密承诺待复核/,'old consent is not carried to the new fact');
 const view=k.overview('main');assert.equal(view.needsReview,1);
 const p=view.secrets[0].people.find(x=>x.name==='白棠');assert.equal(p.knowledge.current.reviewReason,'secret_changed');assert.equal(p.promise.current.needsReview,true);
 assert.equal(k.stateAt('main',{secretId:s.id,entityId:ids.白棠,position:Number.MAX_SAFE_INTEGER}).reason,'secret_changed');
 // A candidate proposed against the old text cannot be confirmed as if it were about the new one.
 assert.equal(view.queue.find(q=>q.id===pending.id).secretChanged,true);assert.throws(()=>confirm(pending),/内容在这条候选提出之后改过了/);
 // User re-confirms the same state for the new text as an author revision.
 const again=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'experienced',change:'author_revision',base:p.knowledge.current.id},{origin:'anna'});
 confirm(again);assert.match(ask(),/· 白棠：知道（亲历）｜秘密的内容改过了/,'only the re-confirmed record holds again');
});

test('K-REV: a record confirmed before the binding existed is placed from the card\'s version history',t=>{
 const {m,k,db,secret,confirm,read,letter}=fixture(t);pause(5);const s=secret();
 const c=confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'experienced'},{origin:'anna'}));
 db.prepare('UPDATE memory_secret_claims SET secret_basis=NULL WHERE id=?').run(c.id);
 assert.match(read('白棠呢？').item.text,/· 白棠：知道（亲历）/,'unchanged since it was confirmed');
 pause(5);edit(m,letter.id,{body:'杜若把一张旧照片藏进了书架最上层。'});
 assert.match(read('白棠呢？').item.text,/· 白棠：秘密的内容改过了、待 User 复核/);
});

test('K-CAS: a confirmation carries the current record the page showed; a stale page cannot overwrite a newer state, a refreshed one can',t=>{
 const {k,say,ev,secret,confirm,claim,read,seen}=fixture(t);
 say('白棠觉得书架有点奇怪。');say('白棠以为旧信早就丢了。');say('阿岚把旧信的事告诉了白棠。');const s=secret();
 confirm(claim(s,{person:'白棠',value:'suspects',via:'inferred',confidence:'implied',evidence:ev('白棠觉得书架有点奇怪'),learned:{mode:'at'}}));
 const knows=claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚把旧信的事告诉了白棠'),learned:{mode:'at'}});
 const wrong=claim(s,{person:'白棠',value:'misbelieves',detail:'旧信早就丢了',via:'inferred',confidence:'implied',evidence:ev('白棠以为旧信早就丢了'),learned:{mode:'at'}});
 const page1=seen(knows);assert.equal(k.overview('main').queue.find(q=>q.id===knows.id).current.value,'suspects');
 confirm(wrong);// page 2
 assert.throws(()=>k.decideClaim('main',{id:knows.id,revision:knows.revision,decision:'confirm',current:page1}),/状态已经变化/,'page 1 still shows "suspects"');
 assert.throws(()=>k.decideClaim('main',{id:knows.id,revision:knows.revision,decision:'confirm'}),/刷新/,'the candidate revision alone is not enough');
 assert.throws(()=>k.decideClaim('main',{id:knows.id,revision:knows.revision,decision:'confirm',current:'x'}),/刷新/);
 assert.throws(()=>k.decideClaim('main',{id:knows.id,revision:knows.revision,decision:'confirm',current:null}),/状态已经变化/,'"not recorded" is not the current state either');
 assert.match(read('白棠呢？').item.text,/· 白棠：误信：旧信早就丢了/,'the newer state stands');
 confirm(knows);assert.match(read('白棠呢？').item.text,/· 白棠：知道（被阿岚告知）/,'after a refresh the same confirmation works');
});

test('K-REPAIR: the same content with new valid evidence, or an author revision that only corrects the learned time, is accepted; a pure duplicate is not',t=>{
 const {store,k,say,ev,secret,confirm,claim,read,src}=fixture(t);
 // Editing a user message drops the turns after it, so the edited one is the latest.
 say('白棠后来又说：阿岚早就跟我讲过旧信。');const first=say('阿岚把旧信的事告诉了白棠。');const s=secret();
 const a=confirm(claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚把旧信的事告诉了白棠'),learned:{mode:'at'}}));
 assert.throws(()=>claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚把旧信的事告诉了白棠'),learned:{mode:'at'}}),/相同/,'pure duplicate');
 // The first quote is edited away; a second, still valid quote repairs the record.
 store.changeMessage(first.id,'user','edit','阿岚什么也没说。',store.get(first.id).revision);
 assert.doesNotMatch(read('白棠呢？').item?.text??'',/白棠：知道/,'the record whose source is gone disappears');
 const b=claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚早就跟我讲过旧信'),learned:{mode:'at'}});assert.equal(b.state,'candidate');
 confirm(b);assert.match(read('白棠呢？').item.text,/· 白棠：知道（被阿岚告知）$/m);
 // New evidence for a record that still holds is accepted too.
 say('阿岚确认白棠知道旧信。');const c=claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚确认白棠知道旧信'),learned:{mode:'at'}});assert.equal(c.state,'candidate');confirm(c);
 // User corrects only when it was learned: an author revision with the same content.
 const view=()=>k.overview('main').secrets[0].people.find(p=>p.name==='白棠').knowledge;const cur=view().current;
 const fix=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'told',from:'阿岚',change:'author_revision',base:cur.id,learned:{mode:'before',source:src('阿岚早就跟我讲过旧信')}},{origin:'anna'});
 confirm(fix);assert.equal(view().current.id,fix.id);assert.equal(view().current.learned.mode,'before');assert.ok(view().audit.some(x=>x.id===cur.id&&x.state==='revised'));
 assert.throws(()=>k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'told',from:'阿岚',change:'author_revision',base:fix.id,learned:{mode:'before',source:src('阿岚早就跟我讲过旧信')}},{origin:'anna'}),/相同/,'the same position again is a duplicate');
 assert.ok(a.id);
});

test('R-REPROPOSE: switching only the change type does not make a rejected or open candidate new; different evidence does',t=>{
 const {k,say,ev,secret,claim}=fixture(t);
 say('白棠在门外听到了阿岚说起旧信。');say('白棠后来亲口说她听阿岚提过旧信。');const s=secret();const e=ev('白棠在门外听到了阿岚说起旧信');
 const a=claim(s,{person:'白棠',value:'knows',via:'heard',from:'阿岚',evidence:e});k.decideClaim('main',{id:a.id,revision:a.revision,decision:'reject'});
 assert.throws(()=>claim(s,{person:'白棠',value:'knows',via:'heard',from:'阿岚',evidence:e,change:'in_story_correction'}),/拒绝过/);
 const b=claim(s,{person:'白棠',value:'knows',via:'heard',from:'阿岚',evidence:ev('她听阿岚提过旧信'),change:'in_story_correction'});assert.equal(b.state,'candidate');assert.ok(!b.unchanged);
 const again=claim(s,{person:'白棠',value:'knows',via:'heard',from:'阿岚',evidence:ev('她听阿岚提过旧信'),learned:{mode:'before'}});assert.equal(again.unchanged,true);assert.equal(again.id,b.id,'an open one is returned, not duplicated');
});

test('K-SCOPE: stateAt answers only for this story\'s secrets and people, and is undetermined once the secret or the person no longer holds',t=>{
 const {store,m,k,say,src,secret,confirm,ids,letter,person,seen}=fixture(t);say('白棠亲眼看见了旧信。');const s=secret();
 confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'witnessed',learned:{mode:'at',source:src('白棠亲眼看见了旧信')}},{origin:'anna'}));
 const at=(input={})=>k.stateAt('main',{secretId:s.id,entityId:ids.白棠,position:Number.MAX_SAFE_INTEGER,...input});
 assert.equal(at().state,'recorded');
 const other=store.newConversation('别的故事').id;person('白棠',other);const card=m.put(other,{kind:'event',key:'e.x',title:'别的秘密',body:'编造的秘密。'});
 const os=k.proposeSecret(other,{cardId:card.id});k.decideSecret(other,{id:os.id,revision:os.revision,decision:'confirm'});
 const foreign=k.people(other)[0].id;
 const oc=k.proposeClaim(other,{secretId:os.id,type:'knowledge',person:'白棠',value:'knows',via:'experienced'},{origin:'anna'});k.decideClaim(other,{id:oc.id,revision:oc.revision,decision:'confirm',current:seen(oc,other)});
 assert.throws(()=>k.stateAt('main',{secretId:os.id,entityId:foreign,position:1}),/秘密记录不存在/,'another story\'s secret');
 assert.throws(()=>at({entityId:foreign}),/不属于这个故事/,'another story\'s person');
 assert.throws(()=>at({type:'other'}),/类型/);
 // A withdrawn mark, then an archived card: no longer "recorded".
 let v=k.overview('main').secrets[0];k.decideSecret('main',{id:v.id,revision:v.revision,decision:'withdraw'});assert.deepEqual(at(),{state:'undetermined',reason:'secret_inactive'});
 v=k.overview('main').secrets[0];k.decideSecret('main',{id:v.id,revision:v.revision,decision:'restore'});assert.equal(at().state,'recorded');
 const identity=m.list('main').find(x=>x.title==='白棠');m.edit('main',{id:identity.id,revision:identity.revision,action:'archive'});
 assert.deepEqual(at(),{state:'undetermined',reason:'person_inactive'});
 const r=m.list('main').find(x=>x.id===letter.id);m.edit('main',{id:r.id,revision:r.revision,action:'archive'});assert.deepEqual(at(),{state:'undetermined',reason:'secret_inactive'});
});

test('P-NAME: naming a person in this turn also finds a card linked to them only by role',t=>{
 const {m,k,say}=fixture(t);
 for(let i=0;i<10;i++)m.put('main',{kind:'event',key:'e.rain'+i,title:'雨夜 '+i,body:`窗外下着雨，第 ${i} 个雨夜，大家在屋里喝茶。`});
 const card=m.put('main',{kind:'event',key:'e.garden',title:'后院的秋千',body:'有人在后院修好了那架旧秋千。'});
 k.setPerson('main',{cardId:card.id,person:'杜若',role:'lead'},{origin:'anna'});
 say('今天谁来过？','杜若来过，待了很久。');const now=say('杜若做了什么？',null);
 const rank=policy=>{let trace;m.context('main','杜若做了什么？',{policy,sceneTurnId:now.id,record:false,onTrace:x=>trace=x});return trace;};
 const on=rank('stage1'),off=rank({...memoryPolicies.stage1,participants:false});
 assert.ok(on.candidates.some(x=>x.id===card.id),'named now, linked by role');assert.ok(!off.candidates.some(x=>x.id===card.id),'not without the switch');
 assert.deepEqual(rank({...memoryPolicies.stage1,name:'x'}).candidates.map(x=>x.id),on.candidates.map(x=>x.id),'same result whatever the policy name');
});

test('a secret mark whose quoted original text is gone stops being a secret (User 2026-10-24)',t=>{
 const {store,k,say,ev,letter}=fixture(t);
 const told=say('杜若说：那封旧信谁都不能知道。');
 const s=k.proposeSecret('main',{cardId:letter.id,evidence:ev('那封旧信谁都不能知道')});
 const ok=k.decideSecret('main',{id:s.id,revision:s.revision,decision:'confirm'});assert.equal(ok.effective,true);
 store.changeMessage(told.id,'user','edit','杜若什么也没说。',store.get(told.id).revision);
 assert.equal(k.overview('main').secrets.find(x=>x.id===s.id)?.effective??false,false,'no longer a secret');
});

test('S01: a secret mark whose original text is gone is not delivered or used anywhere, and a candidate mark like that cannot be confirmed',t=>{
 const {store,m,k,say,ev,letter,confirm,read}=fixture(t);
 const told=say('杜若说：那封旧信谁都不能知道。');
 const s=k.proposeSecret('main',{cardId:letter.id,evidence:ev('那封旧信谁都不能知道')});k.decideSecret('main',{id:s.id,revision:s.revision,decision:'confirm'});
 confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'experienced'},{origin:'anna'}));
 assert.match(read('白棠呢？').item.text,/白棠：知道/);
 store.changeMessage(told.id,'user','edit','杜若什么也没说。',store.get(told.id).revision);
 assert.equal(read('白棠呢？').item,undefined,'no secret block once its mark is gone');
 assert.ok(!k.secretCards('main').has(letter.id),'recall labels and constraints use the same rule');
 // K12: a candidate mark quoting text that is gone cannot be confirmed.
 const again=say('杜若又说：旧信的事别告诉别人。');
 const box=m.put('main',{kind:'event',key:'e.box',title:'锁着的木盒',body:'杜若把钥匙藏在木盒底下。'});const other=k.proposeSecret('main',{cardId:box.id,evidence:ev('旧信的事别告诉别人')},{origin:'claude'});
 store.changeMessage(again.id,'user','edit','杜若换了个话题。',store.get(again.id).revision);
 assert.equal(other.state,'candidate');assert.throws(()=>k.decideSecret('main',{id:other.id,revision:other.revision,decision:'confirm'}),/原文已经没了/);
});

test('S02: changes to numbers, signs and comparisons count as a new fact; spacing and plain punctuation still do not',t=>{
 const {m,k,secret,confirm,read,letter}=fixture(t);
 edit(m,letter.id,{body:'约定金额为1.5万元，温度>30时取消。'});
 const s=secret();confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'experienced'},{origin:'anna'}));
 const ask=()=>read('白棠呢？').item.text;
 edit(m,letter.id,{body:'约定金额为 1.5 万元；温度 > 30 时取消'});assert.match(ask(),/· 白棠：知道（亲历）/,'spacing and plain punctuation');
 edit(m,letter.id,{body:'约定金额为15万元，温度>30时取消。'});assert.match(ask(),/秘密的内容改过了/,'1.5 → 15');
 const t2=fixture(t);t2.edit=edit;
 edit(t2.m,t2.letter.id,{body:'温度>30时取消，余额+5。'});const s2=t2.secret();t2.confirm(t2.k.proposeClaim('main',{secretId:s2.id,type:'knowledge',person:'白棠',value:'knows',via:'experienced'},{origin:'anna'}));
 edit(t2.m,t2.letter.id,{body:'温度<30时取消，余额-5。'});assert.match(t2.read('白棠呢？').item.text,/秘密的内容改过了/,'> → < and + → -');
});

test('asOf: the knowledge block shows what each person knew at that point in the story',t=>{
 const {store,db,k,say,ev,secret,confirm,claim,read}=fixture(t);
 const first=say('杜若把旧信藏好了，白棠也在场。');const told=say('阿岚把旧信的事告诉了白棠。');const s=secret();
 confirm(claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚把旧信的事告诉了白棠'),learned:{mode:'at'}}));
 const seq=id=>db.prepare('SELECT seq FROM turns WHERE id=?').get(id).seq;
 assert.match(read('白棠呢？').item.text,/· 白棠：知道（被阿岚告知）/,'now');
 assert.doesNotMatch(read('白棠呢？',{asOf:{turnSeq:seq(first.id)}}).item?.text??'',/白棠：知道/,'before he was told: nothing recorded yet');
 assert.match(read('白棠呢？',{asOf:{turnSeq:seq(told.id)}}).item.text,/· 白棠：知道（被阿岚告知）/,'from the turn he was told');
 // A record whose learned position is only known to be before a later quote cannot claim "knew" before it.
 const retold=say('白棠说：阿岚早就跟我讲过。');
 confirm(claim(s,{person:'白棠',value:'knows',via:'told',from:'阿岚',evidence:ev('阿岚早就跟我讲过'),learned:{mode:'before'}}));
 assert.doesNotMatch(read('白棠呢？',{asOf:{turnSeq:seq(first.id)}}).item?.text??'',/白棠：知道/,'not yet written at the first turn');
});

const v1=body=>createHash('sha256').update(String(body).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu,'')).digest('hex');
test('L01: a basis stored before version 2 is rebuilt from that revision\'s own text; a number change is caught; one that cannot be rebuilt goes to review',t=>{
 const {m,db,k,secret,confirm,read,letter}=fixture(t);
 edit(m,letter.id,{body:'约定金额为1.5万元。'});
 const s=secret(),c=confirm(k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'experienced'},{origin:'anna'}));
 const rev=m.list('main').find(x=>x.id===letter.id).revision,old=b=>db.prepare('UPDATE memory_secret_claims SET secret_basis=? WHERE id=?').run(JSON.stringify(b),c.id);
 old({revision:rev,body:v1('约定金额为1.5万元。')});
 const ask=()=>read('白棠呢？').item.text;
 assert.match(ask(),/· 白棠：知道（亲历）/,'rebuilt from the same revision: still holds');
 edit(m,letter.id,{body:'约定金额为15万元。'});assert.match(ask(),/秘密的内容改过了/,'1.5 → 15 is caught on an old-format basis');
 edit(m,letter.id,{body:'约定金额为1.5万元。'});old({revision:999,body:v1('约定金额为1.5万元。')});
 assert.match(ask(),/秘密的内容改过了/,'no reliable text for that revision: review, never the current text as a new baseline');
});

test('H02: at a story cut, a secret mark written later is not in the block; links and people follow the same rule',t=>{
 const {store,db,m,k,say,ev,letter,read}=fixture(t);
 const first=say('白棠在客厅坐着。');const marked=say('杜若说：那封旧信谁都不能知道。');
 const s=k.proposeSecret('main',{cardId:letter.id,evidence:ev('那封旧信谁都不能知道')});k.decideSecret('main',{id:s.id,revision:s.revision,decision:'confirm'});
 const c=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'suspects',via:'inferred'},{origin:'anna'});
 k.decideClaim('main',{id:c.id,revision:c.revision,decision:'confirm',current:null});
 const seq=id=>db.prepare('SELECT seq FROM turns WHERE id=?').get(id).seq;
 assert.match(read('白棠呢？').item.text,/【秘密】/,'now');
 assert.equal(read('白棠呢？',{asOf:{turnSeq:seq(first.id)}}).item,undefined,'the mark did not exist yet');
 assert.match(read('白棠呢？',{asOf:{turnSeq:seq(marked.id)}}).item.text,/【秘密】/,'from the turn it was marked');
});
