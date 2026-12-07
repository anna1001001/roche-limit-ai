// One phase of the rollback round trip, run in its own process (= a restart).
// Called by scripts/rollback-roundtrip.mjs (spec 9.6): node rollback-roundtrip-phase.mjs
// <codeRoot> <phase> <clone.sqlite> <state.json>. Writes only synthetic test
// text into the temporary clone; never touches the snapshot it was cloned from.
import {readFileSync,writeFileSync,existsSync,openSync,fsyncSync,closeSync,renameSync,readdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
const [root,phase,clone,stateFile]=process.argv.slice(2);
const {openStore}=await import(pathToFileURL(root+'/server/store.mjs').href);
const state=existsSync(stateFile)?JSON.parse(readFileSync(stateFile,'utf8')):{};
const check=(ok,label)=>{(state.checks||=[]).push({phase,label,ok:Boolean(ok)});if(!ok)console.log('CHECK FAILED',phase,label);};
const store=openStore(clone);
const card=(c,id)=>store.memory.list(c).find(x=>x.id===id);
// Fault injection: write a pending reply exactly as result-spool stage() does,
// without applying it (= the process died between staging and saving).
const spoolDir=clone+'.results';
const stageReply=(turnId,text,id=randomUUID())=>{const t=store.get(turnId)||{id:turnId,conversation_id:state.conv,revision:1,persona_json:'{}'};
 const entry={id,kind:'chat',payload:{id:t.id,conversation:t.conversation_id,revision:t.revision,attempt:t.generation_attempt||0,persona:t.persona_json,text,model:'fixture',reason:null,thinking:[],monologue:[]},createdAt:new Date().toISOString()};
 const tmp=spoolDir+'/'+id+'.tmp',fd=openSync(tmp,'wx',0o600);try{writeFileSync(fd,JSON.stringify(entry));fsyncSync(fd);}finally{closeSync(fd);}renameSync(tmp,spoolDir+'/'+id+'.json');return entry;};
const spoolFiles=()=>readdirSync(spoolDir);
const turn=async(c,said,reply)=>{const t=store.begin(undefined,said,c);if(reply)store.complete(t.id,reply,'fixture',null);return t.id;};
// Stage two (docs/memory-stage2-design.md §8): only the new code has it.
const K=store.memory.knowledge;
const people=(story,...names)=>{for(const n of names)store.memory.put(story,{kind:'detail',key:'character.identity.'+n,title:n,body:'回滚验收用的人物。'});};
const quoted=(story,quote)=>{store.memory.reconcile(story);const s=store.memory.original(story,quote).find(x=>x.body.includes(quote));return [{source:s.id,quote}];};
// Confirm as a freshly loaded page would: with the confirmed record shown next to the candidate.
const confirmClaim=(story,v)=>{const cur=K.overview(story).queue.find(q=>q.id===v.id)?.current;return K.decideClaim(story,{id:v.id,revision:v.revision,decision:'confirm',current:cur?{id:cur.id,revision:cur.revision}:null});};
// Stage three (docs/memory-stage3-design.md §7, ASTRA D32): merges, each in its own story.
const userSource=(story,turnId)=>{store.memory.reconcile(story);const d=new DatabaseSync(clone,{readOnly:true});try{return d.prepare("SELECT id FROM story_sources WHERE turn_id=? AND role='user'").get(turnId).id;}finally{d.close();}};
const mergedStory=async name=>{
 const s=store.newConversation(name),long='回滚验收合并：周六去海边捡了贝壳。回来路上下了雨。',short='回滚验收合并：周六去海边捡了贝壳。';
 const t1=await turn(s.id,long,'好。'),t2=await turn(s.id,short,'好。');
 const keep=store.memory.put(s.id,{kind:'event',key:'rb.keep',title:'回滚验收海边回程',body:long,evidence:[{source:userSource(s.id,t1),quote:long}]});
 const inner=store.memory.put(s.id,{kind:'event',key:'rb.inner',title:'回滚验收海边',body:short,evidence:[{source:userSource(s.id,t2),quote:short}]});
 store.memory.merges.detect(s.id);const c=store.memory.merges.overview(s.id).candidates[0];
 const merged=store.memory.merges.decide(s.id,{id:c.id,revision:c.revision,decision:'merge'});
 return {story:s.id,keep:keep.id,inner:inner.id,t2,merge:merged.id,mergeRevision:merged.revision,state:merged.state};
};
// Round three (ASTRA D36): a confirmed event group in its own story; the old code
// has no group tables in its reads and changes members as ordinary cards.
const groupStory=async(name,count)=>{
 const s=store.newConversation(name),ids=[];
 for(let i=1;i<=count;i++){const said='回滚验收事件组：第'+i+'次练琴。',t=await turn(s.id,said,'好。');
  ids.push(store.memory.put(s.id,{kind:'event',key:'rb.group.'+i,title:'回滚验收练琴'+i,body:said,evidence:[{source:userSource(s.id,t),quote:said}]}).id);}
 const g=store.memory.groups.create(s.id,{title:'回滚验收练琴',cardIds:ids});
 return {story:s.id,group:g.id,cards:ids,effective:g.effective};
};
const groupView=(g)=>store.memory.groups.overview(g.story).groups.find(x=>x.id===g.group);
const trashCard=(story,id)=>{const k=card(story,id);store.memory.edit(story,{id,revision:k.revision,action:'delete'});};
const markSecret=(story,cardId)=>{const s=K.proposeSecret(story,{cardId});return K.decideSecret(story,{id:s.id,revision:s.revision,decision:'confirm'});};
// Raw count, so rows orphaned by a failed cascade would still show up.
const knowledgeRows=story=>{const raw=new DatabaseSync(clone,{readOnly:true});try{return ['memory_card_people','memory_secrets','memory_secret_claims','memory_knowledge_events'].reduce((n,t)=>n+raw.prepare(`SELECT count(*) n FROM ${t} WHERE conversation=?`).get(story).n,0);}finally{raw.close();}};
try{
 const c=state.conv;
 if(phase==='new-write'){
  // Aliases from User's words (contract §5.7). Alias A's source turn comes first
  // so the later regenerate leaves it in place. Alias B lives in its own story:
  // editing a user message starts a new branch, which would delete later turns.
  const ta=await turn(c,'回滚验收：PS5 就是那台索尼游戏机','好。');
  const aliasA=store.memory.aliases.record(c,{terms:[{term:'PS5',tier:'explicit'},{term:'索尼游戏机',tier:'strong'}],quote:'PS5 就是那台索尼游戏机'},store.get(ta));
  const y=store.newConversation('回滚验收别名故事'),tb=await turn(y.id,'回滚验收：小黑就是那台猫形音箱','好。');
  const aliasB=store.memory.aliases.record(y.id,{terms:[{term:'小黑',tier:'explicit'},{term:'猫形音箱',tier:'strong'}],quote:'小黑就是那台猫形音箱'},store.get(tb));
  check(store.memory.aliases.active(c).length===1&&store.memory.aliases.active(y.id).length===1,'new records effective aliases');
  const t1=await turn(c,'回滚验收：新版写入的第一条消息','新版回复一');store.memory.context(c,'回滚验收',{sceneTurnId:t1});
  let f1=store.memory.feedback.report(c,t1,{revision:store.get(t1).revision});
  // Protected fields compared word for word after the old phase (ASTRA P2).
  f1=store.memory.feedback.update(c,{id:f1.id,revision:f1.revision,category:'not_found',note:'回滚验收：受保护的说明',expected:[store.memory.list(c)[0].id]});
  const raw=(sql,arg)=>{const d=new DatabaseSync(clone,{readOnly:true});try{return JSON.stringify(d.prepare(sql).get(arg));}finally{d.close();}};
  state.protected={feedback:raw('SELECT * FROM memory_feedback WHERE id=?',f1.id),trace:raw('SELECT * FROM memory_retrieval_traces WHERE turn_id=?',t1)};
  const t2=await turn(c,'回滚验收：新版写入的第二条消息','新版回复二');store.memory.context(c,'回滚验收',{sceneTurnId:t2,policy:'stage1'});
  const t3=await turn(c,'回滚验收：经待提交队列的消息');await store.commitReply(store.get(t3),{text:'新版经待提交队列写入的回复',model:'fixture'});await store.recoverResults();
  store.memory.context(c,'回滚验收',{sceneTurnId:t3});const f3=store.memory.feedback.report(c,t3,{revision:store.get(t3).revision});
  const n1=store.memory.put(c,{kind:'detail',key:'rollback.check.manual',title:'回滚验收手工卡',body:'新版写入的无证据手工卡。'});
  const n2=store.memory.put(c,{kind:'agreement',key:'rollback.check.agreement',title:'回滚验收约定',body:'新版写入的持续约定。'});
  store.memory.edit(c,{id:n1.id,revision:n1.revision,action:'edit',title:'回滚验收手工卡',body:'新版改过一次的手工卡。'});
  const x=store.newConversation('回滚验收临时故事');const tx=await turn(x.id,'临时故事里的消息','临时故事回复');store.memory.context(x.id,'临时故事',{sceneTurnId:tx});
  const nx=store.memory.put(x.id,{kind:'detail',key:'rollback.temp',title:'临时故事卡',body:'临时故事的卡片。'});
  const txa=await turn(x.id,'回滚验收：小白就是那只猫','好。');store.memory.aliases.record(x.id,{terms:[{term:'小白',tier:'explicit'},{term:'那只猫',tier:'strong'}],quote:'小白就是那只猫'},store.get(txa));
  store.memory.feedback.report(x.id,tx,{revision:store.get(tx).revision});
  // Crash after staging: t6's reply is queued but never saved by the new code.
  const t6=await turn(c,'回滚验收：崩溃前已排队的回复');store.memory.context(c,'回滚验收',{sceneTurnId:t6});
  const crashed=stageReply(t6,'崩溃前已排队、由旧版恢复的回复');
  const t7=await turn(c,'回滚验收：之后会被重新生成删除的消息');
  state.ids={t1,t2,t3,n1:n1.id,n2:n2.id,x:x.id,tx,nx:nx.id,t6,t7,ta,tb,y:y.id,aliasA:aliasA.id,aliasB:aliasB.id,f1:f1.id,f3:f3.id};state.crashed=crashed;
  if(store.writingSlots){
   state.writingSlots={keep:'roundtrip-writing-'+y.id,purge:'roundtrip-writing-'+x.id};
   for(const [key,story] of [[state.writingSlots.keep,y.id],[state.writingSlots.purge,x.id]]){
    store.markEveningWriting(key,'started',story);
    store.writingSlots.save(key,story,'note',()=>{const e=store.putEntry('note',{text:'回滚验收纸条',author:'claude',sourceConversation:story});return {saved:true,id:e.id};});
    store.markEveningWriting(key,'partial',story);
   }
   check(store.writingSlots.pending(state.writingSlots.keep).join(',')==='diary','new records partial writing delivery');
  }
  // Stage two: participation, a confirmed secret with a knowledge chain and a
  // promise, an author revision, and a Claude candidate bound to t7 (the old
  // regenerate deletes t7). Its evidence turn comes before t2, so it survives.
  people(c,'RollbackKnowerA','RollbackKnowerB');
  const secretCard=store.memory.put(c,{kind:'event',key:'rollback.secret',title:'回滚验收秘密',body:'回滚验收用的秘密。'});
  const groupCard=store.memory.put(c,{kind:'event',key:'rollback.group',title:'回滚验收多人经历',body:'回滚验收用的多人经历。'});
  K.setPerson(c,{cardId:groupCard.id,person:'RollbackKnowerA',role:'lead'});K.setPerson(c,{cardId:groupCard.id,person:'RollbackKnowerB',role:'heard',heardFrom:'RollbackKnowerA'});
  const secret=markSecret(c,secretCard.id);
  const told=confirmClaim(c,K.proposeClaim(c,{secretId:secret.id,type:'knowledge',person:'RollbackKnowerB',value:'knows',via:'told',from:'RollbackKnowerA',confidence:'explicit',evidence:quoted(c,'PS5 就是那台索尼游戏机'),learned:{mode:'at'}},{origin:'import'}));
  confirmClaim(c,K.proposeClaim(c,{secretId:secret.id,type:'promise',person:'RollbackKnowerB',value:'active',counterpart:'RollbackKnowerA',detail:'回滚验收的保密承诺'},{origin:'anna'}));
  confirmClaim(c,K.proposeClaim(c,{secretId:secret.id,type:'knowledge',person:'RollbackKnowerA',value:'suspects',via:'inferred'},{origin:'anna'}));
  const revised=confirmClaim(c,K.proposeClaim(c,{secretId:secret.id,type:'knowledge',person:'RollbackKnowerA',value:'knows',via:'experienced',change:'author_revision'},{origin:'anna'}));
  const late=K.proposeFromChat(c,{card_id:secretCard.id,record:'knowledge',person:'RollbackKnowerA',awareness:'misbelieves',misbelief:'回滚验收的误信',via:'inferred',confidence:'implied',quote:'之后会被重新生成删除的消息'},store.get(t7),{captureUser:(story,id)=>store.memory.captureUser(story,id)});
  // A card the old code will trash and purge, with a role and a secret on it.
  const doomed=store.memory.put(c,{kind:'event',key:'rollback.doomed',title:'回滚验收将被彻底删除的卡',body:'回滚验收：旧版会彻底删除这张卡。'});
  K.setPerson(c,{cardId:doomed.id,person:'RollbackKnowerA',role:'witness'});const doomedSecret=markSecret(c,doomed.id);
  // Its own story: confirmed knowledge whose evidence message the old code edits.
  const z=store.newConversation('回滚验收认知故事');people(z.id,'RollbackKnowerC','RollbackKnowerD');
  const tz=await turn(z.id,'回滚验收：KnowerC 亲眼看见了那件事','好。');const zCard=store.memory.put(z.id,{kind:'event',key:'rollback.z',title:'回滚验收认知故事的秘密',body:'回滚验收用的秘密。'});
  const zSecret=markSecret(z.id,zCard.id);const zClaim=confirmClaim(z.id,K.proposeClaim(z.id,{secretId:zSecret.id,type:'knowledge',person:'RollbackKnowerC',value:'knows',via:'witnessed',confidence:'explicit',evidence:quoted(z.id,'KnowerC 亲眼看见了那件事')},{origin:'import'}));
  // The temporary story the old code purges gets a full set too.
  people(x.id,'RollbackKnowerX');const xSecret=markSecret(x.id,nx.id);K.setPerson(x.id,{cardId:nx.id,person:'RollbackKnowerX',role:'lead'});
  confirmClaim(x.id,K.proposeClaim(x.id,{secretId:xSecret.id,type:'knowledge',person:'RollbackKnowerX',value:'knows',via:'experienced'},{origin:'anna'}));
  check(knowledgeRows(x.id)>0&&K.overview(c).queue.some(q=>q.id===late.claimId),'new writes stage-two rows, a Claude candidate waits for User');
  const constraint=store.memory.context(c,'RollbackKnowerB 和回滚验收秘密',{policy:'stage1',record:false}).find(o=>o.id==='secret-knowledge');
  check(/RollbackKnowerB：知道/.test(constraint?.text||'')&&!store.memory.context(c,'RollbackKnowerB 和回滚验收秘密',{record:false}).some(o=>o.id==='secret-knowledge'),'stage1 reads the constraint; live and baseline do not');
  // Secret text binding (secret_basis, ASTRA K-REV): the old code edits one
  // secret card's body and only another one's title.
  people(c,'RollbackKnowerE');
  const bodyCard=store.memory.put(c,{kind:'event',key:'rollback.secret.body',title:'回滚验收正文会被改的秘密',body:'回滚验收：信封里装的是钥匙。'});
  const titleCard=store.memory.put(c,{kind:'event',key:'rollback.secret.title',title:'回滚验收只改标题的秘密',body:'回滚验收：抽屉里有一张旧票根。'});
  const bound=[bodyCard,titleCard].map(k=>{const sx=markSecret(c,k.id);return confirmClaim(c,K.proposeClaim(c,{secretId:sx.id,type:'knowledge',person:'RollbackKnowerE',value:'knows',via:'experienced'},{origin:'anna'}));});
  check(bound.every(b=>b.state==='confirmed'&&!b.secretChanged),'new binds confirmed knowledge to the secret text');
  Object.assign(state.ids,{bodyCard:bodyCard.id,titleCard:titleCard.id,bodyClaim:bound[0].id,titleClaim:bound[1].id});
  Object.assign(state.ids,{secretCard:secretCard.id,groupCard:groupCard.id,secret:secret.id,told:told.id,revised:revised.id,late:late.claimId,doomed:doomed.id,doomedSecret:doomedSecret.id,z:z.id,tz,zClaim:zClaim.id});
  const m1=await mergedStory('回滚验收合并一'),m2=await mergedStory('回滚验收合并二');
  check(m1.state==='applied'&&m2.state==='applied','new merges two duplicate cards in their own stories');
  Object.assign(state.ids,{m1,m2});
  const g1=await groupStory('回滚验收事件组一',3),g2=await groupStory('回滚验收事件组二',3);
  check(g1.effective&&g2.effective,'new confirms two event groups of three cards, each in its own story');
  Object.assign(state.ids,{g1,g2});
  // Round four: one conflict User settled as "both right", one where she kept a card.
  const cs=store.newConversation('回滚验收冲突'),side=(k,body)=>store.memory.put(cs.id,{kind:'detail',key:k,title:'回滚验收冲突',body});
  const both=[side('rb.conflict.both','回滚验收：住在海边。'),side('rb.conflict.both','回滚验收：后来搬到山里。')],kept=[side('rb.conflict.keep','回滚验收：养了一只猫。'),side('rb.conflict.keep','回滚验收：养了一只狗。')];
  const groupOf=key=>store.memory.conflicts.groups(cs.id).find(g=>g.factKey===key),seenOf=g=>g.cards.map(x=>({id:x.id,revision:x.revision}));
  let g=groupOf('rb.conflict.both');store.memory.conflicts.decide(cs.id,{key:g.key,decision:'both',cards:seenOf(g)});
  g=groupOf('rb.conflict.keep');store.memory.conflicts.decide(cs.id,{key:g.key,decision:'keep',keepId:kept[1].id,cards:seenOf(g)});
  check(store.memory.conflicts.groups(cs.id).length===0&&card(cs.id,kept[0].id)?.status==='superseded','new settles two conflicts in their own story');
  state.ids.cs={story:cs.id,both:both.map(x=>x.id),kept:kept.map(x=>x.id)};
  check(spoolFiles().includes(crashed.id+'.json'),'a pending reply is left in the queue');
  check(store.memory.diagnostics(c).traces.length>=3,'new code persisted traces for its replies');
 }
 if(phase==='old-readwrite'){
  const ids=state.ids;
  // Old code recovers the reply the new code queued before "crashing".
  await store.recoverResults();
  check(store.get(ids.t6)?.assistant_text==='崩溃前已排队、由旧版恢复的回复'&&!spoolFiles().includes(state.crashed.id+'.json'),'old recovers the queued reply once and clears the queue');
  // Read everything the new code wrote.
  check(card(c,ids.n1)?.body==='新版改过一次的手工卡。','old reads new edited manual card');
  check(card(c,ids.n2)?.kind==='agreement'&&card(c,ids.n2)?.lifecycle?.agreement_status==='active','old reads new agreement and its lifecycle');
  check(store.get(ids.t3)?.status==='complete'&&store.get(ids.t3).assistant_text==='新版经待提交队列写入的回复','old reads reply committed through the queue');
  check(Array.isArray(store.memory.context(c,'回滚验收',{sceneTurnId:ids.t1})),'old context() runs beside the new table');
  check(store.memory.status(c).cards.length>0,'old memory status runs');
  // Write, edit, delete with the old code.
  const o1=store.memory.put(c,{kind:'detail',key:'rollback.check.old',title:'旧版写入卡',body:'旧版写入的手工卡。'});
  const n2=card(c,ids.n2);store.memory.edit(c,{id:n2.id,revision:n2.revision,action:'edit',title:'回滚验收约定',body:'旧版改过的持续约定。'});
  const n1=card(c,ids.n1);store.memory.edit(c,{id:n1.id,revision:n1.revision,action:'delete'});
  const t4=await turn(c,'回滚验收：旧版经待提交队列的消息');await store.commitReply(store.get(t4),{text:'旧版经待提交队列写入的回复',model:'fixture'});await store.recoverResults();
  const t1=store.get(ids.t1);store.changeMessage(ids.t1,'assistant','delete',null,t1.revision);
  // Regenerating t2 hard-deletes t3 and t4; their traces must go with them.
  const t2=store.get(ids.t2);store.regenerate(ids.t2,t2.revision);store.complete(ids.t2,'旧版重新生成的回复二','fixture',null);
  store.setConversationDeleted(ids.x,true);check(store.purgeConversation(ids.x),'old purges the temporary story by its fixed table list');
  // Old code edits the message alias B came from, and writes/edits a person
  // card (its three-column story_entity_aliases INSERT must still work).
  const tb=store.get(ids.tb);store.changeMessage(ids.tb,'user','edit','回滚验收：这条消息被旧版改过了',tb.revision);
  const person=store.memory.put(c,{kind:'detail',key:'character.identity.rollbackperson',title:'RollbackPerson',body:'回滚验收用的人物。'});
  store.memory.edit(c,{id:person.id,revision:person.revision,action:'edit',title:'RollbackPerson',body:'回滚验收用的人物，旧版改过。'});
  check(card(c,person.id)?.body==='回滚验收用的人物，旧版改过。','old writes and edits a person card beside the alias tables');
  // Stage two, with the old code: edit the message a confirmed knowledge record
  // quotes, and trash then purge a card that has a role and a secret on it.
  const tz=store.get(ids.tz);store.changeMessage(ids.tz,'user','edit','回滚验收：这条认知证据被旧版改过了',tz.revision);
  let doomed=card(c,ids.doomed);store.memory.edit(c,{id:doomed.id,revision:doomed.revision,action:'delete'});doomed=card(c,ids.doomed);store.memory.edit(c,{id:doomed.id,revision:doomed.revision,action:'purge'});
  check(!card(c,ids.doomed),'old purges a card that carries stage-two rows');
  // Merges seen by the old code: the absorbed card is just archived, the kept one is ordinary.
  check(card(ids.m1.story,ids.m1.inner)?.status==='archived'&&card(ids.m1.story,ids.m1.keep)?.status==='active','old reads a merge as an archived card and an active one');
  store.changeMessage(ids.m1.t2,'user','edit','回滚验收合并：换个话题。',store.get(ids.m1.t2).revision);store.memory.reconcile(ids.m1.story);
  check(card(ids.m1.story,ids.m1.keep)?.status==='invalid','old invalidates the merged card when one of its sources dies');
  const k2=card(ids.m2.story,ids.m2.keep);store.memory.edit(ids.m2.story,{id:k2.id,revision:k2.revision,action:'edit',title:k2.title,body:k2.body+'旧版补了一句。'});
  // Conflicts seen by the old code: it edits one side of the settled pair and restores the replaced card.
  const cb=card(ids.cs.story,ids.cs.both[0]);store.memory.edit(ids.cs.story,{id:cb.id,revision:cb.revision,action:'edit',title:cb.title,body:'回滚验收：一开始住在海边。'});
  const rk=card(ids.cs.story,ids.cs.kept[0]);store.memory.edit(ids.cs.story,{id:rk.id,revision:rk.revision,action:'approve'});
  check(card(ids.cs.story,ids.cs.kept[0])?.status==='active'&&card(ids.cs.story,ids.cs.kept[1])?.status==='superseded','old restores a replaced card the usual way');
  // Event groups seen by the old code: it trashes two members of one group and
  // trashes then purges one member of the other.
  check(ids.g1.cards.every(id=>card(ids.g1.story,id)?.status==='active'),'old reads grouped cards as ordinary active cards');
  trashCard(ids.g1.story,ids.g1.cards[0]);trashCard(ids.g1.story,ids.g1.cards[1]);
  trashCard(ids.g2.story,ids.g2.cards[0]);const doomedMember=card(ids.g2.story,ids.g2.cards[0]);store.memory.edit(ids.g2.story,{id:doomedMember.id,revision:doomedMember.revision,action:'purge'});
  check(!card(ids.g2.story,ids.g2.cards[0]),'old purges a card that belongs to an event group');
  const bodyCard=card(c,ids.bodyCard),titleCard=card(c,ids.titleCard);
  store.memory.edit(c,{id:bodyCard.id,revision:bodyCard.revision,action:'edit',title:bodyCard.title,body:'回滚验收：信封里装的是一张照片，钥匙从来不在里面。'});
  store.memory.edit(c,{id:titleCard.id,revision:titleCard.revision,action:'edit',title:'回滚验收只改了标题的秘密',body:titleCard.body});
  state.ids={...ids,o1:o1.id,t4,person:person.id};
 }
 if(phase==='new-reread'){
  const ids=state.ids;
  if(state.writingSlots){
   check(store.writingSlots.pending(state.writingSlots.keep).join(',')==='diary','writing delivery survives the old version without regenerating a note');
   check(store.writingSlots.pending(state.writingSlots.purge).length===2&&!store.hasConversation(ids.x),'old story purge cascades to writing delivery receipts');
  }
  check(card(c,ids.o1)?.body==='旧版写入的手工卡。','new reads old-written card');
  check(card(c,ids.n2)?.body==='旧版改过的持续约定。','new reads old edit of a new card');
  check(card(c,ids.n1)?.status==='trashed','old trash stays trashed (not resurrected)');
  check(!store.get(ids.t3)&&!store.get(ids.t4),'turns removed by old regenerate stay removed');
  check(store.get(ids.t2)?.assistant_text==='旧版重新生成的回复二','regenerated reply kept');
  check(store.get(ids.t1)?.assistant_deleted===1,'old message deletion kept');
  check(!store.conversations().some(x=>x.id===ids.x),'purged story stays gone');
  const traces=store.memory.diagnostics(c).traces;
  check(traces.some(x=>x.turnId===ids.t1)&&!traces.some(x=>[ids.t3].includes(x.turnId)),'traces: kept for surviving turns, gone with deleted ones');
  let trace;store.memory.context(c,'回滚验收',{sceneTurnId:ids.t2,policy:'stage1',record:false,onTrace:x=>trace=x});check(trace?.policy?.startsWith('stage1'),'new stage1 context runs after the round trip');
  // Late and duplicate results must not resurrect turns the old code deleted.
  check(!store.get(ids.t6)&&!store.get(ids.t7),'turns after the regenerated one are gone');
  const c0=state.crashed;stageReply(ids.t6,c0.payload.text,c0.id);stageReply(ids.t7,'迟到的回复：所属消息已被删除');
  await store.recoverResults();
  check(!store.get(ids.t6)&&!store.get(ids.t7),'late or duplicate results do not resurrect deleted turns');
  check(!spoolFiles().some(n=>n.endsWith('.json')),'no result left pending (applied, stale or rejected)');
  // Aliases: the untouched one still works; the one whose source the old code
  // edited stops; the purged story's aliases and cases are gone.
  check(store.memory.aliases.active(c).some(s=>s.id===ids.aliasA)&&!store.memory.aliases.active(ids.y).some(s=>s.id===ids.aliasB),'alias whose source old code edited stops; the other stays');
  check(store.memory.aliases.expand(ids.y,'小黑呢？').groups.length===0&&store.memory.aliases.expand(c,'PS5 呢？').groups.length===1,'expansion follows the re-checked evidence');
  check(store.memory.aliases.list(ids.x).length===0&&store.memory.feedback.list(ids.x).length===0,'purged story took its aliases and cases with it');
  const cases=store.memory.feedback.list(c).map(f=>f.id);
  check(cases.includes(ids.f1)&&!cases.includes(ids.f3),'feedback: kept for surviving replies, gone with deleted ones');
  const raw=(sql,arg)=>{const d=new DatabaseSync(clone,{readOnly:true});try{return JSON.stringify(d.prepare(sql).get(arg));}finally{d.close();}};
  check(raw('SELECT * FROM memory_feedback WHERE id=?',ids.f1)===state.protected.feedback&&raw('SELECT * FROM memory_retrieval_traces WHERE turn_id=?',ids.t1)===state.protected.trace,'feedback row and retrieval trace unchanged word for word through the old phase');
  check(card(c,ids.person)?.status==='active'&&store.memory.retrievalQuery(c,'RollbackPerson',{}).query==='RollbackPerson','new reads the person card the old code wrote');
  // Stage two after the round trip.
  const o=K.overview(c),secret=o.secrets.find(s=>s.id===ids.secret),person=name=>secret?.people.find(p=>p.name===name);
  check(secret?.effective&&person('RollbackKnowerB')?.knowledge.current?.id===ids.told&&person('RollbackKnowerB')?.promise.current?.value==='active','confirmed secret, knowledge and promise survive');
  check(person('RollbackKnowerA')?.knowledge.current?.id===ids.revised&&!person('RollbackKnowerA').knowledge.history.length,'an author revision stays a replacement, not history');
  check(!o.queue.some(q=>q.id===ids.late),'the Claude candidate went with the turn the old regenerate deleted');
  check(!o.secrets.some(s=>s.id===ids.doomedSecret)&&!o.participants.some(p=>p.cardId===ids.doomed),'the purged card took its secret and roles with it');
  check(o.participants.filter(p=>p.cardId===ids.groupCard&&p.effective).length===2,'participation roles survive');
  const zView=K.overview(ids.z).secrets[0]?.people[0]?.knowledge.current;
  // User (2026-10-24): when the original text is gone the record disappears; its row stays for rollback.
  check(zView?.id!==ids.zClaim&&raw('SELECT 1 x FROM memory_secret_claims WHERE id=?',ids.zClaim)!==undefined,'knowledge whose evidence the old code edited is no longer read, and its row is kept');
  check(knowledgeRows(ids.x)===0,'the purged story took all its stage-two rows');
  const holder=(cardId)=>o.secrets.find(s=>s.cardId===cardId)?.people.find(p=>p.name==='RollbackKnowerE')?.knowledge.current;
  check(holder(ids.bodyCard)?.id===ids.bodyClaim&&holder(ids.bodyCard).needsReview&&holder(ids.bodyCard).reviewReason==='secret_changed','knowledge about a secret whose text the old code changed needs review');
  check(holder(ids.titleCard)?.id===ids.titleClaim&&!holder(ids.titleCard).needsReview,'a title-only edit by the old code keeps it confirmed');
  const read=store.memory.context(c,'RollbackKnowerB 和回滚验收秘密',{policy:'stage1',record:false}).find(o=>o.id==='secret-knowledge')?.text||'';
  check(/RollbackKnowerB：知道/.test(read)&&/答应对RollbackKnowerA保密/.test(read),'stage1 constraint reads correctly after the round trip');
  const again=K.proposeClaim(c,{secretId:ids.secret,type:'knowledge',person:'RollbackKnowerA',value:'misbelieves',detail:'回滚验收之后的新候选',via:'inferred'},{origin:'anna'});
  check(confirmClaim(c,again).state==='confirmed','new code writes and confirms again');
  // Split-back after the old code removed one source; undo stops after the old code edited the kept card.
  store.memory.reconcile(ids.m1.story);const m1=store.memory.merges.overview(ids.m1.story).merges.find(x=>x.id===ids.m1.merge);
  check(m1?.state==='split'&&card(ids.m1.story,ids.m1.keep)?.status==='active'&&card(ids.m1.story,ids.m1.keep).body==='回滚验收合并：周六去海边捡了贝壳。回来路上下了雨。'&&card(ids.m1.story,ids.m1.inner)?.status==='archived','new splits back the merge whose absorbed source the old code removed');
  let refused=false;try{store.memory.merges.undo(ids.m2.story,{id:ids.m2.merge,revision:ids.m2.mergeRevision});}catch{refused=true;}
  check(refused&&card(ids.m2.story,ids.m2.inner)?.status==='archived'&&/旧版补了一句/.test(card(ids.m2.story,ids.m2.keep)?.body||''),'undo stops when the old code edited the kept card; nothing is overwritten');
  // Event groups after the old code: only members that are still active count;
  // a group left with one is shown but no longer takes effect, and its hint is empty.
  const v1=groupView(ids.g1),v2=groupView(ids.g2);
  check(v1&&!v1.effective&&v1.members.filter(x=>x.counts).length===1&&v1.members.length===3,'a group whose members the old code trashed is shown as no longer in effect');
  check(store.memory.groups.hint(ids.g1.story,{delivered:new Set([ids.g1.cards[2]])}).item==null,'it gives the model no group hint');
  check(v2&&v2.effective&&v2.members.length===2&&v2.members.every(x=>x.counts),'a purged member leaves the group; the other two still count');
  const again2=store.memory.groups.update(ids.g2.story,{id:v2.id,revision:v2.revision,action:'rename',title:'回滚验收练琴（续）'});
  check(again2.title==='回滚验收练琴（续）','new edits a group again after the round trip');
  const back=store.memory.conflicts.groups(ids.cs.story);
  check(back.length===1&&back[0].factKey==='rb.conflict.both','a settled conflict whose card the old code edited asks again; a restored card is no new conflict');
  const t5=await turn(c,'回滚验收：回到新版后的消息','回到新版后的回复');store.memory.context(c,'回滚验收',{sceneTurnId:t5});
  check(store.memory.diagnostics(c).traces.some(x=>x.turnId===t5),'new code persists traces again');
  state.ids={...ids,t5};
 }
}finally{store.close();}
writeFileSync(stateFile,JSON.stringify(state));
