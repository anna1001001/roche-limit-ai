import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {executeExtra} from '../server/toolkit.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Synthetic story only. Spec 3.1, ASTRA alias contract (CC007 §5), User's
// decision 2026-10-24: aliases from her own words take effect at once.
function fixture(t){
 const store=openStore(':memory:');t.after(()=>store.close());
 const put=(title,body,extra={})=>store.memory.put('main',{kind:'event',key:'k.'+title,title,body,...extra});
 for(let i=0;i<8;i++)put('客厅 '+i,`客厅里第 ${i} 盏灯坏了。`);
 const gift=put('生日礼物','A 把一台索尼游戏机当作生日礼物送给 User。');
 const say=(text,reply='好。')=>{const t=store.begin(undefined,text);store.complete(t.id,reply,'fixture',null);return store.get(t.id);};
 const record=(turn,terms,quote=turn.user_text)=>store.memory.aliases.record('main',{terms,quote},turn);
 const ranked=(q,policy='live',options={})=>{let trace;store.memory.context('main',q,{record:false,policy,...options,onTrace:x=>trace=x});return {trace,ids:trace.candidates.map(x=>x.id)};};
 return {store,put,say,record,ranked,gift};
}
const ps5=[{term:'PS5',tier:'explicit'},{term:'索尼游戏机',tier:'strong'},{term:'游戏机',tier:'weak'}];

test('an alias User stated expands her words one hop: "PS5" finds the 索尼游戏机 card (live and stage1, not baseline)',t=>{
 const {say,record,ranked,gift}=fixture(t);
 const turn=say('对了，PS5 就是那台索尼游戏机，游戏机都放客厅。');
 const saved=record(turn,ps5,'PS5 就是那台索尼游戏机');assert.equal(saved.state,'active');
 for(const policy of ['live','stage1']){const {trace,ids}=ranked('PS5 还在吗？',policy);assert.equal(ids[0],gift.id,policy);assert.deepEqual(trace.aliases.groups,[saved.id]);}
 assert.ok(!ranked('PS5 还在吗？','baseline').ids.includes(gift.id),'baseline has no aliases');
});

test('guards: verbatim quote from her current message, every term in the quote, at least one explicit term',t=>{
 const {say,record}=fixture(t);const turn=say('PS5 就是那台索尼游戏机');
 assert.throws(()=>record(turn,ps5.slice(0,2),'PS5 就是索尼的游戏机'),/逐字/);
 assert.throws(()=>record(turn,[{term:'PS5',tier:'explicit'},{term:'PlayStation 5',tier:'explicit'}]),/必须出现/);
 assert.throws(()=>record(turn,[{term:'索尼游戏机',tier:'strong'},{term:'游戏机',tier:'weak'}]),/明确别名/);
 assert.throws(()=>record(turn,[{term:'PS5',tier:'explicit'}]),/2 到 6/);
});

test('weak terms never trigger or expand; PS5 does not match PS50',t=>{
 const {say,record,ranked}=fixture(t);
 record(say('PS5 就是那台索尼游戏机，也是游戏机'),ps5);
 assert.deepEqual(ranked('那台游戏机呢？').trace.aliases.groups,[],'weak alone does not trigger');
 assert.deepEqual(ranked('PS50 是什么？').trace.aliases.groups,[],'no match inside a longer model name');
 const expanded=ranked('PS5 呢？');assert.equal(expanded.trace.aliases.groups.length,1);
});

test('a description shared by two aliases stays ambiguous unless the scene names one of them; expansion is one hop',t=>{
 const {store,say,record,ranked}=fixture(t);
 record(say('PS5 就是那台索尼游戏机'),ps5.slice(0,2));
 const ps4=record(say('PS4 也是索尼游戏机'),[{term:'PS4',tier:'explicit'},{term:'索尼游戏机',tier:'strong'}]);
 const vague=ranked('索尼游戏机还在吗？');assert.deepEqual(vague.trace.aliases.groups,[]);assert.equal(vague.trace.aliases.ambiguous,1);
 say('我们昨晚用 PS4 打了一局','嗯，PS4 有点旧了。');const now=store.begin(undefined,'索尼游戏机还在吗？');
 assert.deepEqual(ranked('索尼游戏机还在吗？','live',{sceneTurnId:now.id}).trace.aliases.groups,[ps4.id],'recent turns name PS4');
 // One hop: "PS5" brings in 索尼游戏机, never PS4 through it.
 const hop=store.memory.aliases.expand('main','PS5 呢？');assert.deepEqual(hop.groups.flatMap(g=>g.terms.map(x=>x.term)),['索尼游戏机']);
});

