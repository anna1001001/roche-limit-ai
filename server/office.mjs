import {uploadLimits} from '../public/upload-limits.js';
import {spawn} from 'node:child_process';import {existsSync} from 'node:fs';import {homedir} from 'node:os';import {join} from 'node:path';import {fileURLToPath} from 'node:url';import {ChatError} from './anthropic.mjs';
export function readOffice(input){
 if(!input||typeof input.name!=='string'||input.name.length>140||!/\.(docx|xlsx)$/i.test(input.name)||typeof input.data!=='string'||input.data.length>uploadLimits.binaryBase64Chars)throw new ChatError('请选择 40 MB 内的 DOCX 或 XLSX 文件。');
 const bundled=join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');const python=process.env.ROCHE_PYTHON||(existsSync(bundled)?bundled:'python3');
 return new Promise((resolve,reject)=>{const child=spawn(python,[fileURLToPath(new URL('./office-reader.py',import.meta.url))],{windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}});let out='';const timer=setTimeout(()=>{child.kill();reject(new ChatError('文件解析超时，请拆分文件。'));},15000);
 child.stdout.setEncoding('utf8');
 child.stdout.on('data',d=>{out+=d;if(out.length>(input.memoryImport?16000000:1000000)){child.kill();reject(new ChatError('文件内容过大。'));}});child.stderr.resume();child.stdin.on('error',()=>{});child.on('error',()=>{clearTimeout(timer);reject(new ChatError('文件解析环境未就绪，请检查 Python 配置。'));});child.on('close',code=>{clearTimeout(timer);try{const result=JSON.parse(out);if(code||result.error)reject(new ChatError(result.error||'文件解析失败。'));else resolve(result);}catch{reject(new ChatError('无法读取文件，可能已加密或损坏。'));}});child.stdin.end(JSON.stringify(input));});
}
