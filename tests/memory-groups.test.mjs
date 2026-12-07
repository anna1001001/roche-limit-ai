import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {titleTerms,sharedPhrase} from '../server/memory-groups.mjs';
import {executeExtra,extraTools} from '../server/toolkit.mjs';
import {converse} from '../server/space.mjs';
import {characterPerspectivePrompt} from '../server/character-perspective.mjs';

// Synthetic story only. Memory stage three, round three: event groups
// (docs/memory-stage3-design.md §3, ASTRA D36).
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'groups-test-')),path=join(dir,'s.sqlite'),store=openStore(path),db=new DatabaseSync(path);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const m=store.memory;
 for(const name of ['白棠','阿岚','Claude'])m.put('main',{kind:'detail',key:'character.identity.'+name,title:name,body:name+'是故事里的人物。'});
 const say=text=>{const x=store.begin(undefined,text);store.complete(x.id,'好。','fixture',null);m.recall('main','');return store.get(x.id);};
 const put=(title,body)=>{const turn=say(body);const src=db.prepare("SELECT id FROM story_sources WHERE turn_id=? AND role='user'").get(turn.id).id;return {...m.put('main',{kind:'event',key:'k.'+title,title,body,evidence:[{source:src,quote:body}]}),seq:turn.seq};};
 const suggestions=()=>{m.groups.suggest('main');return m.groups.overview('main').suggestions;};
 return {store,db,m,say,put,suggestions,path};
}

test('title terms are Latin words and Chinese character pairs',()=>{
 assert.deepEqual([...titleTerms('学滑板 Skate')].sort(),['skate','学滑','滑板'].sort());
});

test('suggestions: a shared distinctive title term and a shared person who is not a lead; secret cards never; User confirms or dismisses',t=>{
 const {m,put,suggestions}=fixture(t);
 const a=put('白棠学滑板（第一次）','白棠第一次学滑板，摔了两次。'),b=put('白棠学滑板（又一次）','白棠又去学滑板，能滑一小段了。');
 put('和Claude去海边','Claude 和阿岚之外的人都没来，只有 Claude 去了海边。');put('和Claude再去海边','Claude 又去了海边。');
 const hidden=put('白棠学滑板的事','白棠偷偷学滑板。');m.knowledge.decideSecret('main',{...m.knowledge.proposeSecret('main',{cardId:hidden.id}),decision:'confirm'});
 const list=suggestions();assert.equal(list.length,1,'only the 白棠 pair: the leads alone do not link cards');
 assert.deepEqual(list[0].members.map(x=>x.id).sort(),[a.id,b.id].sort());assert.ok(!list[0].members.some(x=>x.id===hidden.id),'secret cards are never suggested');
 assert.equal(list[0].state,'suggested');assert.equal(m.groups.overview('main').groups.length,0,'nothing takes effect by itself');
 const g=m.groups.decide('main',{id:list[0].id,revision:list[0].revision,decision:'confirm',title:'学滑板'});
 assert.equal(g.state,'active');assert.equal(g.title,'学滑板');assert.equal(g.effective,true);
 assert.equal(suggestions().length,0,'a confirmed group is not suggested again');
});

test('a dismissed suggestion is remembered',t=>{
 const {m,put,suggestions}=fixture(t);
 put('白棠学滑板（第一次）','白棠第一次学滑板。');put('白棠学滑板（又一次）','白棠又去学滑板。');
 const [s]=suggestions();m.groups.decide('main',{id:s.id,revision:s.revision,decision:'dismiss'});
 assert.equal(suggestions().length,0);
});

test('the hint is neutral, counts only valid records, hides the name at a story cut, and stops for ineffective groups',t=>{
 const {m,put}=fixture(t);
 const a=put('白棠学滑板（第一次）','白棠第一次学滑板。'),b=put('白棠学滑板（又一次）','白棠又去学滑板。'),c=put('白棠滑板比赛','白棠报名了滑板比赛。');
 const g=m.groups.create('main',{title:'学滑板',cardIds:[a.id,b.id,c.id]});
 const line=(opts={})=>m.groups.hint('main',{delivered:new Set([a.id]),...opts}).item?.body??'';
 assert.match(line(),/「学滑板」：还有 2 条有效关联记录可查/);assert.match(line(),/这不代表发生过几次/);
 // At a cut after the second card only one other record exists, and the name is left out.
 assert.match(line({cut:(b.seq+1)*10000000}),/^同一组：还有 1 条有效关联记录可查/);
 assert.equal(line({cut:(a.seq+1)*10000000}),'','nothing else written yet');
 // Archived members leave the count; a group with one valid card gives no hint.
 for(const x of [b,c]){const r=m.list('main').find(k=>k.id===x.id);m.edit('main',{id:x.id,revision:r.revision,action:'archive'});}
 assert.equal(line(),'');assert.equal(m.groups.overview('main').groups.find(x=>x.id===g.id).effective,false);
 assert.ok(!m.context('main','学滑板',{record:false,policy:'live'}).some(o=>o.id==='event-groups'),'ineffective groups give no live hint');
});