test('revoking stops it; repeating it cannot revive it; restoring brings it back',t=>{
 const {store,say,record,ranked}=fixture(t);
 const saved=record(say('PS5 就是那台索尼游戏机'),ps5.slice(0,2));
 store.memory.aliases.setState('main',{id:saved.id,revision:saved.revision,state:'revoked'});
 assert.deepEqual(ranked('PS5 还在吗？').trace.aliases.groups,[]);
 assert.throws(()=>record(say('我再说一次，PS5 就是那台索尼游戏机'),ps5.slice(0,2),'PS5 就是那台索尼游戏机'),/撤销过/);
 const [now]=store.memory.aliases.list('main');store.memory.aliases.setState('main',{id:now.id,revision:now.revision,state:'active'});
 assert.deepEqual(ranked('PS5 还在吗？').trace.aliases.groups,[saved.id]);
});

test('editing or deleting the message it came from stops the alias (also after a rollback edit)',t=>{
 const {store,say,record,ranked}=fixture(t);
 const turn=say('PS5 就是那台索尼游戏机');record(turn,ps5.slice(0,2));
 store.changeMessage(turn.id,'user','edit','我们聊点别的吧',store.get(turn.id).revision);
 assert.equal(store.memory.aliases.list('main')[0].valid,false);assert.deepEqual(ranked('PS5 还在吗？').trace.aliases.groups,[]);
});

test('no alias triggered = exactly the ranking without aliases; story deletion removes them',t=>{
 const {store,say,record,ranked}=fixture(t);record(say('PS5 就是那台索尼游戏机'),ps5.slice(0,2));
 const withAliases=ranked('客厅的灯修好了吗',{name:'x',cold:true,commitments:true,entities:false,aliases:true}).ids;
 const without=ranked('客厅的灯修好了吗',{name:'y',cold:true,commitments:true,entities:false,aliases:false}).ids;
 assert.deepEqual(withAliases,without);
 const other=store.newConversation('别的故事'),t2=store.begin(undefined,'PS5 就是那台索尼游戏机',other.id);
 store.memory.aliases.record(other.id,{terms:ps5.slice(0,2),quote:'PS5 就是那台索尼游戏机'},store.get(t2.id));
 store.setConversationDeleted(other.id,true);store.purgeConversation(other.id);
 assert.equal(store.memory.aliases.list(other.id).length,0);assert.equal(store.memory.aliases.list('main').length,1,'other stories untouched');
});

test('Claude records aliases only in live chat, from the current message; read-only and other purposes are refused',t=>{
 const {store,say}=fixture(t);const turn=say('PS5 就是那台索尼游戏机');
 const args={quote:'PS5 就是那台索尼游戏机',terms:ps5.slice(0,2)};
 assert.equal(executeExtra(store,'record_alias',args,false,{purpose:'chat',conversation:'main',sourceTurnId:turn.id}).state,'active');
 assert.throws(()=>executeExtra(store,'record_alias',args,true,{purpose:'chat',conversation:'main',sourceTurnId:turn.id}),/授权/);
 assert.throws(()=>executeExtra(store,'record_alias',args,false,{purpose:'phone',conversation:'main',sourceTurnId:turn.id}),/聊天/);
 assert.throws(()=>executeExtra(store,'record_alias',{...args,quote:'不是她说的话'},false,{purpose:'chat',conversation:'main',sourceTurnId:turn.id}),/逐字/);
});

test('A1: a revoked link stays revoked whatever the tiers or order; another object sharing only a description is fine',t=>{
 const {store,say,record}=fixture(t);
 const saved=record(say('PS5 就是那台索尼游戏机'),ps5.slice(0,2));store.memory.aliases.setState('main',{id:saved.id,revision:saved.revision,state:'revoked'});
 assert.throws(()=>record(say('索尼游戏机就是 PS5'),[{term:'索尼游戏机',tier:'explicit'},{term:'PS5',tier:'strong'}]),/撤销过/,'tiers swapped');
 assert.throws(()=>record(say('PS5 也就是索尼游戏机，又叫小黑'),[{term:'小黑',tier:'explicit'},{term:'PS5',tier:'strong'},{term:'索尼游戏机',tier:'strong'}]),/撤销过/,'new label, same link');
 assert.equal(record(say('PS4 也是索尼游戏机'),[{term:'PS4',tier:'explicit'},{term:'索尼游戏机',tier:'strong'}]).effective,true,'only the description is shared');
});

test('A2: after the source changed, a new statement takes effect only for the names it repeats',t=>{
 const {store,say,record}=fixture(t);
 const first=say('PS5 就是那台索尼游戏机，也叫小黑');record(first,[{term:'PS5',tier:'explicit'},{term:'索尼游戏机',tier:'strong'},{term:'小黑',tier:'explicit'}]);
 store.changeMessage(first.id,'user','edit','我们聊点别的吧',store.get(first.id).revision);
 assert.equal(store.memory.aliases.active('main').length,0);
 const again=record(say('PS5 就是那台索尼游戏机'),ps5.slice(0,2));
 assert.equal(again.effective,true);assert.deepEqual(again.effectiveTerms.sort(),['ps5','索尼游戏机']);
 assert.deepEqual(store.memory.aliases.expand('main','小黑呢？').groups,[],'小黑 was not repeated, so it stays off');
});

