import {createSubscriptionMemoryOutput} from '../server/subscription.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createCurator} from '../server/memory-curator.mjs';
import {createApp} from '../server/app.mjs';
import {executeTool,toolDefinitions} from '../server/space.mjs';
import {behaviorPayload,validateBehaviorReferences} from '../server/story-statistics.mjs';
const setup=t=>{const s=openStore(':memory:');t.after(()=>s.close());s.memory.reconcile('main');s.statistics.enable('main',true);s.updatePreferences({connection:'subscription',model:'claude-opus-5-5'});return s;};
const turn=(s,user='User 拥抱了 Claude。',assistant='他们仍然抱在一起。',c='main')=>{const t=s.begin(undefined,user,c);s.complete(t.id,assistant,'test',null);return s.get(t.id);};
const event=(patch={})=>({kind:'hug',source:'s1',span:'q1',ordinal:1,continuation:'',uncertain:false,reason:'一次持续的拥抱',...patch});
test('counts are conversation-scoped, retry-idempotent, and ambiguities stay outside accepted totals',t=>{
 const s=setup(t),other=s.newConversation('另一个故事').id;turn(s);turn(s,'他们拥抱','结束',other);const batch=s.statistics.batch('main');
 s.statistics.finish('main',batch,[event(),event({kind:'apology',uncertain:true})]);s.statistics.finish('main',batch,[event()]);
 const a=s.statistics.summary('main');assert.equal(a.counts.hug.count,1);assert.equal(a.counts.apology.count,0);assert.equal(a.counts.apology.pending,1);assert.equal(s.statistics.summary(other).counts.hug.count,0);assert.equal(a.coverage.pending,0);
 const id=s.statistics.entries('main','apology')[0].id;s.statistics.decide('main',id,'accepted',a.revision);assert.equal(s.statistics.summary('main').counts.apology.count,1);
 assert.throws(()=>s.statistics.decide(other,id,'accepted',s.statistics.summary(other).revision));
});
test('cross-batch continuation references one episode; foreign and invented IDs cannot merge',t=>{
 const s=setup(t);turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event()]);const id=s.statistics.entries('main','hug')[0].id;turn(s,'她还在他怀里','继续拥抱');const batch=s.statistics.batch('main');
 assert.throws(()=>s.statistics.finish('main',batch,[event({continuation:'fake'})]));assert.equal(s.statistics.summary('main').coverage.pending,2);
 s.statistics.finish('main',batch,[event({continuation:'e1'})]);assert.equal(s.statistics.summary('main').counts.hug.count,1);
});
test('manual memory cards and selections never become duplicated statistic sources',t=>{
 const s=setup(t),t1=turn(s);s.memory.stageSelection('main',{turnId:t1.id,role:'user',text:'拥抱'});s.memory.captureUser('main',t1.id);s.memory.put('main',{kind:'canon',title:'习惯',body:'她不爱哭',key:'anna.cry'});
 const sources=s.statistics.batch('main');assert.equal(sources.length,2);assert.equal(s.statistics.summary('main').coverage.total,2);
});
test('long text overlap is counted once and all original characters remain covered',t=>{
 const s=setup(t),body='x'.repeat(5990)+'一个拥抱'+'y'.repeat(7400);turn(s,body,'结束');const batch=s.statistics.batch('main'),user=batch.filter(s=>s.role==='user');assert.equal(behaviorPayload(user).flatMap(s=>s.spans.map(q=>q.text)).join(''),body);
});
test('source edits invalidate statistics and requeue the suffix without mutating memory checkpoints',t=>{
 const s=setup(t),first=turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event()]);turn(s,'她道歉了','接受');s.statistics.finish('main',s.statistics.batch('main'),[event({kind:'apology'})]);
 s.changeMessage(first.id,'assistant','edit','他们没有继续拥抱。',first.revision);
 const a=s.statistics.summary('main');assert.equal(a.counts.hug.count,1);assert.equal(a.counts.apology.count,0);assert.ok(a.coverage.pending>0);
});
test('regeneration invalidates old assistant events and downstream story statistics',t=>{
 const s=setup(t),first=turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event({source:'s2'})]);turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event()]);
 s.regenerate(first.id,first.revision);const a=s.statistics.summary('main');assert.equal(a.counts.hug.count,0);assert.throws(()=>s.statistics.finish('main',[{id:'invalid'}],[event()]));
});
test('user decisions persist across rescans; concurrent manual correction requires current revision',t=>{
 const s=setup(t);turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event()]);let state=s.statistics.summary('main');const id=s.statistics.entries('main','hug')[0].id;
 s.statistics.decide('main',id,'ignored',state.revision);state=s.statistics.summary('main');assert.equal(state.counts.hug.count,0);s.statistics.correct('main','hug',4,state.revision);assert.equal(s.statistics.summary('main').counts.hug.count,4);assert.throws(()=>s.statistics.correct('main','hug',9,state.revision));
 turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event()]);assert.equal(s.statistics.summary('main').counts.hug.count,5);
});
test('same model request writes memory and statistics, while invalid statistics cannot undo memory',async t=>{
 const s=setup(t);turn(s);let calls=0,bad=true;
 const curator=createCurator({store:s,isChatBusy:()=>false,provider:async args=>{calls++;const data=JSON.parse(args.messages[0].content);assert.ok(data.statistics);return {text:JSON.stringify({cards:[{kind:'event',title:'拥抱',body:'User 拥抱了 Claude。',key:'hug.first',evidence:[{source:'s1',quote_id:'q1'}]}],behaviors:[event({span:bad?'q999':'q1'})]}),model:args.model};}});
 assert.equal((await curator.run('main',true)).saved,1);assert.equal(s.memory.queueStatus('main').pending,0);assert.equal(s.statistics.summary('main').coverage.pending,2);assert.equal(s.memory.list('main').length,1);assert.equal(calls,1);
 bad=false;const before=s.memory.export();await curator.statistics('main',true);assert.equal(s.statistics.summary('main').counts.hug.count,1);assert.deepEqual(s.memory.export(),before);assert.equal(calls,2);
});
test('successful joint extraction avoids an extra statistics model call; later memory still writes',async t=>{
 const s=setup(t);turn(s);let calls=0;
 const curator=createCurator({store:s,isChatBusy:()=>false,provider:async args=>{calls++;return {text:JSON.stringify({cards:[],behaviors:[event()]}),model:args.model};}});
 await curator.run('main',true);assert.equal((await curator.statistics('main',true)).empty,true);assert.equal(calls,1);assert.equal(s.statistics.summary('main').counts.hug.count,1);
 s.memory.put('main',{kind:'canon',key:'anna.cry',title:'不爱哭',body:'User 不爱哭。'});turn(s);await curator.run('main',true);assert.equal(calls,2);assert.equal(s.memory.queueStatus('main').pending,0);assert.equal(s.statistics.summary('main').counts.hug.count,2);
});
test('statistics failures have bounded retries and never rewind memory or change provider',async t=>{
 const s=setup(t);turn(s);let calls=0;const curator=createCurator({store:s,isChatBusy:()=>false,provider:async args=>{calls++;assert.equal(args.connection,'subscription');assert.equal(args.model,'claude-sonnet-4-6');throw Error('temporary');}});
 for(let i=0;i<3;i++)assert.ok((await curator.statistics('main',true)).error);assert.equal((await curator.statistics('main')).paused,true);assert.equal(calls,3);assert.equal(s.memory.queueStatus('main').pending,2);assert.equal(s.statistics.summary('main').coverage.pending,2);
});
test('read-only Claude tool reads only bound conversation and never invokes model or writes counts',t=>{
 const s=setup(t),other=s.newConversation('另一条').id;turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event()]);assert.ok(toolDefinitions(true,{}).some(t=>t.name==='get_story_statistics'));
 const result=executeTool(s,'get_story_statistics',{conversation:'main'},true,{conversation:other});assert.equal(result.counts.hug.count,0);assert.throws(()=>executeTool(s,'get_story_statistics',{},true,{}));
});
test('statistics endpoints require CSRF for mutations and reject cross-story evidence',async t=>{
 const s=setup(t);turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event()]);const other=s.newConversation('另一条').id,id=s.statistics.entries('main','hug')[0].id;
 const app=createApp({store:s,provider:async()=>{throw Error('must not call');},modelProvider:async()=>[]});await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>app.close(r)));const base='http://127.0.0.1:'+app.address().port;
 assert.equal((await fetch(base+'/api/story-statistics?conversation=main')).status,200);assert.notEqual((await fetch(base+'/api/story-statistics?conversation='+other+'&source='+id)).status,200);
 assert.equal((await fetch(base+'/api/story-statistics',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({conversation:'main',action:'correct',kind:'hug',total:99,revision:1})})).status,403);
});


