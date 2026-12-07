import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openStore} from '../server/store.mjs';
import {contextCostScenarios,compareContextProfiles} from '../scripts/context-window-baseline.mjs';

test('cost scenarios separate full cache rewrite, incremental write and continued cache read',()=>{
 const cost=contextCostScenarios(10000,80000,'claude-opus-5-5','api');
 assert.equal(cost.additionalTextTokens,70000);assert.equal(cost.additionalCacheRead,.014);
 assert.equal(cost.additionalUncachedInput,.28);assert.equal(cost.expandedHistoryCacheWrite1h,.64);
 assert.equal(cost.additionalCacheWrite1hVersusLegacyWrite,.56);assert.equal(cost.expandedHistoryWriteVersusLegacyRead,.638);
 assert.equal(contextCostScenarios(1,2,'unknown-model','api'),null);
});
test('window shadow expands real archive in clone without touching the source or exporting text',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-window-shadow-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=join(dir,'test.sqlite'),store=openStore(path);
 store.updatePreferences({model:'claude-opus-5-5',connection:'api'});
 for(let i=0;i<60;i++){const turn=store.begin(undefined,'私密故事正文。'.repeat(35));store.complete(turn.id,'私密模型正文。'.repeat(75),'test',null);}
 store.close();const before=readFileSync(path),result=await compareContextProfiles(path);
 assert.deepEqual(readFileSync(path),before);assert.ok(!JSON.stringify(result).includes('私密'));
 const [legacy,balanced,extended]=result.stories[0].profiles;
 assert.ok(balanced.contextHistoryTurns>legacy.contextHistoryTurns);assert.ok(extended.contextHistoryTurns>=balanced.contextHistoryTurns);
 assert.ok(result.stories[0].profiles.every(p=>p.unchangedRequestReusesAnchor));assert.equal(result.guard.paidCalls,0);
});
