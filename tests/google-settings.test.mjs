import test from 'node:test';
import assert from 'node:assert/strict';
import {createGoogleEffortDraft,googleEffortFor} from '../public/google-settings.js';
const argon='google/gemini-4-argon',neon='google/gemini-4-neon';

test('Google effort defaults follow the selected model and reject disabled or unsupported levels',()=>{
 assert.equal(googleEffortFor(argon),'medium');assert.equal(googleEffortFor(neon),'high');
 assert.equal(googleEffortFor(argon,'xhigh'),'medium');assert.equal(googleEffortFor(neon,'xhigh'),'xhigh');
 for(const bad of ['off','minimal','none','max','',null]){assert.equal(googleEffortFor(argon,bad),'medium');assert.equal(googleEffortFor(neon,bad),'high');}
 assert.equal(googleEffortFor('claude-opus-5-5','high'),null);
});
test('switching Google models keeps independent unsaved effort drafts without changing saved preferences',()=>{
 const profile={googleEfforts:{[argon]:'low',[neon]:'xhigh'}},draft=createGoogleEffortDraft(profile);
 assert.equal(draft.get(argon),'low');assert.equal(draft.get(neon),'xhigh');
 draft.set(argon,'high');draft.set(neon,'medium');
 assert.deepEqual(draft.patch('google',argon),{googleEffort:'high'});
 assert.deepEqual(draft.patch('google',neon),{googleEffort:'medium'});
 assert.deepEqual(profile.googleEfforts,{[argon]:'low',[neon]:'xhigh'});
 draft.reset();assert.equal(draft.get(argon),'low');assert.equal(draft.get(neon),'xhigh');
 profile.googleEfforts[neon]='low';draft.reset();assert.equal(draft.get(neon),'low');
});
test('an inactive Google panel never adds Google effort to another connection or an unknown model',()=>{
 const draft=createGoogleEffortDraft({});draft.set(neon,'xhigh');
 for(const connection of ['api','apipod','subscription','openai'])assert.deepEqual(draft.patch(connection,neon),{});
 assert.deepEqual(draft.patch('google',''),{});assert.deepEqual(draft.patch('google','google/unknown'),{});
 assert.throws(()=>draft.set(argon,'xhigh'),/effort/);assert.throws(()=>draft.set(neon,'off'),/effort/);
});
