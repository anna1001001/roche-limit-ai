import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../server/store.mjs';
import {contextPolicy,estimateTextTokens,estimateMessageText} from '../server/context-window.mjs';
import {validateTaskSettings} from '../server/task-policy.mjs';
import {cachePlan} from '../server/cache-plan.mjs';
import {converse} from '../server/space.mjs';

const add=(store,n,text='情节'.repeat(250))=>{const turn=store.begin(undefined,`U${n} ${text}`);store.complete(turn.id,`A${n} ${text}`,'fixture',null);return turn;};
test('local estimator counts Chinese, astral characters and text documents without counting base64 as text',()=>{
  assert.ok(estimateTextTokens('中文'.repeat(100))>estimateTextTokens('ab'.repeat(100)));
  assert.ok(estimateTextTokens('😀')>0);
  const file=estimateMessageText([{role:'user',content:[{type:'document',title:'file',source:{type:'text',data:'中文'.repeat(1000)}}]}]);
  assert.ok(file.textTokens>=4000);
  const opaque=estimateMessageText([{role:'user',content:[{type:'document',source:{type:'base64',data:'x'.repeat(1000000)}},{type:'image',source:{data:'x'.repeat(1000000)}}]}]);
  assert.equal(opaque.documents,1);assert.equal(opaque.images,1);assert.ok(opaque.textTokens<100);
});
test('connection profiles are independent, validated and bounded for unknown models and background work',()=>{
  const p={model:'claude-opus-5-5',contextWindowApi:'legacy',contextWindowApipod:'extended',contextWindowSubscription:'balanced'};
  assert.equal(contextPolicy({...p,connection:'api'}).unit,'characters');
  assert.equal(contextPolicy({...p,connection:'apipod'}).maximum,150000);
  assert.equal(contextPolicy({...p,connection:'subscription'}).maximum,120000);
  assert.equal(contextPolicy({...p,model:'unknown',connection:'apipod'}).maximum,96000);
  assert.equal(contextPolicy({...p,connection:'subscription'},{purpose:'proactive'}).maximum,36000);
  for(const value of [null,[],{},'huge',999])assert.throws(()=>validateTaskSettings({contextWindowApi:value}));
  assert.deepEqual(validateTaskSettings({contextWindowApipod:'legacy'}),{contextWindowApipod:'legacy'});
});
test('expanded policy takes effect immediately, survives restart, and switching down really shrinks',()=>{
  const dir=mkdtempSync(join(tmpdir(),'roche-window-budget-')),path=join(dir,'db.sqlite');let s=openStore(path);
  try{
    s.updatePreferences({model:'claude-opus-5-5',contextWindowApi:'legacy'});
    for(let n=0;n<100;n++)add(s,n);
    const current=s.begin(undefined,'下一幕'),before=s.context(current),old=s.contextInfo(current.id);
    s.updatePreferences({contextWindowApi:'balanced'});const expanded=s.context(current),info=s.contextInfo(current.id);
    assert.ok(expanded.length>before.length*1.5);assert.equal(info.contextRebuildReason,'policy_changed');assert.ok(info.contextTextTokens<=80000);
    s.close();s=openStore(path);assert.deepEqual(s.context(s.get(current.id)),expanded);assert.equal(s.contextInfo(current.id).contextRebuilt,false);
    s.updatePreferences({contextWindowApi:'legacy'});assert.deepEqual(s.context(s.get(current.id)),before);assert.equal(s.contextInfo(current.id).contextCharacters,old.contextCharacters);
    s.updatePreferences({connection:'subscription',contextWindowSubscription:'extended'});s.context(s.get(current.id));assert.equal(s.contextInfo(current.id).contextMaximum,150000);
  }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});
test('short messages pass the old 81-turn ceiling without crossing stories or Persona boundary',()=>{
  const dir=mkdtempSync(join(tmpdir(),'roche-window-scope-')),path=join(dir,'db.sqlite');let s=openStore(path);try{
    s.updatePreferences({model:'claude-opus-5-5'});for(let n=0;n<160;n++)add(s,n,'短句');
    const other=s.newConversation('other'),foreign=s.begin(undefined,'FOREIGN_SECRET',other.id);s.complete(foreign.id,'FOREIGN_RESPONSE','fixture',null);
    const current=s.begin(undefined,'下一句'),messages=s.context(current);assert.ok(s.contextInfo(current.id).contextHistoryTurns>81);assert.ok(!JSON.stringify(messages).includes('FOREIGN_'));
    const boundary=s.get(current.id).seq;s.close();const fixture=new DatabaseSync(path);fixture.prepare('UPDATE conversations SET persona_json=? WHERE id=?').run(JSON.stringify({startSeq:boundary}),'main');fixture.close();s=openStore(path);
    assert.deepEqual(s.context(s.get(current.id)),[{role:'user',content:'下一句'}]);
  }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});
