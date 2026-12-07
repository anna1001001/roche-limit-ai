import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {subscriptionEnvironment,subscriptionRateLimit,createSubscriptionMeter} from '../server/subscription-meter.mjs';
const start=Date.parse('2026-10-29T00:00:00Z'),reset=1793250000;
const event=(used=0.25,resetsAt=reset)=>({type:'rate_limit_event',rate_limit_info:{status:'allowed',isUsingOverage:false,unifiedWindows:{five_hour:{utilization:used,resetsAt},seven_day:{utilization:0.7,resetsAt:reset+604800}},secret:'private fixture'}});
function fixture(t){const dir=mkdtempSync(join(tmpdir(),'roche-meter-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return {dir,path:join(dir,'meter.json')};}

test('Roche label overrides only the child environment, without altering parent or other settings',()=>{
 const parent={CLAUDE_CODE_ENTRYPOINT:'sdk-cli',OTHER:'keep'};assert.deepEqual(subscriptionEnvironment(parent),{CLAUDE_CODE_ENTRYPOINT:'roche',OTHER:'keep'});assert.equal(parent.CLAUDE_CODE_ENTRYPOINT,'sdk-cli');
});
test('stream fractions become percentages; zero is real, missing and invalid values are not zero; secrets dropped',()=>{
 const s=subscriptionRateLimit(event(0),start);assert.equal(s.windows.five_hour.usedPercent,0);assert.equal(s.windows.seven_day.usedPercent,70);assert.equal(s.isUsingOverage,false);assert.equal(s.windows.five_hour.resetsAt,new Date(reset*1000).toISOString());assert.ok(!JSON.stringify(s).includes('private'));
 for(const value of [null,'0.5',NaN,-1,85])assert.equal(subscriptionRateLimit(event(value),start).windows.five_hour,undefined);
 assert.equal(subscriptionRateLimit({type:'assistant',message:'private'},start),null);
});
test('single-window rate-limit shape and ISO reset accepted; unknown windows and arbitrary fields discarded',()=>{
 const s=subscriptionRateLimit({type:'rate_limit_event',rate_limit_info:{rateLimitType:'five_hour',utilization:0.8,resetsAt:'2026-10-29T05:00:00Z',status:'rejected',accessToken:'private'}},start);
 assert.equal(s.windows.five_hour.usedPercent,80);assert.equal(s.status,'rejected');assert.ok(!JSON.stringify(s).includes('private'));
 assert.equal(subscriptionRateLimit({type:'rate_limit_event',rate_limit_info:{secret:'private'}},start),null);
});
test('first observation has no invented before/delta; next call measures account interval and persists across restart',t=>{
 const f=fixture(t);let time=start;const meter=createSubscriptionMeter({statePath:f.path,now:()=>time});
 const a=meter.begin();time+=1000;a.observe(event());const one=a.finish();assert.equal(one.changes.five_hour.percentagePoints,null);assert.equal(one.changes.five_hour.reason,'no_previous_observation');
 time+=60000;const reloaded=createSubscriptionMeter({statePath:f.path,now:()=>time}),b=reloaded.begin();time+=1000;b.observe(event(0.3));const two=b.finish();
 assert.equal(two.previousObserved.five_hour.usedPercent,25);assert.equal(two.changes.five_hour.percentagePoints,5);assert.notEqual(two.changes.five_hour.from,two.startedAt);assert.equal(two.scope,'account');assert.match(two.attribution,/not_task_billing/);assert.deepEqual(b.finish(),two);assert.ok(!readFileSync(f.path,'utf8').includes('private'));
});
test('resets, missing reset timestamps and decreasing meter do not produce misleading savings',()=>{
 for(const [value,resetAt,reason] of [[0.1,reset+18000,'window_reset'],[0.1,reset,'meter_decreased'],[0.3,null,'reset_time_missing']]){
  const meter=createSubscriptionMeter({now:()=>start}),a=meter.begin();a.observe(event());a.finish();const b=meter.begin();b.observe(event(value,resetAt));const r=b.finish();assert.equal(r.changes.five_hour.percentagePoints,null);assert.equal(r.changes.five_hour.reason,reason);
 }
});
test('missing CLI telemetry stays unavailable; malformed state and unwritable state never break a request',t=>{
 const f=fixture(t);writeFileSync(f.path,'{bad');let r=createSubscriptionMeter({statePath:f.path,now:()=>start}).begin().finish();assert.equal(r.availability,'not_reported');assert.deepEqual(r.windows,{});assert.deepEqual(r.changes,{});
 const c=createSubscriptionMeter({statePath:join(f.dir,'missing','state.json'),now:()=>start}).begin();c.observe(event());r=c.finish();assert.equal(r.persistenceError,'state_write_failed');assert.equal(r.windows.five_hour.usedPercent,25);
});
test('overlapping Roche calls are marked on both sides and events remain bounded with first/last preserved',()=>{
 let time=start;const meter=createSubscriptionMeter({now:()=>time++}),a=meter.begin(),b=meter.begin();b.observe(event());assert.equal(b.finish().concurrentRocheCalls,true);
 for(let i=0;i<100;i++)a.observe(event(i/100));const r=a.finish();assert.equal(r.concurrentRocheCalls,true);assert.equal(r.events.length,64);assert.equal(r.droppedEvents,36);assert.equal(r.observations,100);assert.equal(r.firstObserved.windows.five_hour.usedPercent,0);assert.equal(r.lastObserved.windows.five_hour.usedPercent,99);
});
test('read-only report accepts legacy, missing telemetry, failures and malformed lines without inventing savings',t=>{
 const f=fixture(t),file=join(f.dir,'usage.jsonl'),rows=[{at:'2026-10-28T00:00:00Z',success:true,estimatedUSD:2,requested:'fixture',modelUsage:{fixture:{inputTokens:10}}},{at:'2026-10-29T00:00:00Z',success:false,entrypoint:'roche',purpose:'chat',requested:'fixture',quota:{availability:'not_reported',windows:{}}}];writeFileSync(file,rows.map(r=>JSON.stringify(r)).join('\n')+'\nbad\n');
 const report=JSON.parse(execFileSync(process.execPath,['scripts/subscription-usage-report.mjs','--file',file],{cwd:new URL('../',import.meta.url),encoding:'utf8'}));assert.equal(report.matched,2);assert.equal(report.malformed,1);assert.equal(report.groups[0].entrypoint,'unrecorded');assert.equal(report.groups[0].inputTokens,10);assert.equal(report.groups[1].quotaObservedCalls,0);assert.equal(report.recent[1].quotaAvailability,'not_reported');
});
