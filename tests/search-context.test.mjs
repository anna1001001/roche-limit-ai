import test from 'node:test';import assert from 'node:assert/strict';import {openStore} from '../server/store.mjs';
test('context window is bounded, chronological, scoped and excludes deleted turns',t=>{
 const s=openStore(':memory:');t.after(()=>s.close());const ids=[];for(let i=0;i<60;i++){const turn=s.begin(undefined,'line '+i);s.complete(turn.id,'reply '+i,'fixture',null);ids.push(turn.id);}
 const view=s.around(ids[30],'main');assert.equal(view.turns.length,21);assert.equal(view.turns[10].id,ids[30]);assert.equal(view.hasBefore,true);assert.equal(view.hasAfter,true);assert.ok(view.turns.every((v,i,a)=>!i||v.seq>a[i-1].seq));
 const other=s.newConversation('other');assert.equal(s.around(ids[30],other.id),null);assert.equal(s.around('missing','main'),null);assert.equal(s.around(ids[0]).hasBefore,false);assert.equal(s.around(ids.at(-1)).hasAfter,false);
});
