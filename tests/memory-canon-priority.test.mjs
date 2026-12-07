import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createStoryMemory} from '../server/story-memory.mjs';

// Synthetic facts and sources only. No app, provider, service, or persistent database.
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE conversations(id TEXT PRIMARY KEY,deleted INTEGER NOT NULL DEFAULT 0,persona_json TEXT NOT NULL DEFAULT '{}');
  CREATE TABLE turns(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,conversation_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'complete',user_text TEXT NOT NULL DEFAULT '',assistant_text TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,user_deleted INTEGER NOT NULL DEFAULT 0,assistant_deleted INTEGER NOT NULL DEFAULT 0,proactive INTEGER NOT NULL DEFAULT 0);
  INSERT INTO conversations(id) VALUES ('main'),('other');`);
 const memory=createStoryMemory(db);memory.reconcile('main');memory.reconcile('other');let clock=0;
 const put=(body,options={})=>{
  const card=memory.put(options.conversation||'main',{kind:'canon',key:randomUUID(),title:'Synthetic constraint',body,...options});
  const at=new Date(Date.UTC(2000,0,1)+clock++*1000).toISOString();
  db.prepare('UPDATE story_cards SET created_at=?,updated_at=? WHERE id=?').run(at,at,card.id);
  db.prepare('UPDATE story_card_lifecycle SET updated_at=? WHERE card_id=?').run(at,card.id);
  return card;
 };
 const bury=()=>{for(let i=0;i<40;i++)put('SceneCue unrelated synthetic event '+i+' '+('event detail '.repeat(18)),{kind:'event',title:'SceneCue event '+i,salience:'core'});};
 const turn=(user='',assistant='')=>{
  const id=randomUUID();db.prepare("INSERT INTO turns(id,conversation_id,user_text,assistant_text,created_at) VALUES (?,'main',?,?,?)").run(id,user,assistant,new Date().toISOString());return {id};
 };
 return {db,memory,put,bury,turn};
}
const includes=(rows,id)=>rows.some(row=>row.id===id);

test('pinned locked core canon survives more than 32 pinned events for short and structured scene queries',t=>{
 const f=fixture(t),body=('Confirmed synthetic age and education constraints. '+('Full detail preserved. '.repeat(14))).trim(),target=f.put(body,{salience:'core'});
 // Persist the original dates: recent edit time must not be necessary for priority.
 f.bury();
 // More than 32 equally locked pinned memories also defeat the old SQL shortlist.
 for(let i=0;i<40;i++){const old=f.put('SceneCue auxiliary fixed fact '+i,{title:'Auxiliary fixed fact '+i});f.db.prepare("UPDATE story_card_lifecycle SET activity='pinned' WHERE card_id=?").run(old.id);}
 f.turn('previous synthetic message','SceneCue is the current synthetic setting.');const current=f.turn('嗯');
 for(const query of ['嗯','继续','我知道了','晚安','Synthetic person几岁'])for(const options of [{},{sceneTurnId:current.id}]){
  const rows=f.memory.context('main',query,options),found=rows.find(r=>r.id===target.id);
  assert.ok(found,query+' must retain the explicitly marked fixed constraint');assert.equal(found.text,body);assert.ok(JSON.stringify(rows).length<=9000);
 }
 const recalled=f.memory.recall('main','SceneCue',12,{includeCold:false});assert.ok(recalled.every(r=>r.id!==target.id),'core priority must not change keyword recall ordering');
});

test('normal activity, cold, review, invalid, archived and unlocked cards do not receive core priority',t=>{
 for(const variant of ['normal','cold','review','invalid','archived','unlocked']){
  const f=fixture(t),target=f.put('Excluded synthetic constraint '+variant,{salience:'core'});f.bury();
  if(['normal','cold'].includes(variant))f.db.prepare('UPDATE story_card_lifecycle SET activity=? WHERE card_id=?').run(variant,target.id);
  else if(variant==='unlocked')f.db.prepare('UPDATE story_cards SET locked=0 WHERE id=?').run(target.id);
  else f.db.prepare('UPDATE story_cards SET status=? WHERE id=?').run(variant,target.id);
  const rows=f.memory.context('main','嗯');assert.equal(includes(rows,target.id),false,variant+' must not retain the target ahead of pinned memories');
 }
});

test('core priority stays in its story and does not inject unpinned unrelated identity directory cards',t=>{
 const f=fixture(t),target=f.put('Main story fixed setting.',{salience:'core'}),foreign=f.put('Foreign story fixed setting.',{conversation:'other',salience:'core'});
 const identity=f.put('UnrelatedPerson is a synthetic directory entry.',{kind:'detail',title:'UnrelatedPerson',key:'character.identity.unrelatedperson'});
 f.bury();const rows=f.memory.context('main','嗯');assert.ok(includes(rows,target.id));assert.equal(includes(rows,foreign.id),false);assert.equal(includes(rows,identity.id),false);
 assert.ok(!JSON.stringify(rows).includes('Foreign story'));assert.ok(!JSON.stringify(rows).includes('UnrelatedPerson'));
});

test('core priority preserves the 1600 budget and complete cards without partial text',t=>{
 const f=fixture(t),first=f.put('First complete fixed constraint. '+('x'.repeat(650)),{salience:'core'}),second=f.put('Second complete fixed constraint. '+('y'.repeat(650)),{salience:'core'});
 const oversized=f.put('OVERSIZED '+('z'.repeat(1400)),{salience:'core'});f.bury();
 const bodies=new Map(f.db.prepare('SELECT id,body FROM story_cards').all().map(r=>[r.id,r.body]));
 const rows=f.memory.context('main','嗯'),fixed=rows.filter(r=>[first.id,second.id,oversized.id].includes(r.id));
 assert.equal(fixed.length,1,'two full synthetic fixed cards exceed the same 1600 core cap');assert.equal(includes(rows,oversized.id),false,'oversized core card must not be truncated to fit');
 assert.ok(fixed.reduce((n,r)=>n+JSON.stringify(r).length+1,0)<=1600);assert.ok(JSON.stringify(rows).length<=9000);for(const row of rows)assert.equal(row.text,bodies.get(row.id));
});
