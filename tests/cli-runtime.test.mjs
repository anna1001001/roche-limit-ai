import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {homedir,tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {claudeExecutable} from '../server/claude-runtime.mjs';

const legacy=join(homedir(),'.local','bin',process.platform==='win32'?'claude.exe':'claude');
function fixture(t){
 const directory=mkdtempSync(join(tmpdir(),'roche-cli-runtime-')),config=join(directory,'runtime.json');
 const executable=join(directory,'Claude client.exe');writeFileSync(executable,'fixture');
 t.after(()=>{assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});});
 return{directory,config,executable,write:value=>writeFileSync(config,typeof value==='string'?value:JSON.stringify(value))};
}
test('missing runtime config retains the existing global Claude executable',t=>{
 const f=fixture(t);assert.equal(claudeExecutable(f.config),legacy);
});
test('node-only runtime config retains global Claude and all unknown fields',t=>{
 const f=fixture(t);f.write({nodeExecutable:'C:\\runtime\\node.exe',future:{enabled:true}});const before=readFileSync(f.config,'utf8');
 assert.equal(claudeExecutable(f.config),legacy);assert.equal(readFileSync(f.config,'utf8'),before);
});
test('runtime config selects an existing absolute executable without rewriting config',t=>{
 const f=fixture(t);f.write({claudeExecutable:f.executable,nodeExecutable:'C:\\runtime\\node.exe',future:7});const before=readFileSync(f.config,'utf8');
 assert.equal(claudeExecutable(f.config),f.executable);assert.equal(readFileSync(f.config,'utf8'),before);
});
test('separate config paths select their own executable instead of sharing runtime state',t=>{
 const f=fixture(t),second=join(f.directory,'second.json');f.write({claudeExecutable:f.executable});writeFileSync(second,'{}');
 assert.equal(claudeExecutable(f.config),f.executable);assert.equal(claudeExecutable(second),legacy);
});
for(const [name,value] of [['invalid JSON','{ private-marker'],['array',[]],['null',null],['empty path',{claudeExecutable:''}],['relative path',{claudeExecutable:'./claude.exe'}],['drive-relative path',{claudeExecutable:'C:claude.exe'}],['root-relative path',{claudeExecutable:'\\claude.exe'}],['non-string path',{claudeExecutable:42}],['missing executable',{claudeExecutable:'C:\\missing-roche-cli-fixture\\claude.exe'}]])test(`invalid runtime config (${name}) fails explicitly without global fallback`,t=>{
 const f=fixture(t);f.write(value);
 assert.throws(()=>claudeExecutable(f.config),error=>/runtime\.json.*claudeExecutable/.test(error.message)&&!error.message.includes('private-marker'));
});
test('a directory cannot be selected as the Claude executable',t=>{
 const f=fixture(t),directory=join(f.directory,'client');mkdirSync(directory);f.write({claudeExecutable:directory});
 assert.throws(()=>claudeExecutable(f.config),/runtime\.json.*claudeExecutable/);
});
function runLoginResolver(directory){
 const script=fileURLToPath(new URL('../scripts/Login-RocheSubscription.ps1',import.meta.url));
 const literal=s=>"'"+s.replaceAll("'","''")+"'";
 const command=`$ErrorActionPreference='Stop'; $tokens=$null; $errors=$null; $ast=[System.Management.Automation.Language.Parser]::ParseFile(${literal(script)},[ref]$tokens,[ref]$errors); if($errors.Count){throw 'Script parse failed'}; $resolver=$ast.Find({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq 'Get-RocheClaudeExecutable'},$false); if(-not $resolver){throw 'Missing isolated runtime resolver'}; $commands=$resolver.FindAll({param($a) $a -is [System.Management.Automation.Language.CommandAst]},$true); foreach($c in $commands){if($c.GetCommandName() -notin @('Join-Path','Test-Path','Get-Content','ConvertFrom-Json')){throw 'Unexpected executable call in resolver'}}; . ([scriptblock]::Create($resolver.Extent.Text)); Get-RocheClaudeExecutable -Root ${literal(directory)}`;
 return spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true,timeout:10000});
}
test('login resolver selects only the fixture executable without executing login or creating profiles',t=>{
 const f=fixture(t),data=join(f.directory,'data');mkdirSync(data);
 writeFileSync(join(data,'runtime.json'),JSON.stringify({claudeExecutable:f.executable,nodeExecutable:process.execPath,unknown:'retained'}));
 const run=runLoginResolver(f.directory);
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),f.executable);assert.equal(existsSync(join(data,'subscription-profiles')),false);
});
for(const raw of ['[{}]','[]','42','null'])test(`login resolver rejects ${raw} without falling back or executing login`,t=>{
 const f=fixture(t),data=join(f.directory,'data');mkdirSync(data);writeFileSync(join(data,'runtime.json'),raw);
 const run=runLoginResolver(f.directory);assert.notEqual(run.status,0);assert.match(run.stderr,/runtime\.json.*claudeExecutable/);assert.equal(run.stdout.trim(),'');assert.equal(existsSync(join(data,'subscription-profiles')),false);
});
