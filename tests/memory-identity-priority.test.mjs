import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createStoryMemory} from '../server/story-memory.mjs';
import {indexedCards} from '../server/memory-index.mjs';
import {sceneRetrievalQuery} from '../server/scene-retrieval.mjs';

// No provider or production Store: all records are synthetic in fresh memory DBs.
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE conversations(id TEXT PRIMARY KEY,deleted INTEGER NOT NULL DEFAULT 0,persona_json TEXT NOT NULL DEFAULT '{}');
  CREATE TABLE turns(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,conversation_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'complete',user_text TEXT NOT NULL DEFAULT '',assistant_text TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,user_deleted INTEGER NOT NULL DEFAULT 0,assistant_deleted INTEGER NOT NULL DEFAULT 0,proactive INTEGER NOT NULL DEFAULT 0);
  INSERT INTO conversations(id) VALUES ('main'),('other');`);
 const memory=createStoryMemory(db);memory.reconcile('main');memory.reconcile('other');
 const put=(title,body=title,options={})=>memory.put(options.conversation||'main',{kind:'detail',key:randomUUID(),title,body,...options});
 const identity=(name,body='独立身份资料。',options={})=>put(name,body,{key:'character.identity.'+name,...options});
 const search=(query,options={})=>indexedCards(db,'main',query,80,options);
 const scene=(user='',assistant='Claude User 在机场打电话。')=>sceneRetrievalQuery(user,assistant,{valid:1,title:'User Claude 通话',body:'机场通话。'});
 return {db,memory,put,identity,search,scene};
}

test('explicit user alias retains its identity above more than twelve scene-heavy events',t=>{
 const f=fixture(t),profile=f.identity('Orin');
 for(let i=0;i<30;i++)f.put('旧事件 '+i,'Orin Claude User 在机场打电话，机场通话旧事件编号 '+i);
 const hits=f.search(f.scene('Orin'));
 assert.equal(hits[0].id,profile.id);assert.ok(hits.slice(0,12).some(r=>r.id===profile.id));
 const turn=randomUUID();f.db.prepare("INSERT INTO turns(id,conversation_id,user_text,status,created_at) VALUES (?,'main','Orin','pending',?)").run(turn,new Date().toISOString());
 f.memory.put('main',{kind:'state',key:'story.current_scene',title:'User Claude 通话',body:'机场通话。'});
 const context=f.memory.context('main','Orin',{sceneTurnId:turn});
 assert.ok(context.some(r=>r.id===profile.id));assert.ok(JSON.stringify(context).length<=9000);
 assert.equal(context.find(r=>r.id===profile.id).text,profile.body);
});

test('explicit event rare words outrank the identity-only alias match',t=>{
 const f=fixture(t),profile=f.identity('Orin'),target=f.put('Orin的锁屏原话','Orin 锁屏 AmberReceipt 是某一历史事件的明确细节。');
 for(let i=0;i<30;i++)f.put('辅助事件 '+i,'Orin Claude User 在机场通话 '+i);
 const hits=f.search(f.scene('Orin 锁屏 AmberReceipt'));
 assert.equal(hits[0].id,target.id);assert.ok(hits.some(r=>r.id===profile.id));
});

test('short exact aliases stay scoped to their own entity and conversation',t=>{
 const f=fixture(t),short=f.identity('An'),long=f.identity('User'),han=f.identity('李'),foreign=f.identity('An','另一对话的同名身份。',{conversation:'other'});
 assert.equal(f.search(f.scene('An'))[0].id,short.id);
 assert.equal(f.search(f.scene('User'))[0].id,long.id);
 assert.equal(f.search(f.scene('李'))[0].id,han.id);
 assert.ok(!f.search(f.scene('An')).some(r=>r.id===foreign.id));
 const entity=f.db.prepare('SELECT entity_id FROM story_card_entities WHERE card_id=?').get(short.id).entity_id;
 f.db.prepare('INSERT INTO story_entity_aliases VALUES (?,?,?)').run('main','character.identity.alternate',entity);
 assert.equal(f.search(f.scene('Alternate'))[0].id,short.id);
 for(let i=0;i<20;i++)f.put('无关资料 '+i,'独立无关资料编号 '+i);
 const turn=randomUUID();f.db.prepare("INSERT INTO turns(id,conversation_id,user_text,status,created_at) VALUES (?,'main','An','pending',?)").run(turn,new Date().toISOString());
 assert.ok(f.memory.context('main','An',{sceneTurnId:turn}).some(r=>r.id===short.id));
});

test('several explicit user names retain their identity cards amid assistant noise',t=>{
 const f=fixture(t),one=f.identity('Orin'),two=f.identity('Pella');
 for(let i=0;i<30;i++)f.put('噪声 '+i,'Orin Pella Claude User 机场 通话 '+i);
 const hits=f.search(f.scene('Orin Pella','Orin Pella Claude User 机场 通话 '.repeat(20)));
 assert.deepEqual(new Set(hits.slice(0,2).map(r=>r.id)),new Set([one.id,two.id]));
});

test('names supplied only by scene/assistant do not receive user alias priority',t=>{
 const f=fixture(t),profile=f.identity('Orin','无当前场景关键词的既有身份。'),event=f.put('现场旧事','Orin Claude User 在机场打电话。');
 const hits=f.search(f.scene('继续','Orin Claude User 在机场打电话。'));
 assert.equal(hits[0].id,event.id);assert.ok(hits.findIndex(r=>r.id===profile.id)>0);
});

test('cold and review identity cards remain excluded from automatic context',t=>{
 const f=fixture(t),cold=f.identity('Orin'),review=f.identity('Pella','未确认身份。',{status:'review'});
 const meta=f.memory.lifecycle.enrich(cold).lifecycle;
 f.memory.lifecycle.edit('main',{id:cold.id,action:'lifecycle-activity',activity:'cold',lifecycleRevision:meta.revision});
 assert.ok(!f.search(f.scene('Orin Pella'),{includeCold:false}).some(r=>[cold.id,review.id].includes(r.id)));
 assert.ok(f.search(f.scene('Orin'),{includeCold:true}).some(r=>r.id===cold.id));
 assert.ok(!f.memory.recall('main','Pella').some(r=>r.id===review.id));
});

test('plain string recall ordering still uses its existing relevance and stable candidate ties',t=>{
 const f=fixture(t),profile=f.identity('Orin'),event=f.put('稀有事件','Orin AmberReceipt 锁屏独有资料。');
 for(let i=0;i<20;i++)f.put('同名事件 '+i,'Orin Claude User 机场 '+i);
 assert.equal(f.search('Orin')[0].id,profile.id);
 assert.equal(f.search('Orin AmberReceipt')[0].id,event.id);
 assert.equal(f.memory.recall('main','Orin')[0].id,profile.id);
});