test('mixed confirmed and pending events of the same category aggregate separately',t=>{const s=setup(t);turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event({uncertain:true}),event({ordinal:2})]);const a=s.statistics.summary('main');assert.equal(a.counts.hug.count,1);assert.equal(a.counts.hug.pending,1);});

test('manual corrections still reach the requested total after ignored events reduce the baseline',t=>{const s=setup(t);turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event(),event({ordinal:2})]);let state=s.statistics.summary('main');s.statistics.correct('main','hug',0,state.revision);state=s.statistics.summary('main');s.statistics.decide('main',s.statistics.entries('main','hug')[0].id,'ignored',state.revision);state=s.statistics.summary('main');s.statistics.correct('main','hug',5,state.revision);assert.equal(s.statistics.summary('main').counts.hug.count,5);});

test('a malformed joint response falls back to memory-only on the next attempt, on the same provider',async t=>{const s=setup(t);turn(s);let calls=0;const curator=createCurator({store:s,isChatBusy:()=>false,provider:async args=>{calls++;assert.equal(args.connection,'subscription');const data=JSON.parse(args.messages[0].content);if(calls===1){assert.ok(data.statistics);return{text:'invalid JSON'};}assert.equal(data.statistics,undefined);return{text:'{"cards":[]}',model:args.model};}});assert.ok((await curator.run('main',true)).error);assert.equal((await curator.run('main',true)).saved,0);assert.equal(s.memory.queueStatus('main').pending,0);assert.equal(s.statistics.summary('main').coverage.pending,2);});