test('suggestion removal preserves cards and typed title, rejects stale revisions, survives reopening and never restores original suggestion',t=>{
 const {store,db,m,put,suggestions,path}=fixture(t);
 const items=['最初','进步','比赛'].map(x=>put('白棠滑板'+x,'白棠练习滑板，'+x+'记录。'));
 const [g]=suggestions(),before=db.prepare('SELECT * FROM story_cards ORDER BY id').all();
 const next=m.groups.update('main',{id:g.id,revision:g.revision,action:'remove',cardId:items[2].id,title:'保留的经历'});
 assert.equal(next.members.length,2);assert.equal(next.title,'保留的经历');
 assert.deepEqual(db.prepare('SELECT * FROM story_cards ORDER BY id').all(),before);
 assert.throws(()=>m.groups.update('main',{id:g.id,revision:g.revision,action:'remove',cardId:items[0].id}),/已变化/);
 const reopened=openStore(path);try{assert.equal(reopened.memory.groups.overview('main').suggestions[0].members.length,2);}finally{reopened.close();}
 assert.equal(suggestions().length,1);assert.equal(suggestions()[0].members.length,2);
 m.groups.decide('main',{id:g.id,revision:next.revision,decision:'confirm'});
 assert.equal(suggestions().length,0);
 assert.equal(m.recall('main',items[2].title).some(x=>x.id===items[2].id),true);
});

test('suggestions with fewer than two usable cards cannot be confirmed; an empty suggestion can be dismissed',t=>{
 const {m,put,suggestions}=fixture(t);
 const a=put('白棠滑板练习','白棠练习滑板。'),b=put('白棠滑板比赛','白棠参加滑板比赛。');
 let [g]=suggestions();g=m.groups.update('main',{id:g.id,revision:g.revision,action:'remove',cardId:b.id});
 assert.throws(()=>m.groups.decide('main',{id:g.id,revision:g.revision,decision:'confirm'}),/不到两张/);
 g=m.groups.update('main',{id:g.id,revision:g.revision,action:'remove',cardId:a.id});
 assert.equal(m.groups.decide('main',{id:g.id,revision:g.revision,decision:'dismiss'}).state,'dismissed');
 assert.equal(suggestions().length,0);
});

test('one bridge card cannot join unrelated themes into a single suggestion',t=>{
 const {put,suggestions}=fixture(t);
 put('白棠滑板练习','白棠练习滑板。');put('白棠滑板之后讨论陶艺','白棠滑板之后讨论陶艺。');put('白棠陶艺课程','白棠参加陶艺课程。');
 const list=suggestions();assert.ok(list.length>0);assert.ok(list.every(g=>g.members.length===2));
});

test('confirmed groups provide a live bounded hint and a paginated complete read without changing cards',t=>{
 const {store,db,m,put}=fixture(t),cards=Array.from({length:12},(_,i)=>put('白棠合成经历 '+i,'白棠的合成记录 '+i+'。'+'内容。'.repeat(480)));
 const g=m.groups.create('main',{title:'合成经历',cardIds:cards.map(x=>x.id)}),before=db.prepare('SELECT * FROM story_cards ORDER BY id').all();
 const ctx=m.context('main','合成经历',{record:false,policy:'live',retrievalOverride:[cards[0].id]});
 assert.ok(ctx.some(x=>x.id==='event-groups'&&x.text.includes(g.id)));assert.ok(JSON.stringify(ctx).length<=9000);
 assert.ok(!m.context('main','合成经历',{record:false,policy:'baseline',retrievalOverride:[cards[0].id]}).some(x=>x.id==='event-groups'));
 const settings={conversation:'main',purpose:'chat'},seen=[];let offset=0;
 do{const page=executeExtra(store,'recall_memory',{group_id:g.id,offset},true,settings);assert.ok(JSON.stringify(page).length<=9000);seen.push(...page.records.map(r=>r.id));offset=page.nextOffset;}while(offset!==null);
 assert.deepEqual(seen,cards.map(x=>x.id));assert.deepEqual(db.prepare('SELECT * FROM story_cards ORDER BY id').all(),before);
 assert.throws(()=>executeExtra(store,'recall_memory',{group_id:g.id},true,{...settings,memoryPolicy:'baseline'}),/没有开启/);
 assert.throws(()=>m.recallGroup('main',g.id,{offset:-1}),/页码/);
 assert.ok(extraTools(true,settings).find(t=>t.name==='recall_memory').input_schema.properties.group_id);
});