test('A3: a name said in this message settles a shared description before an older scene does',t=>{
 const {store,say,record}=fixture(t);
 const p5=record(say('PS5 就是那台索尼游戏机'),ps5.slice(0,2)),p4=record(say('PS4 也是索尼游戏机'),[{term:'PS4',tier:'explicit'},{term:'索尼游戏机',tier:'strong'}]);
 const hop=store.memory.aliases.expand('main','那台 PS4 和索尼游戏机都在吗',['昨天一直在玩 PS5']);
 // PS4's names are all in the sentence already, so it adds nothing; the point
 // is that the older scene's PS5 is not dragged in and nothing is ambiguous.
 assert.ok(!hop.groups.some(g=>g.id===p5.id),'PS4 named now; PS5 only in the scene');assert.equal(hop.ambiguous,0);assert.ok(p4.effective);
 assert.deepEqual(store.memory.aliases.expand('main','索尼游戏机呢',['PS4 和 PS5 都在']).groups,[],'scene names both: stays ambiguous');
 assert.deepEqual(store.memory.aliases.expand('main','索尼游戏机呢',['昨天一直在玩 PS5']).groups.map(g=>g.id),[p5.id],'scene names one');
});

test('A4: negations and hypotheticals are refused; "不是…就是…" is still an alias',t=>{
 const {say,record}=fixture(t);
 assert.throws(()=>record(say('PS5 不是索尼游戏机'),ps5.slice(0,2)),/否定/);
 assert.throws(()=>record(say('PS5 不叫索尼游戏机'),ps5.slice(0,2)),/否定/);
 assert.throws(()=>record(say('如果 PS5 就是那台索尼游戏机的话'),ps5.slice(0,2)),/假设/);
 assert.throws(()=>record(say('PS5 就是索尼游戏机，这个不要记'),ps5.slice(0,2)),/假设|不要记/);
 assert.equal(record(say('PS5 不是旧的那台，就是那台索尼游戏机'),ps5.slice(0,2)).effective,true);
});

test('A2 (CX-021): a stale link cannot join two later statements, and a name only mentioned in the quote does not come back',t=>{
 const {store,say,record}=fixture(t);
 const old=say('RubyBox 就是 BlueBox');record(old,[{term:'RubyBox',tier:'explicit'},{term:'BlueBox',tier:'explicit'}]);
 store.changeMessage(old.id,'user','edit','换个话题',store.get(old.id).revision);
 record(say('RubyBox 就是 RedBox'),[{term:'RubyBox',tier:'explicit'},{term:'RedBox',tier:'explicit'}]);
 record(say('BlueBox 就是 GreenBox'),[{term:'BlueBox',tier:'explicit'},{term:'GreenBox',tier:'explicit'}]);
 assert.deepEqual(store.memory.aliases.expand('main','RedBox 呢？').groups.flatMap(g=>g.terms.map(x=>x.term)),['rubybox'],'RedBox reaches only RubyBox');
 assert.deepEqual(store.memory.aliases.expand('main','GreenBox 呢？').groups.flatMap(g=>g.terms.map(x=>x.term)),['bluebox']);
 const first=say('PS5 就是那台索尼游戏机，也叫小黑');record(first,[{term:'PS5',tier:'explicit'},{term:'索尼游戏机',tier:'strong'},{term:'小黑',tier:'explicit'}]);
 store.changeMessage(first.id,'user','edit','聊点别的',store.get(first.id).revision);
 const again=record(say('PS5 就是索尼游戏机。小黑是另一回事，与它无关。'),ps5.slice(0,2),'PS5 就是索尼游戏机');
 assert.deepEqual(again.effectiveTerms.sort(),['ps5','索尼游戏机']);assert.deepEqual(store.memory.aliases.expand('main','小黑呢？').groups,[]);
});

test('A4 (CX-021): the whole sentence is judged, so a trimmed quote cannot hide "不要记" or a later negation',t=>{
 const {say,record}=fixture(t);
 assert.throws(()=>record(say('不要记这个别名：PS5 就是索尼游戏机'),ps5.slice(0,2),'PS5 就是索尼游戏机'),/不要记|假设/);
 assert.throws(()=>record(say('PS5 和索尼游戏机不是同一个东西'),ps5.slice(0,2)),/否定/);
 assert.equal(record(say('PS5 就是索尼游戏机，和小黑不一样'),ps5.slice(0,2),'PS5 就是索尼游戏机').effective,true,'a different clause about something else is fine');
});

