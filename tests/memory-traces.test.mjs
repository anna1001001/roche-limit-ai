import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createStoryMemory} from '../server/story-memory.mjs';
import {persistTrace,listTraces,traceRecord,retrievalPolicyVersion} from '../server/memory-diagnostics.mjs';

// Synthetic, in-memory only. Mirrors the scene-retrieval fixture schema.
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE conversations(id TEXT PRIMARY KEY,deleted INTEGER NOT NULL DEFAULT 0,persona_json TEXT NOT NULL DEFAULT '{}');
  CREATE TABLE turns(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,conversation_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'complete',user_text TEXT NOT NULL DEFAULT '',assistant_text TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,user_deleted INTEGER NOT NULL DEFAULT 0,assistant_deleted INTEGER NOT NULL DEFAULT 0,proactive INTEGER NOT NULL DEFAULT 0);
  INSERT INTO conversations(id) VALUES ('main'),('other');`);
 const memory=createStoryMemory(db);memory.reconcile('main');
 const turn=(user,assistant='',conversation='main')=>{const id=randomUUID();db.prepare('INSERT INTO turns(id,conversation_id,user_text,assistant_text,created_at) VALUES (?,?,?,?,?)').run(id,conversation,user,assistant,new Date().toISOString());return id;};
 return {db,memory,turn};
}

test('a scene reply persists an ID-only retrieval trace that never contains card or query text',t=>{
 const {db,memory,turn}=fixture(t);
 memory.put('main',{kind:'detail',key:'synthetic.teapot',title:'青瓷茶壶的秘密暗格',body:'茶壶底部藏着一枚铜钥匙。'});
 turn('先前一句','上一轮回复');const id=turn('茶壶里藏了什么？');
 memory.context('main','茶壶里藏了什么？',{sceneTurnId:id});
 const [row]=listTraces(db,'main');
 assert.equal(row.turnId,id);assert.equal(row.policy,retrievalPolicyVersion);
 assert.ok(row.decisions.length>0&&row.injected.length>0);
 const raw=db.prepare('SELECT trace FROM memory_retrieval_traces WHERE turn_id=?').get(id).trace;
 for(const secret of ['青瓷茶壶','铜钥匙','茶壶里藏了什么','上一轮回复'])assert.ok(!raw.includes(secret),'trace leaked text: '+secret);
});

test('deleting the turn or the story removes its trace through the database, as old code would delete them',t=>{
 const {db,memory,turn}=fixture(t);
 memory.put('main',{kind:'detail',key:'synthetic.lamp',title:'台灯',body:'台灯是暖黄色的。'});
 const first=turn('台灯是什么颜色？'),second=turn('台灯还亮着吗？');
 memory.context('main','台灯是什么颜色？',{sceneTurnId:first});memory.context('main','台灯还亮着吗？',{sceneTurnId:second});
 assert.equal(listTraces(db,'main').length,2);
 db.prepare('DELETE FROM turns WHERE id=?').run(first);
 assert.deepEqual(listTraces(db,'main').map(r=>r.turnId),[second]);
 db.prepare('DELETE FROM turns WHERE conversation_id=?').run('main');db.prepare('DELETE FROM conversations WHERE id=?').run('main');
 assert.equal(db.prepare('SELECT count(*) n FROM memory_retrieval_traces').get().n,0);
});

test('trace persistence never throws and the record keeps only whitelisted fields',t=>{
 const {db}=fixture(t);
 assert.equal(persistTrace(db,'main',{turnId:'missing-turn',decisions:[]}),false);
 assert.equal(persistTrace(db,'main',null),false);
 const record=traceRecord({turnId:'x',budget:9000,characters:12,candidates:[{id:'c1',revision:2,title:'不应保留',body:'不应保留'}],
  decisions:[{id:'c1',revision:2,stage:'retrieval',cost:40,reason:'included',text:'不应保留'}],injected:['c1'],query:'不应保留',
  semantic:{model:'m',milliseconds:5,candidates:[{id:'c1',revision:2,fingerprint:'f',scores:[0.5],chunk:0,text:'不应保留'}]},
  commitments:{total:3,overflow:1,cards:['c2'],lines:[{id:'c1',revision:2,form:'line',line:'不应保留'}],body:'不应保留'}});
 assert.ok(!JSON.stringify(record).includes('不应保留'));
 assert.deepEqual(record.candidates,[{id:'c1',revision:2}]);
 assert.deepEqual(record.commitments,{total:3,overflow:1,cards:['c2'],lines:[{id:'c1',revision:2,form:'line'}]});
});

test('only the newest 1000 traces are kept',t=>{
 const {db,turn}=fixture(t);
 const ids=[];for(let i=0;i<1003;i++){const id=turn('q'+i);ids.push(id);persistTrace(db,'main',{turnId:id,decisions:[],injected:[]});}
 assert.equal(db.prepare('SELECT count(*) n FROM memory_retrieval_traces').get().n,1000);
});

test('saved traces keep alias metadata only: version, weights, group IDs and the ambiguity count',()=>{
 const record=traceRecord({turnId:'x',aliases:{version:'v1',weights:'a1',groups:['g1'],ambiguous:2,terms:['不应保留']}});
 assert.deepEqual(record.aliases,{version:'v1',weights:'a1',groups:['g1'],ambiguous:2});assert.ok(!JSON.stringify(record).includes('不应保留'));
});