test('subscription statistics can repair bad evidence inside the same bounded call before acceptance',()=>{const context={sources:[{id:'s1',spans:[{id:'q1'}]}],recent:[]};const output=createSubscriptionMemoryOutput('memory:statistics',{format:{type:'json_schema',schema:{type:'object'}}},v=>validateBehaviorReferences(context,v.behaviors));assert.throws(()=>output.submit({cards:[],behaviors:[event({span:'q9'})]}),/q1/);assert.throws(()=>output.text());output.submit({cards:[],behaviors:[event()]});assert.equal(JSON.parse(output.text()).behaviors.length,1);});

test('old episodes outside the preceding source window cannot absorb a new scene',t=>{
 const s=setup(t);turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event()]);
 for(let i=0;i<3;i++){turn(s,'次日两人各自上班。','晚上讨论晚餐。');s.statistics.finish('main',s.statistics.batch('main'),[]);}
 turn(s,'几天后，他们重新拥抱。','这次拥抱很短，随后松开。');const batch=s.statistics.batch('main');
 assert.deepEqual(s.statistics.context('main',batch).recent,[]);
 assert.throws(()=>s.statistics.finish('main',batch,[event({continuation:'e1'})]));
 s.statistics.finish('main',batch,[event()]);assert.equal(s.statistics.summary('main').counts.hug.count,2);
});
test('an actual long episode stays linked through adjacent evidence, not through its ancient root',t=>{
 const s=setup(t);turn(s);s.statistics.finish('main',s.statistics.batch('main'),[event()]);
 for(let i=0;i<5;i++){turn(s,'同一次拥抱仍在继续。','两人没有松开。');const batch=s.statistics.batch('main');assert.equal(s.statistics.context('main',batch).recent.length,1);s.statistics.finish('main',batch,[event({continuation:'e1'})]);}
 assert.equal(s.statistics.summary('main').counts.hug.count,1);
 turn(s,'他们松开后各自去上班。次日重逢又抱了一次。','随后松开。');s.statistics.finish('main',s.statistics.batch('main'),[event()]);assert.equal(s.statistics.summary('main').counts.hug.count,2);
});

