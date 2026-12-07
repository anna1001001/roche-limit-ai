import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';

test('Roche launcher resolves isolated Node and rejects invalid runtime configuration', {skip:process.platform!=='win32'}, t=>{
 const root=mkdtempSync(join(tmpdir(),'roche-node-path-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(join(root,'data'));const fallback=join(root,'fallback.exe'),isolated=join(root,'isolated node.exe');
 for(const path of [fallback,isolated])writeFileSync(path,'fixture');
 const config=join(root,'data','runtime.json');
 const script=resolve('scripts/Resolve-RocheNode.ps1').replaceAll("'","''");
 const run=()=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',
  `$ErrorActionPreference='Stop'\n. '${script}'\nGet-RocheNodeExecutable -Root $env:ROCHE_TEST_ROOT -FallbackNode $env:ROCHE_TEST_FALLBACK`],
  {encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,ROCHE_TEST_ROOT:root,ROCHE_TEST_FALLBACK:fallback},stdio:['ignore','pipe','pipe']}).trim();
 assert.equal(run(),fallback);
 const data={nodeExecutable:isolated,claudeExecutable:'unrelated'};writeFileSync(config,JSON.stringify(data));
 assert.equal(run(),isolated);assert.deepEqual(JSON.parse(readFileSync(config,'utf8')),data);
 for(const value of [null,42,false,[],{nodeExecutable:'relative.exe'},{nodeExecutable:'C:relative.exe'},{nodeExecutable:''},{nodeExecutable:join(root,'missing.exe')}]){writeFileSync(config,JSON.stringify(value));assert.throws(run,undefined,JSON.stringify(value));}
 writeFileSync(config,'{broken');assert.throws(run);
 writeFileSync(config,JSON.stringify({claudeExecutable:'unrelated'}));assert.equal(run(),fallback);
});
