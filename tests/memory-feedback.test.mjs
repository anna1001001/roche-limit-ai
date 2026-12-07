import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {openStore} from '../server/store.mjs';
import {t as mt,uiLocale,getLanguage,setLanguage} from '../public/i18n.js';
import '../public/i18n-memory.js';

// Execute the real feedback renderer with an inert DOM, without opening the
// complete Memory page, starting its timers, or issuing API requests.
function feedbackText(feedback){
 const source=readFileSync(new URL('../public/memory-ui.js',import.meta.url),'utf8');
 const start=source.indexOf('function paintForgot(){'),end=source.indexOf('function paintRecent(){',start);
 assert.ok(start>=0&&end>start,'the feedback renderer is present');
 const el=(tag,cls,text)=>({tag,cls,text:typeof text==='function'?text():text??'',children:[],append(...children){this.children.push(...children);},setAttribute(){},classList:{toggle(){}}});
 const cards=el('div');
 const button=(text,onclick,parent)=>{const node=el('button','',text);parent.append(node);return node;};
 runInNewContext('('+source.slice(start,end).trim()+')()',{
  snapshot:{feedback:[feedback],cards:[]},cards,el,button,mt,uiLocale,
  memoryAttr(node,attr,read){node[attr]=read();},
  mutate(){assert.fail('rendering feedback must not mutate data');}
 });
 const walk=node=>[node,...node.children.flatMap(walk)];
 return walk(cards).filter(node=>node.cls==='memory-text').map(node=>node.text);
}

// Synthetic story only. "他忘了" (spec 10): a to-verify case tied to the
// reply's retrieval trace; never changes memory or evaluation by itself.
function fixture(t,{file=false}={}){
 // file: a second connection stands in for rows an older build wrote.
 const dir=file?mkdtempSync(join(tmpdir(),'feedback-test-')):null,store=openStore(file?join(dir,'s.sqlite'):':memory:'),db=file?new DatabaseSync(join(dir,'s.sqlite')):null;
 t.after(()=>{db?.close();store.close();if(dir)rmSync(dir,{recursive:true,force:true});});
 const put=(title,body)=>store.memory.put('main',{kind:'event',key:'k.'+title,title,body});
 // The missed card is older than the three most recent events, so only a real
 // retrieval could have brought it in.
 const missed=put('旧信','A 把一封旧信夹在书里。'),found=put('灯塔','两人在灯塔顶上看过一次日出。'),other=put('雨伞','A 借走了一把黑色雨伞。');
 put('花盆','窗台上的花盆裂了。');put('钥匙','备用钥匙挂在门后。');
 const reply=(text,traced=true)=>{const t=store.begin(undefined,text);if(traced)store.memory.context('main',text,{sceneTurnId:t.id,policy:'live'});store.complete(t.id,'回复。','fixture',null);return t.id;};
 return {store,db,ids:{found:found.id,missed:missed.id,other:other.id},reply};
}

test('one click records a case with the reply\'s trace; clicking again returns the same case',t=>{
 const {store,reply}=fixture(t);const turn=reply('还记得灯塔吗');
 const first=store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});
 assert.equal(first.state,'open');assert.equal(first.category,'unclassified');assert.equal(first.hasTrace,true);assert.equal(first.policy,'live-20261028');assert.ok(first.delivered>0);
 assert.equal(store.memory.feedback.report('main',turn,{revision:store.get(turn).revision}).id,first.id);
 const memoryBefore=store.memory.list('main').map(c=>[c.id,c.revision,c.status]);
 assert.deepEqual(store.memory.list('main').map(c=>[c.id,c.revision,c.status]),memoryBefore,'reporting never changes memory');
});

test('User can classify it and pick what should have been recalled; each pick shows where it stood that turn',t=>{
 const {store,reply,ids}=fixture(t);const turn=reply('还记得灯塔吗');let c=store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});
 c=store.memory.feedback.update('main',{id:c.id,revision:c.revision,category:'not_found',expected:[ids.found,ids.missed],note:'应该提到旧信'});
 assert.equal(c.category,'not_found');assert.equal(c.note,'应该提到旧信');
 assert.deepEqual(c.expected.map(e=>e.stage),['delivered_full','not_retrieved']);
 c=store.memory.feedback.update('main',{id:c.id,revision:c.revision,state:'resolved'});assert.equal(c.state,'resolved');
 assert.throws(()=>store.memory.feedback.update('main',{id:c.id,revision:1,category:'not_mentioned'}),/已变化/);
 assert.throws(()=>store.memory.feedback.update('main',{id:c.id,revision:c.revision,category:'bad'}),/分类/);
});

