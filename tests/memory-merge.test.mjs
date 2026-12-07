import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';
import {containedIn,mergeDraft,mergeNormal,mergedMeta} from '../server/memory-merge.mjs';

// Synthetic story only. Memory stage three, round one
// (docs/memory-stage3-design.md §2, §11: ASTRA D31–D34).
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'merge-test-')),path=join(dir,'s.sqlite'),store=openStore(path),db=new DatabaseSync(path);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const m=store.memory;
 const say=text=>{const x=store.begin(undefined,text);store.complete(x.id,'好。','fixture',null);m.recall('main','');return store.get(x.id);};
 const src=turn=>db.prepare("SELECT id FROM story_sources WHERE turn_id=? AND role='user'").get(turn.id).id;
 const put=(title,body,turn,kind='event')=>m.put('main',{kind,key:'k.'+title,title,body,evidence:turn?[{source:src(turn),quote:body}]:[]});
 const card=id=>db.prepare('SELECT * FROM story_cards WHERE id=?').get(id);
 const open=()=>{m.merges.detect('main');return m.merges.overview('main').candidates;};
 const delivered=q=>m.context('main',q,{record:false,policy:'live'}).map(x=>x.id);
 return {store,db,m,say,src,put,card,open,delivered};
}
const SHORT='周六两人去海边，捡了一袋贝壳。',LONG='周六两人去海边，捡了一袋贝壳。回来路上下了雨，两人躲在便利店门口。';

test('sentences compare after spacing and plain punctuation, but numbers and signs still count',()=>{
 assert.ok(containedIn('他们 去了海边。','他们去了海边！还捡了贝壳。'));
 assert.ok(!containedIn('约定金额为1.5万元。','约定金额为15万元。'),'1.5 is not 15');
 assert.ok(!containedIn('温度>30时取消。','温度<30时取消。'));
 assert.equal(mergeNormal('A，B。'),'ab');
 assert.equal(mergeDraft('甲去了海边。','甲去了海边。乙也来了。'),'甲去了海边。\n乙也来了。','only sentences not already there are appended, in order');
 assert.equal(mergeDraft(LONG,SHORT),LONG,'a contained card adds nothing');
});

test('detection: a contained pair is suggested; plans, identity and secret-marked cards never merge',t=>{
 const {m,say,put,open}=fixture(t);
 const keep=put('海边回程',LONG,say(LONG)),inner=put('海边',SHORT,say(SHORT));
 put('海边计划',SHORT+'下周再去。',say(SHORT+'下周再去。'),'plan');
 const marked=put('海边秘密',SHORT+'贝壳里藏着纸条。',say(SHORT+'贝壳里藏着纸条。'));m.knowledge.proposeSecret('main',{cardId:marked.id});
 const list=open();assert.equal(list.length,1,'only the event pair');
 const [c]=list;assert.equal(c.class,'contained');assert.equal(c.autoEligible,false,'separate passages: contained text alone is no proof of one event (ASTRA M01)');assert.equal(c.keepId,keep.id);
 assert.deepEqual(c.cards.map(x=>x.id).sort(),[keep.id,inner.id].sort());assert.equal(c.draft.body,LONG,'the kept text is unchanged');
 assert.equal(m.list('main').filter(x=>x.status==='active').length,4,'detection never writes memory');
});

