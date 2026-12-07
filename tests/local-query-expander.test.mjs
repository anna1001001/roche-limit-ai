import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname,resolve} from 'node:path';import {createHash} from 'node:crypto';
import {createLocalQueryExpander} from '../server/local-query-expander.mjs';
function setup(t){const directory=mkdtempSync(join(tmpdir(),'roche-local-query-'));t.after(()=>{assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('roche-local-query-'));rmSync(directory,{recursive:true,force:true});});const files=['onnx/model_q4.onnx','tokenizer.json'].map(file=>{writeFileSync(directory+'/'+file.replaceAll('/','-'),'synthetic');return {file,sha256:createHash('sha256').update('synthetic').digest('hex')};});writeFileSync(directory+'/manifest.json',JSON.stringify({files}));return {directory,python:process.execPath,model:'fixture',modelDirectory:directory};}
test('query expander validates hashes and input before starting an interpreter',async t=>{
 const config=setup(t),runtime=createLocalQueryExpander(config);t.after(()=>runtime.close());
 for(const query of ['', 'a'.repeat(221),null])await assert.rejects(runtime.expand(query),/Invalid/);
 writeFileSync(config.directory+'/tokenizer.json','changed');assert.throws(()=>createLocalQueryExpander(config),/checksum/);
});
test('query worker failure is sanitized, busy requests do not queue, and failures cool down',async t=>{
 const runtime=createLocalQueryExpander(setup(t));t.after(()=>runtime.close());const pending=runtime.expand('PRIVATE');await assert.rejects(runtime.expand('PRIVATE'),/BUSY/);await assert.rejects(pending,/^Error: LOCAL_QUERY_UNAVAILABLE$/);await assert.rejects(runtime.expand('PRIVATE'),/cooling down/);
});
test('canceled and closed query workers cannot run',async t=>{
 const runtime=createLocalQueryExpander(setup(t)),abort=new AbortController();abort.abort();await assert.rejects(runtime.expand('PRIVATE',{signal:abort.signal}),/abort/i);runtime.close();await assert.rejects(runtime.expand('PRIVATE'),/closed/);
});
