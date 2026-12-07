import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('one million source characters: bounded retrieval, incremental sync, edit invalidation and restart',t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-million-')),path=join(dir,'test.sqlite');let store=openStore(path);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 store.memory.reconcile('main');const turns=[];const start=performance.now();
 for(let i=0;i<100;i++){const body=('普通剧情段落。'.repeat(1500)).slice(0,9991)+String(i).padStart(3,'0')+'独立线索终章';const turn=store.begin(undefined,body);store.complete(turn.id,'已回应','fixture',null);turns.push(store.get(turn.id));}
 store.memory.reconcile('main');const initialMs=performance.now()-start;
 const db=new DatabaseSync(path);const count=db.prepare('SELECT sum(length(user_text)) n FROM turns').get().n;assert.ok(count>=1000000);
 assert.ok(store.memory.original('main','099独立线索终章').length);assert.ok(store.memory.original('main','000独立线索终章').length);
 for(let i=0;i<600;i++)store.memory.put('main',{kind:i%5===0?'plan':'event',key:'fixture.'+i,title:'情节编号 '+i,body:'这是第 '+i+' 条独立经历，相关人物是测试人物。'+('保留历史事实。'.repeat(20))});
 const unique=store.memory.put('main',{kind:'detail',key:'rare',title:'赤狐与铜钥匙',body:'测试人物把铜钥匙留在山间小屋。'});
 const before=performance.now();for(let i=0;i<100;i++)store.memory.queueStatus('main');const pollMs=performance.now()-before;
 assert.equal(db.prepare('SELECT count(*) n FROM story_dirty').get().n,0);
 const context=store.memory.context('main','铜钥匙');assert.ok(context.some(c=>c.id===unique.id));assert.ok(store.memory.recall('main','我们把铜钥匙放在哪里').some(c=>c.id===unique.id));assert.ok(JSON.stringify(context).length<=9000);assert.ok(context.some(c=>c.type==='plan'&&c.planStatus==='待进行'));
 const last=turns.at(-1),src=store.memory.batch('main');assert.ok(src.reduce((n,s)=>n+s.body.length,0)<=14000);
 db.prepare('UPDATE turns SET assistant_text=? WHERE id=?').run('尾部修订',last.id);assert.equal(db.prepare('SELECT count(*) n FROM story_dirty').get().n,1);store.memory.reconcile('main');assert.equal(store.memory.original('main','099独立线索终章').length,1);assert.ok(store.memory.original('main','尾部修订').length);
 const pending=store.memory.queueStatus('main').pending;db.close();store.close();store=openStore(path);assert.equal(store.memory.queueStatus('main').pending,pending);assert.ok(store.memory.recall('main','铜钥匙').some(c=>c.id===unique.id));
 t.diagnostic(JSON.stringify({sourceCharacters:count,cards:601,initialIngestMs:Math.round(initialMs),hundredIdleSyncMs:Math.round(pollMs),contextCharacters:JSON.stringify(context).length,batchCharacters:src.reduce((n,s)=>n+s.body.length,0)}));
});
test('three failed attempts quarantine sources without marking them processed; fresh sources continue',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());s.memory.reconcile('main');const a=s.begin(undefined,'不能丢失的旧来源');s.complete(a.id,'旧回答','fixture',null);const sources=s.memory.batch('main');
 for(let i=0;i<3;i++)s.memory.failed(s.memory.begin('main',sources),'fixture failure');
 assert.equal(s.memory.batch('main',false,true).length,0);assert.equal(s.memory.status('main').pausedSources,2);assert.equal(s.memory.batch('main').length,2);
 const b=s.begin(undefined,'后续新来源');s.complete(b.id,'新回答','fixture',null);assert.ok(s.memory.batch('main',false,true).every(x=>x.turn_id===b.id));assert.equal(s.memory.queueStatus('main').pending,4);
});
test('failed batches retry bounded chronological prefixes without losing the remainder',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());s.memory.reconcile('main');
 for(let i=0;i<6;i++){const a=s.begin(undefined,'来源 '+i+' '+('测试文本'.repeat(180)));s.complete(a.id,'回答 '+i,'fixture',null);}
 const original=s.memory.batch('main');assert.equal(original.length,12);
 s.memory.failed(s.memory.begin('main',original),'invalid JSON');
 const visited=[];
 while(s.memory.queueStatus('main').pending){const part=s.memory.batch('main');assert.ok(part.length<=4);assert.ok(part.reduce((n,x)=>n+x.body.length,0)<=6000);visited.push(...part.map(x=>x.id));s.memory.finish('main',s.memory.begin('main',part),part,[]);}
 assert.deepEqual(visited,original.map(x=>x.id));assert.equal(s.memory.status('main').pausedSources,0);
});
test('identity names have stable IDs, renaming retains alias lookup, approval supersedes same person only',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());s.memory.reconcile('main');
 const a=s.memory.put('main',{kind:'detail',title:'Nicole：职位说明',body:'原身份',key:'character.identity.nicole-old'});
 s.memory.edit('main',{action:'edit',id:a.id,revision:1,title:'Nico',body:'新显示名'});
 assert.equal(s.memory.recall('main','Nicole')[0].id,a.id);
 const b=s.memory.put('main',{kind:'detail',title:'Nicole',body:'新身份待确认',key:'character.identity.nicole',status:'review'});
 s.memory.edit('main',{action:'approve',id:b.id,revision:b.revision});assert.equal(s.memory.list('main').find(c=>c.id===a.id).status,'superseded');
 assert.equal(s.memory.export().entities.length,1);assert.equal(s.memory.export().entityAliases.length,2);
});
test('completed and cancelled plans remain historical records with explicit outcomes',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());
 for(const action of ['complete-plan','cancel-plan']){const c=s.memory.put('main',{kind:'plan',title:'海边计划',body:'计划去海边',key:action});s.memory.edit('main',{action,id:c.id,revision:c.revision});const updated=s.memory.list('main').find(x=>x.id===c.id);assert.equal(updated.kind,'plan');assert.match(updated.lifecycle.effective_text,action==='complete-plan'?/已确认此计划完成/:/已确认此计划取消/);assert.equal(updated.lifecycle.plan_status,action==='complete-plan'?'completed':'cancelled');assert.equal(s.memory.evidence('main',c.id).lifecycleVersions.length,1);assert.equal(s.memory.lifecycle.plans('main').some(p=>p.id===c.id),false);}
});