test('larger anchored windows retain cache prefixes across turns and only rebuild in batches',()=>{
  const s=openStore(':memory:');try{
    s.updatePreferences({model:'claude-opus-5-5'});let previous,heads=new Set(),rebuilds=0;
    for(let n=0;n<95;n++){
      const current=s.begin(undefined,`U${n} `+'情节'.repeat(400)),messages=s.context(current);heads.add(JSON.stringify(messages[0]));
      if(previous&&messages[0].content===previous[0].content){assert.deepEqual(messages.slice(0,previous.length),previous);if(previous.length>1){const plan=cachePlan('stable',messages,[],'dynamic '+n);assert.ok(plan.metadata.historyPrefixHashes.includes(cachePlan('stable',previous,[],'previous').metadata.historyHash));}}
      if(s.contextInfo(current.id).contextRebuilt)rebuilds++;
      assert.ok(s.contextInfo(current.id).contextTextTokens<=120000);
      s.complete(current.id,`A${n} `+'情节'.repeat(400),'fixture',null);previous=messages;
    }
    assert.ok(rebuilds<10,`too many rebuilds ${rebuilds}`);assert.ok(heads.size<10);
  }finally{s.close();}
});
test('background context cannot replace foreground window or enlarge its budget',()=>{
  const s=openStore(':memory:');try{
    s.updatePreferences({model:'claude-opus-5-5'});for(let n=0;n<80;n++)add(s,n);
    const current=s.begin(undefined,'foreground'),messages=s.context(current);s.complete(current.id,'done','fixture',null);
    const bg=s.begin(undefined,'wake','main',true);s.context(bg,false,{purpose:'proactive'});
    // Rebuilding the old foreground request would change its reason if the
    // background had persisted its shorter anchor.
    assert.deepEqual(s.context(s.get(current.id)),messages);assert.equal(s.contextInfo(current.id).contextRebuilt,false);
  }finally{s.close();}
});
test('a large current text file stays intact while older text files count against the window',()=>{
  const s=openStore(':memory:');try{
    s.updatePreferences({model:'claude-opus-5-5'});
    const attachment={kind:'text',name:'file.txt',text:'中文'.repeat(15000)};
    const old=s.begin(undefined,'old','main',false,'',attachment);s.complete(old.id,'old reply','fixture',null);
    const current=s.begin(undefined,'now','main',false,'',attachment),messages=s.context(current);
    assert.equal(messages.length,1);assert.equal(messages[0].content[0].source.data.length,30000);
    assert.ok(s.contextInfo(current.id).contextTextTokens>=60000);
  }finally{s.close();}
});
test('window metadata does not alter cached system, memory, Persona or billed usage',async()=>{
  const s=openStore(':memory:');try{
    s.updatePreferences({model:'claude-opus-5-5',contextWindowApi:'legacy'});for(let n=0;n<45;n++)add(s,n);
    const current=s.begin(undefined,'继续'),before=s.memory.export(),persona=s.conversationPersona('main');let sent;
    const run=()=>converse({store:s,settings:s.preferences(),conversation:'main',sourceTurnId:current.id,messages:s.context(current),model:'fixture',provider:async o=>{sent=o;return {text:'ok',model:'fixture',usage:{input_tokens:12,cache_read_input_tokens:88}};}});
    await run();const stable=sent.system;s.updatePreferences({contextWindowApi:'balanced'});await run();assert.equal(sent.system,stable);
    assert.deepEqual(s.memory.export(),before);assert.deepEqual(s.conversationPersona('main'),persona);
    const row=s.usage()[0];assert.equal(row.usage.input_tokens,12);assert.ok(row.metadata.contextTextTokens>0);assert.ok(!JSON.stringify(sent.messages).includes('contextRebuildReason'));
  }finally{s.close();}
});
test('an oversized current bundle is reported honestly and never silently truncated',()=>{
  const s=openStore(':memory:');try{
    s.updatePreferences({model:'claude-opus-5-5'});add(s,0,'old');
    const attachment={kind:'bundle',items:Array.from({length:3},(_,i)=>({kind:'text',name:`file${i}.txt`,text:'中文'.repeat(15000)}))};
    const current=s.begin(undefined,'all files','main',false,'',attachment),messages=s.context(current),info=s.contextInfo(current.id);
    assert.equal(info.contextCurrentOverBudget,true);assert.equal(info.contextHistoryTurns,0);
    assert.equal(messages[0].content.filter(b=>b.type==='document').reduce((n,b)=>n+b.source.data.length,0),90000);
    assert.ok(info.contextTextTokens>info.contextMaximum);
  }finally{s.close();}
});