test('a merge User confirms: kept text, evidence union, absorbed card archived and suppressed, references moved, recency kept',t=>{
 const {store,db,m,say,src,put,card,open,delivered}=fixture(t);
 const t1=say(LONG),t2=say(SHORT),keep=put('海边回程',LONG,t1),inner=put('海边',SHORT,t2);
 db.prepare("INSERT INTO story_selection_jobs(id,conversation,request_key,payload,state,card_id,created_at) VALUES ('job','main','k','{}','done',?,'2026-10-25')").run(inner.id);
 db.prepare("INSERT INTO tool_receipts(turn_id,source_hash,action,outcome,entry_id,detail) VALUES (?,?,?,?,?,?)").run(t2.id,'h','remember','ok',inner.id,'');
 const before=card(keep.id),[c]=open();
 const merged=m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'});
 assert.equal(merged.state,'applied');assert.equal(merged.undoable,true);
 const k=card(keep.id),gone=card(inner.id);
 assert.equal(k.body,LONG);assert.equal(k.updated_at,before.updated_at,'housekeeping does not make it look new');
 assert.equal(gone.status,'archived');assert.match(gone.reason,new RegExp('merge:'+merged.id));
 assert.deepEqual(db.prepare('SELECT source_id FROM story_evidence WHERE card_id=? ORDER BY source_id').all(keep.id).map(x=>x.source_id),[src(t1),src(t2)].sort());
 assert.ok(db.prepare('SELECT 1 FROM story_suppressed WHERE conversation=? AND body=?').get('main',SHORT));
 assert.equal(db.prepare("SELECT card_id FROM story_selection_jobs WHERE id='job'").get().card_id,keep.id);
 assert.equal(db.prepare("SELECT entry_id FROM tool_receipts WHERE action='remember'").get().entry_id,keep.id);
 const ids=delivered('海边的贝壳');assert.ok(ids.includes(keep.id)&&!ids.includes(inner.id),'the absorbed card is never delivered');
 assert.equal(open().length,0,'merged cards do not merge again (no nesting)');
});

test('undo restores both by appending revisions, takes back the added evidence, suppression and references; an edited kept card stops it',t=>{
 const {db,m,say,src,put,card,open}=fixture(t);
 const t1=say(LONG),t2=say(SHORT),keep=put('海边回程',LONG,t1),inner=put('海边',SHORT,t2);
 db.prepare("INSERT INTO story_selection_jobs(id,conversation,request_key,payload,state,card_id,created_at) VALUES ('job','main','k','{}','done',?,'2026-10-25')").run(inner.id);
 let [c]=open();let merged=m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'});const innerAfter=card(inner.id).revision;
 const undone=m.merges.undo('main',{id:merged.id,revision:merged.revision});
 assert.equal(undone.state,'undone');assert.deepEqual(undone.restored,[inner.id]);assert.equal(undone.keepRestored,true);
 assert.equal(card(inner.id).status,'active');assert.equal(card(inner.id).revision,innerAfter+1,'restoring appends, it never rewinds');
 assert.deepEqual(db.prepare('SELECT source_id FROM story_evidence WHERE card_id=?').all(keep.id).map(x=>x.source_id),[src(t1)]);
 assert.ok(!db.prepare('SELECT 1 FROM story_suppressed WHERE conversation=? AND body=?').get('main',SHORT));
 assert.equal(db.prepare("SELECT card_id FROM story_selection_jobs WHERE id='job'").get().card_id,inner.id);
 assert.throws(()=>m.merges.undo('main',{id:merged.id,revision:undone.revision}),/已经撤销/,'idempotent');
 // Merge again, then User edits the kept card: undo stops and hands it to her.
 [c]=open();merged=m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'});
 const k=card(keep.id);m.edit('main',{id:keep.id,revision:k.revision,action:'edit',title:k.title,body:k.body+'她把贝壳摆在窗台上。'});
 assert.throws(()=>m.merges.undo('main',{id:merged.id,revision:merged.revision}),/手动处理/);
 assert.equal(card(inner.id).status,'archived');
});

test('split-back: when the absorbed card\'s source dies, the kept card returns to its own text and the dead part is gone',t=>{
 const {store,db,m,say,src,put,card,open}=fixture(t);
 const t1=say(LONG),t2=say(SHORT),keep=put('海边回程',LONG,t1),inner=put('海边',SHORT,t2);
 const [c]=open(),merged=m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'});
 store.changeMessage(t2.id,'user','edit','换个话题。',store.get(t2.id).revision);m.recall('main','');
 const k=card(keep.id);assert.equal(k.status,'active','the kept card comes back');assert.equal(k.body,LONG);
 assert.deepEqual(db.prepare('SELECT source_id FROM story_evidence WHERE card_id=?').all(keep.id).map(x=>x.source_id),[src(t1)]);
 assert.equal(card(inner.id).status,'archived','the absorbed card whose text is gone stays out');
 assert.equal(m.merges.overview('main').merges.find(x=>x.id===merged.id).state,'split');
 m.recall('main','');assert.equal(card(keep.id).revision,k.revision,'a second sync changes nothing');
});