// Entries written before `terms` existed (an older build): rewrite the stored
// evidence the way that build saved it, through a second connection.
function legacyFixture(t){
 const dir=mkdtempSync(join(tmpdir(),'alias-legacy-')),path=join(dir,'s.sqlite'),store=openStore(path),db=new DatabaseSync(path);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const say=text=>{const x=store.begin(undefined,text);store.complete(x.id,'好。','fixture',null);return store.get(x.id);};
 const record=(turn,terms,quote=turn.user_text)=>store.memory.aliases.record('main',{terms,quote},turn);
 const legacy=id=>{const s=db.prepare('SELECT evidence FROM memory_alias_sets WHERE id=?').get(id);
  db.prepare('UPDATE memory_alias_sets SET evidence=? WHERE id=?').run(JSON.stringify(JSON.parse(s.evidence).map(({terms,...e})=>e)),id);};
 return {store,say,record,legacy};
}
const words=groups=>groups.flatMap(g=>g.terms.map(x=>x.term)).sort();

test('L1: an older entry without terms links only the names it certainly added, so an invalidated statement cannot come back through its quote',t=>{
 const {store,say,record,legacy}=legacyFixture(t);
 const first=record(say('RubyBox 就是 BlueBox，RedBox 是另一回事'),[{term:'RubyBox',tier:'explicit'},{term:'BlueBox',tier:'explicit'}]);legacy(first.id);
 const second=say('RubyBox 就是 RedBox');record(second,[{term:'RubyBox',tier:'explicit'},{term:'RedBox',tier:'explicit'}]);
 assert.deepEqual(words(store.memory.aliases.expand('main','RedBox 呢？').groups),['rubybox'],'while the second statement stands');
 store.changeMessage(second.id,'user','edit','换个话题',store.get(second.id).revision);
 assert.deepEqual(store.memory.aliases.expand('main','RedBox 呢？').groups,[],'RubyBox–RedBox stays dead');
 assert.deepEqual(store.memory.aliases.expand('main','RubyBox 呢？').groups,[],'conservative: RubyBox may have come with either statement');
 const [set]=store.memory.aliases.list('main');assert.equal(set.effective,false);assert.ok(!set.terms.find(x=>x.term==='redbox').supported);
});

test('L1: an older single-statement entry is rebuilt exactly from its own rows and keeps working',t=>{
 const {store,say,record,legacy}=legacyFixture(t);
 const saved=record(say('PS5 就是那台索尼游戏机，小黑是另一台'),ps5.slice(0,2),'PS5 就是那台索尼游戏机，小黑是另一台');legacy(saved.id);
 const [set]=store.memory.aliases.list('main');assert.equal(set.effective,true);assert.deepEqual(set.components.flat().map(x=>x.term).sort(),['ps5','索尼游戏机']);
 assert.deepEqual(words(store.memory.aliases.expand('main','PS5 呢？').groups),['索尼游戏机']);
 assert.deepEqual(store.memory.aliases.expand('main','小黑呢？').groups,[],'a name its quote only mentions is not a term');
});

test('L2: "不要把…记成…", "别把…当成…" and examples are refused as whole sentences; a negation in another clause is still fine',t=>{
 const {say,record}=fixture(t);
 assert.throws(()=>record(say('不要把‘PS5 就是索尼游戏机’记成别名，这句话是错误示例。'),ps5.slice(0,2),'PS5 就是索尼游戏机'),/不要记|举例/);
 for(const text of ['别把 PS5 就是索尼游戏机当成别名','不用把 PS5 就是索尼游戏机记为别名','不必把 PS5 就是索尼游戏机记成一组','PS5 就是索尼游戏机，这是一个反例','举个例子，PS5 就是索尼游戏机'])
  assert.throws(()=>record(say(text),ps5.slice(0,2),'PS5 就是索尼游戏机'),/不要记|举例/,text);
 assert.equal(record(say('PS5 就是索尼游戏机，和小黑不一样'),ps5.slice(0,2),'PS5 就是索尼游戏机').effective,true,'a different clause about something else');
 assert.equal(record(say('别把它弄丢了。PS5 就是索尼游戏机。'),ps5.slice(0,2),'PS5 就是索尼游戏机').effective,true,'another sentence');
});

test('story cut (evaluation): an alias said in a turn at or after the cut does not expand yet',t=>{
 const {store,say,record}=fixture(t);
 const turn=say('PS5 就是索尼游戏机');record(turn,ps5.slice(0,2));
 const expand=cut=>store.memory.aliases.expand('main','PS5 呢？',[],{cut}).groups.length;
 assert.ok(expand(null),'now');assert.equal(expand(turn.seq*10000000),0,'before that turn');assert.ok(expand((turn.seq+1)*10000000),'from that turn');
});