test('group reads exclude secrets, future cards, lost sources and pre-boundary cards; foreign and unconfirmed groups cannot be read',t=>{
 const {store,db,m,put,suggestions,path}=fixture(t);
 const a=put('白棠滑板练习','白棠练习滑板。'),b=put('白棠滑板比赛','白棠参加滑板比赛。'),hidden=put('秘密标题','白棠秘密约见友人。');
 const [s]=suggestions();assert.throws(()=>m.recallGroup('main',s.id),/已确认/);
 m.knowledge.decideSecret('main',{...m.knowledge.proposeSecret('main',{cardId:hidden.id}),decision:'confirm'});
 const g=m.groups.create('main',{title:'后来命名的结局',cardIds:[a.id,b.id,hidden.id]});
 assert.deepEqual(m.recallGroup('main',g.id).records.map(x=>x.id),[a.id,b.id]);
 const past=m.recallGroup('main',g.id,{cut:(a.seq+1)*10000000});assert.equal(past.title,'同一组');assert.deepEqual(past.records.map(x=>x.id),[a.id]);
 assert.throws(()=>m.groups.readable('another-story',g.id),/已确认/);
 db.prepare('UPDATE conversations SET persona_json=? WHERE id=?').run(JSON.stringify({startSeq:b.seq}),'main');
 assert.deepEqual(m.recallGroup('main',g.id).records.map(x=>x.id),[b.id]);
 const turn=db.prepare('SELECT t.* FROM turns t WHERE seq=? AND conversation_id=?').get(b.seq,'main');store.changeMessage(turn.id,'user','delete',null,turn.revision);
 assert.deepEqual(m.recallGroup('main',g.id).records,[]);
});

for(const connection of ['api','subscription'])test(`event group tool round retains character perspective on ${connection}`,async t=>{
 const {store,m,put}=fixture(t),a=put('白棠滑板练习','白棠第一次练习滑板。'),b=put('白棠滑板比赛','白棠后来参加滑板比赛。');
 const g=m.groups.create('main',{title:'滑板',cardIds:[a.id,b.id]});store.updatePreferences({connection,model:'fixture',eveningWritingEnabled:false,spaceReviewEnabled:false});
 const turn=store.begin(undefined,'记得白棠滑板的事吗？','main');let calls=0;
 await converse({store,model:'fixture',settings:store.preferences(),conversation:'main',sourceTurnId:turn.id,messages:store.context(turn),provider:async args=>{
  calls++;assert.ok(args.system.includes(characterPerspectivePrompt));
  if(calls===1)return {text:'',model:'fixture',reason:'tool_use',content:[{type:'tool_use',id:'group-1',name:'recall_memory',input:{group_id:g.id}}]};
  assert.ok(JSON.stringify(args.messages).includes('白棠后来参加滑板比赛'));assert.ok(JSON.stringify(args.messages).includes('同组不代表'));
  return {text:'查到了相关记录。',model:'fixture',reason:'end_turn'};
 }});assert.equal(calls,2);
});

test('manual groups: add, remove, rename, dissolve; members of a confirmed group are not merged',t=>{
 const {m,put}=fixture(t);
 const a=put('白棠学滑板','白棠周六去学滑板，摔了两次。'),dup=put('白棠周六学滑板','白棠周六去学滑板，摔了两次。');
 let g=m.groups.create('main',{title:'学滑板',cardIds:[a.id]});assert.equal(g.effective,false,'one card is not a group yet');
 g=m.groups.update('main',{id:g.id,revision:g.revision,action:'add',cardId:dup.id});assert.equal(g.effective,true);
 m.merges.detect('main');assert.equal(m.merges.overview('main').candidates.length,0,'group members stay separate');
 g=m.groups.update('main',{id:g.id,revision:g.revision,action:'rename',title:'滑板'});assert.equal(g.title,'滑板');
 g=m.groups.update('main',{id:g.id,revision:g.revision,action:'remove',cardId:dup.id});assert.equal(g.members.length,1);
 g=m.groups.update('main',{id:g.id,revision:g.revision,action:'dissolve'});assert.equal(g.state,'dissolved');
 assert.throws(()=>m.groups.create('main',{title:'',cardIds:[a.id]}),/组名/);
 assert.throws(()=>m.groups.update('main',{id:g.id,revision:g.revision,action:'add',cardId:a.id}),/已生效/);
});

test('group titles: only spacing and punctuation are trimmed, never the letters s or p (ASTRA CX-031)',()=>{
 assert.equal(sharedPhrase(['Skate park 第一次','Skate park 摔跤']),'skate park');
 assert.equal(sharedPhrase(['「Sleepover party」plans','「Sleepover party」snacks']),'sleepover party');
 assert.equal(sharedPhrase(['…搬家 Sips','…搬家 Sips!']),'搬家 sips');
});

test('at most twenty suggestions wait at once, however often suggestions are refreshed',t=>{
 const {db,put,suggestions}=fixture(t);
 const at=new Date().toISOString();
 for(let i=0;i<20;i++)db.prepare('INSERT INTO memory_event_groups VALUES (?,?,?,?,?,?,?,?,?)').run('waiting-'+i,'main','等待中'+i,'suggested','local','key-'+i,1,at,at);
 put('白棠学滑板（第一次）','白棠第一次学滑板。');put('白棠学滑板（又一次）','白棠又去学滑板。');
 assert.equal(suggestions().length,20,'the queue is full: nothing new is added');
 db.prepare("UPDATE memory_event_groups SET state='dismissed' WHERE id='waiting-0'").run();
 assert.equal(suggestions().length,20,'one place frees up and the new suggestion takes it');
 assert.ok(suggestions().some(s=>s.title.includes('学滑板')));
});
