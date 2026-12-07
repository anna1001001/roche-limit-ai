import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../server/store.mjs';

// Synthetic story only. Memory stage three, round four: same-fact conflicts
// (docs/memory-stage3-design.md §5).
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'conflict-test-')),path=join(dir,'s.sqlite'),store=openStore(path),db=new DatabaseSync(path);
 t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const m=store.memory,card=id=>db.prepare('SELECT * FROM story_cards WHERE id=?').get(id);
 const put=(key,title,body,opts)=>m.put('main',{kind:'detail',key,title,body},opts);
 const seen=g=>g.cards.map(x=>({id:x.id,revision:x.revision}));
 return {store,db,m,card,put,seen,list:()=>m.conflicts.groups('main')};
}

test('two active cards with one fact key and different text are a conflict; the same text or a clash from the curator is not',t=>{
 const {store,db,m,put,list}=fixture(t);
 const a=put('detail.pet','宠物','家里养了一只橘猫。'),b=put('detail.pet','宠物','家里养了一只黑狗。');
 put('detail.home','住处','住在海边的小镇。');
 const [g]=list();assert.equal(list().length,1);assert.deepEqual(g.cards.map(x=>x.id).sort(),[a.id,b.id].sort());assert.equal(g.identity,false);
 assert.equal(put('detail.pet','宠物','家里养了一只橘猫。').duplicate,true,'the same text again is a duplicate, not a third side');
 const said='后来搬到山里住了。',x=store.begin(undefined,said);store.complete(x.id,'好。','fixture',null);m.recall('main','');
 const src=db.prepare("SELECT id FROM story_sources WHERE turn_id=? AND role='user'").get(x.id).id;
 const t1=m.put('main',{kind:'detail',key:'detail.home',title:'住处',body:'住在山里。',evidence:[{source:src,quote:said}]},{automatic:true,allowed:[src]});
 assert.equal(t1.status,'review','a clash from the curator waits in 待确认 as before');assert.equal(list().length,1);
 assert.equal(m.status('main').conflicts.length,1,'the memory page gets the queue');
});

test('keep one: the others are replaced, never delivered, the curator will not bring the text back, and User can restore it',t=>{
 const {m,db,put,card,list,seen}=fixture(t);
 const a=put('detail.pet','宠物','家里养了一只橘猫。'),b=put('detail.pet','宠物','家里养了一只黑狗。');
 const [g]=list(),out=m.conflicts.decide('main',{key:g.key,decision:'keep',keepId:b.id,cards:seen(g)});
 assert.equal(out.kept,b.id);assert.equal(card(a.id).status,'superseded');assert.match(card(a.id).reason,/以「宠物」为准（User 确认）/);
 assert.ok(db.prepare('SELECT 1 FROM story_versions WHERE card_id=? AND revision=?').get(a.id,1),'the replaced version is kept');
 assert.equal(list().length,0);
 assert.ok(!m.context('main','宠物 橘猫',{record:false,policy:'live'}).some(x=>x.id===a.id),'not delivered');
 assert.equal(m.put('main',{kind:'detail',key:'detail.pet',title:'宠物',body:'家里养了一只橘猫。'},{automatic:true}).skipped,true,'the curator does not bring it back');
 const r=card(a.id);m.edit('main',{id:r.id,revision:r.revision,action:'approve'});
 assert.equal(card(a.id).status,'active');assert.equal(card(b.id).status,'superseded','restoring it replaces the other, as approving always has');
});

test('both are right is remembered until a card changes; later stays in the queue without counting',t=>{
 const {m,put,card,list,seen}=fixture(t);
 const a=put('detail.job','工作','在书店上班。');put('detail.job','工作','后来换到花店上班。');
 let [g]=list();m.conflicts.decide('main',{key:g.key,decision:'later',cards:seen(g)});
 [g]=list();assert.equal(g.later,true);assert.equal(m.conflicts.open('main'),0,'later is not counted as waiting');
 m.conflicts.decide('main',{key:g.key,decision:'both',cards:seen(g)});assert.equal(list().length,0);
 const r=card(a.id);m.edit('main',{id:r.id,revision:r.revision,action:'edit',title:r.title,body:'一开始在书店上班。'});
 assert.equal(list().length,1,'a changed card asks again');
});

test('a decision on cards that changed since User looked is refused',t=>{
 const {m,put,card,list,seen}=fixture(t);
 const a=put('detail.pet','宠物','家里养了一只橘猫。');put('detail.pet','宠物','家里养了一只黑狗。');
 const [g]=list(),old=seen(g);
 const r=card(a.id);m.edit('main',{id:r.id,revision:r.revision,action:'edit',title:r.title,body:'家里养了两只橘猫。'});
 assert.throws(()=>m.conflicts.decide('main',{key:g.key,decision:'keep',keepId:a.id,cards:old}),/变化|改过/);
 const [g2]=list();assert.throws(()=>m.conflicts.decide('main',{key:g2.key,decision:'keep',keepId:a.id,cards:old}),/改过/);
 assert.equal(card(a.id).status,'active');
});

test('identity cards of one person under different keys are one conflict',t=>{
 const {m,put,list}=fixture(t);
 put('character.identity.RoleA','RoleA','RoleA 是一名医生。');
 const second=put('character.identity.RoleA-2','RoleA','RoleA 是一名老师。');
 const [g]=list();assert.ok(g,'one group');assert.equal(g.identity,true);assert.ok(g.cards.some(x=>x.id===second.id));
});

test('weekly digest: counts what waits for User per story; stale suggestions refresh once, then wait for a change and twelve hours',t=>{
 const {m,put,card}=fixture(t);
 {const d0=m.digest();assert.deepEqual([d0.stories,d0.total],[[],0]);assert.equal(d0.burden.decisions,0);}
 const a=put('detail.pet','宠物','家里养了一只橘猫。');put('detail.pet','宠物','家里养了一只黑狗。');
 const d=m.digest();assert.equal(d.total,1);assert.equal(d.stories[0].conversation,'main');assert.equal(d.stories[0].conflicts,1);assert.equal(d.stories[0].duplicates,0);
 assert.ok(m.staleSuggestions().includes('main'),'never scanned since start');
 m.refreshSuggestions('main');assert.ok(!m.staleSuggestions().includes('main'));
 const r=card(a.id);m.edit('main',{id:r.id,revision:r.revision,action:'edit',title:r.title,body:'家里养了两只橘猫。'});
 assert.ok(!m.staleSuggestions().includes('main'),'a change within twelve hours waits');
});
