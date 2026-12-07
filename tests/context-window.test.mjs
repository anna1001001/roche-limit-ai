import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const add=(s,n)=>{const t=s.begin(undefined,`USER-${n}:`+'x'.repeat(990));return t;};
test('long chat reuses prefixes across turns, rebuilds in batches and remains bounded',()=>{
 const s=openStore(':memory:');s.updatePreferences({contextWindowApi:'legacy'});let heads=[],previous;
 try{for(let i=0;i<80;i++){const t=add(s,i),messages=s.context(t);heads.push(messages[0].content);
 assert.ok(messages.reduce((n,m)=>n+m.content.length,0)<=36000);
 if(previous&&messages[0].content===previous[0].content)assert.deepEqual(messages.slice(0,previous.length),previous);
 s.complete(t.id,'y'.repeat(1000),'test',null);previous=messages;
 }assert.ok(new Set(heads).size<15,`too many rebuilds: ${new Set(heads).size}`);
 }finally{s.close();}
});
test('window survives restart; editing before anchor excludes discarded future',()=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-anchor-')),path=join(dir,'db.sqlite');let s=openStore(path),turns=[];s.updatePreferences({contextWindowApi:'legacy'});
 try{for(let i=0;i<35;i++){const t=add(s,i);s.context(t);s.complete(t.id,'y'.repeat(1000),'test',null);turns.push(t);}
 const t=add(s,35),before=s.context(t);s.close();s=openStore(path);assert.deepEqual(s.context(s.get(t.id)),before);
 const first=s.get(turns[0].id);s.changeMessage(first.id,'user','edit','NEW BRANCH',first.revision);
 const context=s.context(s.get(first.id));assert.equal(context.length,1);assert.equal(context[0].content,'NEW BRANCH');
 }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});