test('a reply without a trace is still recorded, marked as having none; only finished replies of this story count',t=>{
 const {store,reply,ids}=fixture(t);const turn=reply('还记得雨伞吗',false);
 let c=store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});assert.equal(c.hasTrace,false);
 c=store.memory.feedback.update('main',{id:c.id,revision:c.revision,expected:[ids.other]});assert.equal(c.expected[0].stage,'no_trace');
 const pending=store.begin(undefined,'还没回复');assert.throws(()=>store.memory.feedback.report('main',pending.id),/已完成/);
 const other=store.newConversation('别的故事');assert.throws(()=>store.memory.feedback.update(other.id,{id:c.id,revision:c.revision}),/不存在/);
 const elsewhere=store.memory.put(other.id,{kind:'event',key:'x',title:'别处',body:'别的故事里的卡。'});
 assert.throws(()=>store.memory.feedback.update('main',{id:c.id,revision:c.revision,expected:[elsewhere.id]}),/本故事/);
});

test('cases go away with their reply or story (also when older code deletes them)',t=>{
 const {store,reply}=fixture(t);const first=reply('第一句'),second=reply('第二句');
 store.memory.feedback.report('main',second,{revision:store.get(second).revision});assert.equal(store.memory.feedback.list('main').length,1);
 store.regenerate(first,store.get(first).revision);assert.equal(store.memory.feedback.list('main').length,0,'regenerating an earlier reply removes later turns and their cases');
 const other=store.newConversation('临时故事'),t2=store.begin(undefined,'临时',other.id);store.complete(t2.id,'回复。','fixture',null);
 store.memory.feedback.report(other.id,t2.id,{revision:store.get(t2.id).revision});store.setConversationDeleted(other.id,true);store.purgeConversation(other.id);
 assert.equal(store.memory.feedback.list(other.id).length,0);
});

test('F1: a case belongs to one reply version; stale windows are refused; regenerated or edited replies get their own case',t=>{
 const {store,reply}=fixture(t);const turn=reply('还记得灯塔吗');const rev=store.get(turn).revision;
 const first=store.memory.feedback.report('main',turn,{revision:rev});assert.equal(first.traceVerified,true);assert.equal(first.replyState,'current');
 store.regenerate(turn,store.get(turn).revision);store.memory.context('main','还记得灯塔吗',{sceneTurnId:turn,policy:'live'});store.complete(turn,'新的回复。','fixture',null);
 assert.throws(()=>store.memory.feedback.report('main',turn,{revision:rev}),/已经变化/,'a click from an older window');
 const second=store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});
 assert.notEqual(second.id,first.id);assert.equal(second.traceVerified,true);
 const old=store.memory.feedback.list('main').find(f=>f.id===first.id);assert.equal(old.replyState,'changed');assert.equal(old.turn.reply,'回复。','shows the reply it was about');
 store.changeMessage(turn,'assistant','edit','User 改过的回复。',store.get(turn).revision);
 const edited=store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});
 assert.equal(edited.traceVerified,false,'retrieval ran before the edit');assert.notEqual(edited.id,second.id);
});

test('F2: every route counts: full card, commitment line, lexical or semantic retrieval; unverifiable absence is unknown',t=>{
 const {store,ids}=fixture(t);
 const plan=store.memory.put('main',{kind:'plan',key:'p.beach',title:'去海边',body:'周末一起去海边。'});
 const turn=store.begin(undefined,'今天天气怎么样');store.memory.context('main','今天天气怎么样',{sceneTurnId:turn.id,policy:'live'});store.complete(turn.id,'晴天。','fixture',null);
 let c=store.memory.feedback.report('main',turn.id,{revision:store.get(turn.id).revision});
 c=store.memory.feedback.update('main',{id:c.id,revision:c.revision,expected:[plan.id,ids.missed]});
 assert.deepEqual(c.expected.map(e=>e.stage),['delivered_line','not_retrieved']);assert.ok(c.commitmentLines>=1);
 store.changeMessage(turn.id,'assistant','edit','改过的晴天。',store.get(turn.id).revision);
 assert.equal(store.memory.feedback.list('main').find(f=>f.id===c.id).expected[1].stage,'unknown','reply changed: absence can no longer be confirmed');
});

