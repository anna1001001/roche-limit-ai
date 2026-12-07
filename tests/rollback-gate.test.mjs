import test from 'node:test';
import assert from 'node:assert/strict';
import {rollbackGate,roundTripAllowance} from '../scripts/rollback-gate.mjs';

// Synthetic column-hash snapshots (ASTRA RB-01).
const key=id=>JSON.stringify([id]);
const base=()=>({
 conversations:{[key('story')]:{id:'s',revision:'r1',persona_json:'p1'},[key('other')]:{id:'o',revision:'r1',persona_json:'p2'}},
 story_cards:{[key('card')]:{id:'c',body:'b1',title:'t1'}},
 story_evidence:{[JSON.stringify(['card','src'])]:{card_id:'c',source_id:'s',quote:'q1'}}
});
const change=(edit)=>{const end=structuredClone(base());edit(end);return rollbackGate(base(),end,roundTripAllowance('story'));};

test('the target story\'s revision counter may change; new rows are fine',()=>{
 const result=change(end=>{end.conversations[key('story')].revision='r9';end.story_cards[key('new')]={id:'n',body:'x',title:'y'};});
 assert.equal(result.ok,true);assert.deepEqual(result.changed,{'conversations.revision':1});
});

test('card text, evidence quotes, persona and another story\'s revision all fail the gate',()=>{
 for(const [edit,name] of [
  [end=>{end.story_cards[key('card')].body='b2';},'story_cards.body'],
  [end=>{end.story_evidence[JSON.stringify(['card','src'])].quote='q2';},'story_evidence.quote'],
  [end=>{end.conversations[key('story')].persona_json='p9';},'conversations.persona_json'],
  [end=>{end.conversations[key('other')].revision='r2';},'conversations.revision']
 ]){const result=change(edit);assert.equal(result.ok,false,name);assert.deepEqual(result.violations,[name]);}
});

test('a lost pre-existing row fails even when nothing else changed',()=>{
 const result=change(end=>{delete end.story_cards[key('card')];});
 assert.equal(result.ok,false);assert.deepEqual(result.lost,{story_cards:1});
});

test('a column that disappears fails even where its value may change (ASTRA P2)',()=>{
 const result=change(end=>{delete end.conversations[key('story')].revision;});
 assert.equal(result.ok,false);assert.deepEqual(result.violations,['conversations.revision(missing)']);
});
