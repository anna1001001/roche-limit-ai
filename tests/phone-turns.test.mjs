import test from 'node:test';
import assert from 'node:assert/strict';
import {createPhoneTurn} from '../public/phone-turns.js';

test('initial thinking time and isolated noise never submit an utterance', () => {
  const turn = createPhoneTurn(0);
  for (let time=100;time<30000;time+=100) {
    const result=turn.sample(time%1000===0?12:0,time);
    assert.equal(result.action,'listen');
  }
  assert.equal(turn.spoke,false);
  assert.equal(turn.sample(0,30000).action,'recycle');
});
test('a breath or mid-sentence pause does not split a turn; fresh speech resets the five second wait', () => {
  const turn=createPhoneTurn(0);
  turn.sample(12,100);turn.sample(12,200);
  assert.equal(turn.spoke,true);
  assert.equal(turn.sample(0,1600).action,'listen');
  assert.equal(turn.sample(0,4900).action,'listen');
  assert.equal(turn.sample(12,5000).action,'listen');
  assert.equal(turn.sample(0,9999).action,'listen');
  assert.equal(turn.sample(0,10000).action,'send');
});
test('3 and 8 second modes honor their selected pause', () => {
  for (const pause of [3000,8000]) {
    const turn=createPhoneTurn(0,String(pause));turn.sample(10,100);turn.sample(10,200);
    assert.equal(turn.sample(0,200+pause-1).action,'listen');
    assert.equal(turn.sample(0,200+pause).action,'send');
  }
});
test('manual mode never submits on silence and the length guard holds instead of submitting', () => {
  const turn=createPhoneTurn(0,'manual');turn.sample(10,100);turn.sample(10,200);
  for (const time of [2000,8000,30000,60000,119000]) assert.equal(turn.sample(0,time).action,'listen');
  assert.equal(turn.sample(0,120100).action,'limit');
});
test('manual mode retains quiet speech beyond thirty seconds for an explicit send', () => {
  const turn=createPhoneTurn(0,'manual');
  for (const time of [100,30000,60000,119000]) assert.equal(turn.sample(2,time).action,'listen');
  assert.equal(turn.sample(2,120000).action,'limit');
});
test('switching from manual to automatic gives a full fresh pause', () => {
  const turn=createPhoneTurn(0,'manual');turn.sample(10,100);turn.sample(10,200);
  turn.sample(0,10000);turn.configure('5000',10000);
  assert.equal(turn.sample(0,14999).action,'listen');assert.equal(turn.sample(0,15000).action,'send');
});
test('the old thirty second cut-off does not truncate a long sentence or count initial thinking time', () => {
  const turn=createPhoneTurn(0);turn.sample(10,29000);turn.sample(10,29100);
  for (let time=30000;time<149000;time+=100) assert.equal(turn.sample(10,time).action,'listen');
  assert.equal(turn.sample(10,149000).action,'limit');
});
