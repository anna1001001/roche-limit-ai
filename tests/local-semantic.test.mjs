import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname,resolve} from 'node:path';import {createHash} from 'node:crypto';
import {configuredSemantic,createLocalSemantic} from '../server/local-semantic.mjs';
function setup(t){const directory=mkdtempSync(join(tmpdir(),'roche-local-encoder-'));t.after(()=>{assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('roche-local-encoder-'));rmSync(directory,{recursive:true,force:true});});mkdirSync(directory+'/model');
 const files=['onnx/model_quantized.onnx','tokenizer.json'].map(file=>{writeFileSync(directory+'/model/'+file.replaceAll('/','-'),'synthetic bytes');return {file,sha256:createHash('sha256').update('synthetic bytes').digest('hex')};});writeFileSync(directory+'/model/manifest.json',JSON.stringify({files}));return {directory,python:process.execPath,model:'synthetic'};}
test('runtime is explicit opt-in and validates installed bytes before spawning',t=>{
 const config=setup(t);assert.equal(configuredSemantic(config.directory),null);writeFileSync(config.directory+'/config.json',JSON.stringify({...config,enabled:false}));assert.equal(configuredSemantic(config.directory),null);
 writeFileSync(config.directory+'/model/tokenizer.json','changed');assert.throws(()=>createLocalSemantic(config),/checksum/);assert.throws(()=>createLocalSemantic({...config,family:'unknown'}),/Unsupported/);
});
test('worker startup failure is bounded, sanitized, and cools down without retries',async t=>{
 // Node is intentionally NOT a Python interpreter; it rejects -u and exits.
 // This invokes no actual model, dependency download, provider, or database.
 const runtime=createLocalSemantic(setup(t));t.after(()=>runtime.close());await assert.rejects(runtime.embedChunks('PRIVATE_SYNTHETIC_INPUT'),/^Error: LOCAL_EMBEDDING_UNAVAILABLE$/);await assert.rejects(runtime.embedChunks('PRIVATE_SYNTHETIC_INPUT'),/cooling down/);
});
test('closing runtime rejects future work instead of spawning an orphan',async t=>{
 const runtime=createLocalSemantic(setup(t));runtime.close();await assert.rejects(runtime.embedChunks('fixture'),/closed/);
});
test('a missing optional reranker leaves first-pass semantic retrieval configured',t=>{
 const config=setup(t),runtime=createLocalSemantic({...config,family:'bge-m3',reranker:{enabled:true,model:'missing',modelDirectory:config.directory+'/absent'}});t.after(()=>runtime.close());assert.equal(runtime.dimension,1024);assert.equal(runtime.reranker,null);
});
