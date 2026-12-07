import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {converse,executeTool} from '../server/space.mjs';

test('ordinary chats never inject retired weekly reminders; voluntary writing still works',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 let calls=0;
 const provider=async args=>{calls++;assert.doesNotMatch(JSON.stringify([args.system,args.messages]),/可选的写作轻提示|到了偶尔回望一下的时候/);return{text:'Hello',model:'fixture'};};
 for(let i=0;i<2;i++)await converse({store,provider,model:'fixture',settings:store.preferences(),conversation:'main',messages:[{role:'user',content:'Hello'}]});
 assert.equal(calls,2);assert.equal(store.activity().filter(r=>r.action.startsWith('nudge_')).length,0);
 assert.equal(store.entries('diary').length+store.entries('note').length,0);
 const args={text:'A quiet moment.',color:'rose'};
 executeTool(store,'write_note',args,false,{conversation:'main'});
 assert.equal(executeTool(store,'write_note',args,false,{conversation:'main'}).duplicate,true);
 assert.equal(store.entries('note').length,1);
});
