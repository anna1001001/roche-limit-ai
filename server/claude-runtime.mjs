import {readFileSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {ChatError} from './anthropic.mjs';

const legacyExecutable=join(homedir(),'.local','bin',process.platform==='win32'?'claude.exe':'claude');
const defaultConfig=new URL('../data/runtime.json',import.meta.url);
const invalid=()=>new ChatError('Roche 的 data/runtime.json 配置无效：请检查 claudeExecutable 是否为存在的绝对文件路径；未切换到其他 Claude 客户端。');

// Only the absent file/field retains the legacy client. A broken explicit
// selection must never silently run a different installation or modify config.
export function claudeExecutable(configPath=defaultConfig){
 let raw;try{raw=readFileSync(configPath,'utf8');}catch(error){if(error.code==='ENOENT')return legacyExecutable;throw invalid();}
 let config;try{config=JSON.parse(raw.replace(/^\uFEFF/,''));}catch{throw invalid();}
 if(!config||typeof config!=='object'||Array.isArray(config))throw invalid();
 if(!Object.hasOwn(config,'claudeExecutable'))return legacyExecutable;
 const executable=config.claudeExecutable;
 if(typeof executable!=='string'||!executable||/[\0\r\n]/.test(executable)||!isAbsolute(executable))throw invalid();
 if(process.platform==='win32'&&!/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])/i.test(executable))throw invalid();
 try{if(!statSync(executable).isFile())throw invalid();}catch{throw invalid();}
 return executable;
}
