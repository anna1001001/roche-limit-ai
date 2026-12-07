import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLocalTranslation} from '../server/local-translation.mjs';
test('local process uses stdin, rejects overlapping work, recovers after timeout, and hides worker errors',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'roche-mt-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const script=join(dir,'worker.cjs');
 writeFileSync(script,`let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const x=JSON.parse(s);if(x.blocks[0]==='hang')setTimeout(()=>{},10000);else if(x.blocks[0]==='fail'){console.error('PRIVATE');process.exit(1);}else console.log(JSON.stringify({blocks:x.blocks.map(()=>({text:'翻译结果'}))}));});`);
 const translate=createLocalTranslation({python:process.execPath,modelDirectory:dir,worker:script,timeoutMs:300});
 const pending=translate({blocks:['hang'],target:'zh'});await assert.rejects(()=>translate({blocks:['other'],target:'zh'}),/BUSY/);await assert.rejects(()=>pending,/TIMEOUT/);
 assert.deepEqual(await translate({blocks:['hello'],target:'zh'}),[{text:'翻译结果'}]);await assert.rejects(()=>translate({blocks:['fail'],target:'zh'}),e=>!e.message.includes('PRIVATE'));
});