test('F3: once the reply is deleted the case is history, not an open case',t=>{
 const {store,reply}=fixture(t);const turn=reply('还记得灯塔吗');
 store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});
 store.changeMessage(turn,'assistant','delete',null,store.get(turn).revision);
 const [c]=store.memory.feedback.list('main');assert.equal(c.replyState,'deleted');assert.equal(c.current,false);
 assert.throws(()=>store.memory.feedback.report('main',turn,{revision:store.get(turn).revision}),/已完成/,'a deleted reply cannot get new feedback');
});

test('F1/F2 (CX-022): the version is required; your message is frozen; an unconfirmed trace proves nothing; only cards count',t=>{
 const {store,reply,ids}=fixture(t);
 const plan=store.memory.put('main',{kind:'plan',key:'p.walk',title:'散步',body:'晚饭后一起散步。'});
 const turn=reply('还记得灯塔吗');
 assert.throws(()=>store.memory.feedback.report('main',turn),/刷新/,'no version, no case');
 let c=store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});
 const cards=c.delivered;assert.ok(cards>=1);
 store.changeMessage(turn,'user','edit','完全不同的问题',store.get(turn).revision);
 assert.equal(store.memory.feedback.list('main')[0].turn.said,'还记得灯塔吗','the question as it was');
 store.changeMessage(turn,'assistant','edit','改过的回复',store.get(turn).revision);
 c=store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});assert.equal(c.traceVerified,false);
 c=store.memory.feedback.update('main',{id:c.id,revision:c.revision,expected:[ids.found,plan.id]});
 assert.deepEqual(c.expected.map(e=>e.stage),['unknown','unknown'],'no positive claims from a trace for another version');
});

test('L3: the delivered card count is frozen when the case is recorded, so purging a card later does not change it',t=>{
 const {store,reply,ids}=fixture(t);const turn=reply('还记得灯塔吗');
 const c=store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});assert.ok(c.delivered>=1);
 const delivered=c.delivered,card=()=>store.memory.list('main').find(x=>x.id===ids.found);
 store.memory.edit('main',{id:ids.found,revision:card().revision,action:'delete'});store.memory.edit('main',{id:ids.found,revision:card().revision,action:'purge'});
 assert.equal(card(),undefined,'the card is gone');
 assert.equal(store.memory.feedback.list('main')[0].delivered,delivered,'the count is what Claude was given that turn');
});

test('L4: an older case without a saved question never pairs a changed question with the old reply',t=>{
 const {store,db,reply}=fixture(t,{file:true});const turn=reply('还记得灯塔吗');
 store.memory.feedback.report('main',turn,{revision:store.get(turn).revision});
 db.prepare('UPDATE memory_feedback SET said_preview=NULL').run();
 let [c]=store.memory.feedback.list('main');assert.equal(c.turn.said,'还记得灯塔吗','same version: the message shown then');assert.equal(c.turn.saidChanged,false);
 const unchanged=structuredClone(c);
 store.changeMessage(turn,'user','edit','完全不同的新问题',store.get(turn).revision);
 [c]=store.memory.feedback.list('main');assert.equal(c.turn.said,null);assert.equal(c.turn.saidChanged,true);assert.equal(c.turn.reply,'回复。');
 assert.ok(!JSON.stringify(c).includes('完全不同的新问题'),'the new question is not shown with the old reply');
 const language=getLanguage();
 try{
  setLanguage('zh');
  assert.deepEqual(feedbackText(unchanged),['你说：还记得灯塔吗','当时的回复：回复。']);
  assert.deepEqual(feedbackText(c),['你说：（问题已修改）','当时的回复：回复。'],'the Memory page says the question was changed');
  setLanguage('en');
  assert.deepEqual(feedbackText(unchanged),['You said: 还记得灯塔吗','Reply at the time: 回复。'],'only the UI labels translate');
  assert.deepEqual(feedbackText({...c,turn:{...c.turn,said:'完全不同的新问题'}}),['You said: (question edited)','Reply at the time: 回复。'],'a changed question is never rendered even if supplied');
 }finally{setLanguage(language);}
});
