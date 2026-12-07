import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
export function configuredTranslation(configPath){
 let config;try{config=JSON.parse(readFileSync(configPath,'utf8'));}catch{return null;}
 if(config.enabled!==true)return null;
 return createLocalTranslation(config);
}
export function createLocalTranslation({python,modelDirectory,worker=fileURLToPath(new URL('./translation-worker.py',import.meta.url)),timeoutMs=180000}){
 let busy=false;
 return async ({blocks,target})=>{
  if(busy)throw Error('LOCAL_TRANSLATION_BUSY');busy=true;
  try{return await new Promise((resolve,reject)=>{
   const child=spawn(python,[worker,modelDirectory],{windowsHide:true,stdio:['pipe','pipe','ignore'],env:{...process.env,PYTHONIOENCODING:'utf-8',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',TOKENIZERS_PARALLELISM:'false'}});
   let output='',finished=false;child.stdout.setEncoding('utf8');
   const timer=setTimeout(()=>finish(Error('LOCAL_TRANSLATION_TIMEOUT')),timeoutMs);
   function finish(error,value){if(finished)return;finished=true;clearTimeout(timer);if(error)child.kill();error?reject(error):resolve(value);}
   child.on('error',()=>finish(Error('LOCAL_TRANSLATION_UNAVAILABLE')));
   child.stdin.on('error',()=>finish(Error('LOCAL_TRANSLATION_UNAVAILABLE')));
   child.stdout.on('data',d=>{output+=d;if(output.length>500000)finish(Error('LOCAL_TRANSLATION_TOO_LARGE'));});
   child.on('close',code=>{if(code!==0)return finish(Error('LOCAL_TRANSLATION_FAILED'));try{const result=JSON.parse(output);if(!Array.isArray(result.blocks))throw Error();finish(null,result.blocks);}catch{finish(Error('LOCAL_TRANSLATION_INVALID'));}});
   child.stdin.end(JSON.stringify({blocks,target}));
  });}finally{busy=false;}
 };
}
