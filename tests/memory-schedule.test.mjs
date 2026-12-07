import test from 'node:test';
import assert from 'node:assert/strict';
import {shouldCurate} from '../server/memory-schedule.mjs';
const now=Date.parse('2026-09-19T00:00:00Z');
const date=minutes=>new Date(now-minutes*60_000).toISOString();
const source=minutes=>({body:'New event',created_at:date(minutes)});
const options=()=>({now,status:{runs:[],imports:[],pendingNewestAt:date(1)},sources:[source(2),source(1)]});
test('ordinary new messages wait; idle or sufficiently large batches run',()=>{
 const o=options();assert.equal(shouldCurate(o),false);
 assert.equal(shouldCurate({...o,sources:Array.from({length:8},()=>source(1))}),true);
 assert.equal(shouldCurate({...o,status:{...o.status,pendingNewestAt:date(11)}}),true);
 assert.equal(shouldCurate({...o,sources:[source(31),source(1)]}),true);
});
test('persisted cooldown survives restart and new messages cannot bypass a failed run',()=>{
 const o=options();o.sources=Array.from({length:8},()=>source(1));
 o.status.runs=[{state:'complete',updated_at:date(5)}];assert.equal(shouldCurate(o),false);
 o.status.runs=[{state:'failed',updated_at:date(11)}];assert.equal(shouldCurate(o),false);
 o.status.runs=[{state:'failed',updated_at:date(31)}];assert.equal(shouldCurate(o),true);
});
test('manual extraction remains immediate; imports obey background cooldown',()=>{
 const o=options();o.status.runs=[{state:'failed',updated_at:date(1)}];
 assert.equal(shouldCurate({...o,manual:true}),true);
 o.status.imports=[{status:'queued'}];assert.equal(shouldCurate(o),false);
 o.status.runs=[];assert.equal(shouldCurate(o),true);
});
