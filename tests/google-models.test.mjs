import test from 'node:test';
import assert from 'node:assert/strict';
import {googleModels,isGoogleModel,googleEffortLevels,googleDefaultEffort,googleThinkingOptions} from '../server/google-models.mjs';

test('Google catalog is restricted to the two requested model identities',()=>{
 assert.deepEqual(googleModels.map(model=>model.id),['google/gemini-4-argon','google/gemini-4-neon']);
 for(const model of googleModels){assert.equal(isGoogleModel(model.id),true);assert.ok(model.name);}
 for(const model of ['gemini-4-carbon','gemini-4-neon-xhigh','unknown',null])assert.equal(isGoogleModel(model),false);
});

test('Argon and Neon have separate allowed efforts and defaults',()=>{
 assert.deepEqual(googleEffortLevels('google/gemini-4-argon'),['low','medium','high']);
 assert.deepEqual(googleEffortLevels('google/gemini-4-neon'),['low','medium','high','xhigh']);
 assert.equal(googleDefaultEffort('google/gemini-4-argon'),'medium');
 assert.equal(googleDefaultEffort('google/gemini-4-neon'),'high');
 assert.deepEqual(googleThinkingOptions('google/gemini-4-argon'),{thinkingLevel:'MEDIUM',includeThoughts:true});
 assert.deepEqual(googleThinkingOptions('google/gemini-4-neon','xhigh'),{thinkingLevel:'XHIGH',includeThoughts:true});
});

test('unsupported efforts and unknown model fail without silent fallback',()=>{
 for(const effort of ['none','minimal','max','ultra','xhigh','HIGH',''])assert.throws(()=>googleThinkingOptions('google/gemini-4-argon',effort));
 for(const effort of ['none','minimal','max'])assert.throws(()=>googleThinkingOptions('google/gemini-4-neon',effort));
 for(const helper of [googleEffortLevels,googleDefaultEffort,googleThinkingOptions])assert.throws(()=>helper('unrecognized'));
});

test('callers cannot mutate the shared effort allowlist',()=>{
 const levels=googleEffortLevels('google/gemini-4-argon');
 try{levels.push('xhigh');}catch{}
 assert.deepEqual(googleEffortLevels('google/gemini-4-argon'),['low','medium','high']);
});