test('split-back: when the kept card\'s own source dies, the absorbed card returns and the kept one stays invalid',t=>{
 const {store,m,say,put,card,open}=fixture(t);
 const t1=say(SHORT),t2=say(LONG),inner=put('海边',SHORT,t1),keep=put('海边回程',LONG,t2);
 const [c]=open();assert.equal(c.keepId,keep.id);m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'});
 store.changeMessage(t2.id,'user','edit','换个话题。',store.get(t2.id).revision);m.recall('main','');
 assert.equal(card(keep.id).status,'invalid');assert.equal(card(inner.id).status,'active');
});

test('version checks, no truncation, and "not a duplicate" is remembered until a card changes',t=>{
 const {m,say,put,card,open}=fixture(t);
 const keep=put('海边回程',LONG,say(LONG)),inner=put('海边',SHORT,say(SHORT));
 let [c]=open();
 assert.throws(()=>m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge',body:'长'.repeat(1801)}),/不会截断/);
 const k=card(keep.id);m.edit('main',{id:keep.id,revision:k.revision,action:'edit',title:k.title,body:k.body});
 const r=card(inner.id);m.edit('main',{id:inner.id,revision:r.revision,action:'edit',title:'海边（改）',body:r.body});
 assert.throws(()=>m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'}),/改过了/,'cards changed after the suggestion');
 [c]=open();m.merges.decide('main',{id:c.id,revision:c.revision,decision:'not_duplicate'});
 assert.equal(open().length,0,'remembered');
 const r2=card(inner.id);m.edit('main',{id:inner.id,revision:r2.revision,action:'edit',title:'海边（再改）',body:r2.body});
 assert.equal(open().length,1,'a changed card is judged again');
});

test('M01: sentences are compared whole, so a negated sentence never counts as containing the plain one',()=>{
 assert.equal(containedIn('甲答应乙保密。','并非甲答应乙保密。'),false);
 assert.equal(containedIn('甲答应乙保密。','如果甲答应乙保密，事情会不同。'),false,'a condition is not the fact');
 assert.equal(mergeDraft('并非甲答应乙保密。','甲答应乙保密。'),'并非甲答应乙保密。\n甲答应乙保密。','the draft keeps the other sentence, so User sees the conflict');
});

test('M01: a contained pair is marked for auto merge (shadow) only when both quote the same passage',t=>{
 const {m,db,say,put,open}=fixture(t);
 put('海边回程',LONG,say(LONG));put('海边',SHORT,say(SHORT));
 assert.equal(open()[0].autoEligible,false,'separate passages: no evidence that it is the same event');
 const both='周日两人去了湖边，喂了一群鸭子。回家时天已经黑了。',part='周日两人去了湖边，喂了一群鸭子。';
 const turn=say(both),src=db.prepare("SELECT id FROM story_sources WHERE turn_id=? AND role='user'").get(turn.id).id;
 m.put('main',{kind:'event',key:'k.lake1',title:'湖边',body:both,evidence:[{source:src,quote:both}]});
 m.put('main',{kind:'event',key:'k.lake2',title:'湖边喂鸭',body:part,evidence:[{source:src,quote:part}]});
 assert.ok(open().some(c=>c.autoEligible&&c.cards.some(x=>x.title==='湖边')),'same passage, contained: shadow auto candidate');
});

test('M02: when User changes the kept card\'s lifecycle after a merge, undo stops and keeps her change',t=>{
 const {m,say,put,card,open}=fixture(t);
 const keep=put('海边回程',LONG,say(LONG)),inner=put('海边',SHORT,say(SHORT));
 const [c]=open(),merged=m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'});
 const life=m.list('main').find(x=>x.id===keep.id).lifecycle;
 m.lifecycle.edit('main',{id:keep.id,lifecycleRevision:life.revision,action:'lifecycle-activity',activity:'pinned'});
 assert.equal(m.merges.overview('main').merges[0].undoable,false);
 assert.throws(()=>m.merges.undo('main',{id:merged.id,revision:merged.revision}),/手动处理/);
 assert.equal(m.list('main').find(x=>x.id===keep.id).lifecycle.activity,'pinned','her pin stays');assert.equal(card(inner.id).status,'archived');
});

test('M03: a split-back is all or nothing; after a failure the next sync completes it',t=>{
 const {store,db,m,say,put,card,open}=fixture(t);
 const t1=say(SHORT),t2=say(LONG),inner=put('海边',SHORT,t1),keep=put('海边回程',LONG,t2);
 const [c]=open(),merged=m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'});
 db.exec("CREATE TRIGGER fail_split BEFORE UPDATE OF state ON memory_merges WHEN new.state='split' BEGIN SELECT RAISE(ABORT,'injected'); END;");
 store.changeMessage(t2.id,'user','edit','换个话题。',store.get(t2.id).revision);m.recall('main','');
 assert.equal(card(inner.id).status,'archived','nothing half-restored');assert.equal(m.merges.overview('main').merges.find(x=>x.id===merged.id).state,'applied');
 db.exec('DROP TRIGGER fail_split');m.recall('main','');
 assert.equal(card(inner.id).status,'active');assert.equal(m.merges.overview('main').merges.find(x=>x.id===merged.id).state,'split');
});

// ASTRA M04: a merge recorded before the emphasis check (no afterMeta) is not taken as unchanged.
const oldFormat=(db,id)=>{const r=db.prepare('SELECT keep_before FROM memory_merges WHERE id=?').get(id),before=JSON.parse(r.keep_before);delete before.afterMeta;db.prepare('UPDATE memory_merges SET keep_before=? WHERE id=?').run(JSON.stringify(before),id);};

test('mergedMeta: pinned if either was, cold only if both were, the higher protection, salience and priority',()=>{
 const a={activity:'cold',protected:0,salience:'routine',priority:0},b={activity:'normal',protected:1,salience:'core',priority:1};
 assert.deepEqual(mergedMeta(a,b),{activity:'normal',protected:1,salience:'core',priority:1});
 assert.equal(mergedMeta(a,{...a}).activity,'cold');assert.equal(mergedMeta(a,{...b,activity:'pinned'}).activity,'pinned');
});

test('M04: an old-format merge is checked against the state rebuilt from its own pre-merge snapshots',t=>{
 const {m,db,say,put,card,open}=fixture(t);
 const keep=put('海边回程',LONG,say(LONG)),inner=put('海边',SHORT,say(SHORT));
 let [c]=open(),merged=m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'});oldFormat(db,merged.id);
 assert.equal(m.merges.overview('main').merges[0].undoable,true,'rebuilt and unchanged: undo is offered');
 const life=m.list('main').find(x=>x.id===keep.id).lifecycle;
 m.lifecycle.edit('main',{id:keep.id,lifecycleRevision:life.revision,action:'lifecycle-activity',activity:'pinned'});
 assert.equal(m.merges.overview('main').merges[0].undoable,false);
 assert.throws(()=>m.merges.undo('main',{id:merged.id,revision:merged.revision}),/手动处理/);
 assert.equal(m.list('main').find(x=>x.id===keep.id).lifecycle.activity,'pinned','her pin stays');assert.equal(card(inner.id).status,'archived');
});

test('M04: when an old-format merge has no snapshots either, the state is unknown: undo stops and a split-back keeps the emphasis',t=>{
 const {store,m,db,say,put,card,open}=fixture(t);
 const t1=say(SHORT),t2=say(LONG),inner=put('海边',SHORT,t1),keep=put('海边回程',LONG,t2);
 const [c]=open(),merged=m.merges.decide('main',{id:c.id,revision:c.revision,decision:'merge'});oldFormat(db,merged.id);
 db.prepare("DELETE FROM story_lifecycle_versions WHERE reason=?").run('合并前快照（merge:'+merged.id+'）');
 assert.equal(m.merges.overview('main').merges[0].undoable,false,'unknown is not unchanged');
 assert.throws(()=>m.merges.undo('main',{id:merged.id,revision:merged.revision}),/无法核对/);
 const life=m.list('main').find(x=>x.id===keep.id).lifecycle;
 m.lifecycle.edit('main',{id:keep.id,lifecycleRevision:life.revision,action:'lifecycle-activity',activity:'pinned'});
 store.changeMessage(t2.id,'user','edit','换个话题。',store.get(t2.id).revision);m.recall('main','');
 assert.equal(card(keep.id).status,'invalid');assert.equal(card(inner.id).status,'active','the absorbed card still comes back');
 assert.equal(db.prepare('SELECT activity FROM story_card_lifecycle WHERE card_id=?').get(keep.id).activity,'pinned','the kept card keeps her pin');
});
