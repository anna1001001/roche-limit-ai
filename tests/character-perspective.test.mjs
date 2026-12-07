import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {converse,systemPrompt} from '../server/space.mjs';
import {characterPerspectivePrompt} from '../server/character-perspective.mjs';

// These are request-wiring tests, not claims about a live model's prose.
for (const connection of ['api','subscription','apipod']) test(`perspective boundary survives tool rounds on ${connection}`,async t=>{
  const store=openStore(':memory:');t.after(()=>store.close());
  store.updatePreferences({connection,model:'fixture',eveningWritingEnabled:false,spaceReviewEnabled:false});
  const input='另一座城市，林与同事吃南瓜汤，私下讨论蓝色文件夹。林只发送短信：“下午忙，晚上联系。”';
  const turn=store.begin(undefined,input,'main');
  const before=store.get(turn.id);let calls=0;
  await converse({store,model:'fixture',settings:store.preferences(),conversation:'main',sourceTurnId:turn.id,messages:store.context(turn),provider:async args=>{
    calls++;
    assert.ok(args.system.includes(characterPerspectivePrompt));
    assert.ok(JSON.stringify(args.messages).includes('南瓜汤'),'author scene is preserved, not destructively parsed');
    assert.ok(JSON.stringify(args.messages).includes('下午忙，晚上联系'));
    if(calls===1)return {text:'',model:'fixture',reason:'tool_use',content:[{type:'tool_use',id:'notes-1',name:'read_notes',input:{}}]};
    return {text:'好的，晚上联系。',model:'fixture',reason:'end_turn'};
  }});
  assert.equal(calls,2);
  assert.equal(store.get(turn.id).user_text,before.user_text);
  assert.equal(store.get(turn.id).revision,before.revision);
  assert.equal(store.preferences().persona,'');
});

test('shared boundary remains with Persona, phone background and literary purposes',t=>{
  const store=openStore(':memory:');t.after(()=>store.close());
  for(const purpose of ['chat','phone','writing','proactive','review']){
    const prompt=systemPrompt(store,{...store.preferences(),purpose,characterMonologue:true,persona:'合成性格',activeMode:{name:'合成模式',prompt:'说话简洁'},phoneBackground:'异地场景资料'},false);
    assert.ok(prompt.includes(characterPerspectivePrompt),purpose);
    assert.ok(prompt.indexOf(characterPerspectivePrompt)>prompt.indexOf('说话简洁'));
  }
});