test('episode end evidence keeps a multi-source episode available for the next batch',t=>{
 const s=setup(t);for(let i=0;i<4;i++)turn(s,'他们在同一次拥抱里。','还没有松开。');const batch=s.statistics.batch('main');
 s.statistics.finish('main',batch,[event({end_source:'s8',end_span:'q1'})]);turn(s);const next=s.statistics.batch('main');assert.equal(s.statistics.context('main',next).recent.length,1);
 s.statistics.finish('main',next,[event({continuation:'e1'})]);assert.equal(s.statistics.summary('main').counts.hug.count,1);
});
test('overlapping same-kind episode intervals cannot count a beginning and ending separately',t=>{
 const s=setup(t);turn(s);turn(s);const batch=s.statistics.batch('main');
 assert.throws(()=>s.statistics.finish('main',batch,[event({end_source:'s4',end_span:'q1'}),event({source:'s2',end_source:'s3',end_span:'q1'})]));assert.equal(s.statistics.summary('main').counts.hug.count,0);assert.equal(s.statistics.summary('main').coverage.pending,4);
});
test('clear continuation resolves an earlier uncertain event and displays the actual supporting source',t=>{
 const s=setup(t);turn(s,'似乎有道歉的意思。','无法确定。');s.statistics.finish('main',s.statistics.batch('main'),[event({kind:'apology',uncertain:true})]);
 turn(s,'他明确为刚才的行为道歉。','接受了。');const batch=s.statistics.batch('main');s.statistics.finish('main',batch,[event({kind:'apology',continuation:'e1',reason:'明确道歉'})]);
 const a=s.statistics.summary('main');assert.equal(a.counts.apology.count,1);assert.equal(a.counts.apology.pending,0);const item=s.statistics.entries('main','apology')[0];assert.match(s.statistics.source('main',item.id).text,/明确/);
});

test('automatic statistics can pass sources whose memory retries are exhausted without changing memory',async t=>{
 const s=setup(t);turn(s);let calls=0;
 const broken=createCurator({store:s,isChatBusy:()=>false,provider:async()=>{throw Error('synthetic extraction failure');}});
 for(let i=0;i<3;i++)assert.ok((await broken.run('main',true)).error);
 assert.equal(s.memory.status('main').pausedSources,2);
 const before=s.memory.export();
 const repaired=createCurator({store:s,isChatBusy:()=>false,provider:async args=>{calls++;return {model:args.model,text:JSON.stringify({cards:[],behaviors:[event()]})};}});
 const result=await repaired.statistics('main');assert.equal(result.processed,2);assert.equal(calls,1);assert.equal(s.statistics.summary('main').counts.hug.count,1);assert.deepEqual(s.memory.export(),before);
 turn(s,'新的拥抱','结束');assert.equal((await repaired.statistics('main')).queued,true);assert.equal(calls,1);
});


test('pending-first ledger pages include older undecided items and ignored choices stay resolved',t=>{
 const s=setup(t);for(let i=0;i<65;i++){turn(s,'场景 '+i,'确认结束 '+i);s.statistics.finish('main',s.statistics.batch('main'),[event({kind:i%2?'hug':'promise',uncertain:i===0||i===64,reason:'记录 '+i})]);}
 let entries=s.statistics.entries('main','all',Number.MAX_SAFE_INTEGER,'pending');assert.equal(entries[0].reason,'记录 64');assert.equal(entries[1].reason,'记录 0');assert.equal(entries[2].reason,'记录 63');
 const page=entries.slice(0,50),next=s.statistics.entries('main','all',page.at(-1).seq,'pending');assert.equal(new Set([...page,...next].map(e=>e.id)).size,65);
 const ignored=entries[0];s.statistics.decide('main',ignored.id,'ignored',s.statistics.summary('main').revision);assert.equal(s.statistics.summary('main').counts.promise.pending,1);
 entries=s.statistics.entries('main','all',Number.MAX_SAFE_INTEGER,'pending');assert.equal(entries[0].reason,'记录 0');assert.equal(entries.find(e=>e.id===ignored.id).status,'ignored');
 s.statistics.decide('main',entries[0].id,'accepted',s.statistics.summary('main').revision);assert.equal(s.statistics.summary('main').counts.promise.pending,0);assert.equal(s.statistics.entries('main','all')[0].reason,'记录 64');
});
