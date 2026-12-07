import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';

// One long-lived local model process answering one JSON line at a time.
// A caller that gives up (deadline or abort) ABANDONS its request: the process
// finishes it and stays warm. Killing it instead forced a ~4 s cold start that
// overran the next deadline as well, so one slow review disabled reranking for
// every later turn (ASTRA CX-006). Only a crash, invalid output, a request
// still unanswered after hangMs, or close() stops the process.
export function createLocalWorker({command,args,label,code,validate,hangMs=60000,cooldownMs=30000}){
 let child=null,pending=null,abandoned=null,hangTimer=null,closed=false,lastFailure=0,warm=false;
 function stop(error,cooldown=true){
  const old=child;child=null;warm=false;if(cooldown)lastFailure=Date.now();
  clearTimeout(hangTimer);abandoned=null;const request=pending;pending=null;request?.reject(error);old?.kill();
 }
 function abandon(error){
  const request=pending;if(!request)return;pending=null;abandoned=request.id;request.reject(error);
  hangTimer=setTimeout(()=>{if(abandoned===request.id)stop(Error(`LOCAL_${code}_HUNG`));},hangMs);hangTimer.unref?.();
 }
 function start(){
  if(closed)throw Error(`Local ${label} closed`);if(child)return;if(Date.now()-lastFailure<cooldownMs)throw Error(`Local ${label} cooling down`);
  const process=spawn(command,args,{windowsHide:true,stdio:['pipe','pipe','ignore'],env:{...globalThis.process.env,PYTHONIOENCODING:'utf-8',HF_HUB_OFFLINE:'1',TOKENIZERS_PARALLELISM:'false'}});
  child=process;const failed=()=>{if(child===process)stop(Error(`LOCAL_${code}_UNAVAILABLE`));};
  process.on('error',failed);process.on('exit',failed);process.stdin.on('error',failed);
  createInterface({input:process.stdout}).on('line',line=>{if(child!==process)return;let data;try{data=JSON.parse(line);}catch{failed();return;}
   // The late answer to an abandoned request only proves the process is alive.
   if(abandoned&&data?.id===abandoned){abandoned=null;clearTimeout(hangTimer);warm=true;return;}
   if(!pending||data?.id!==pending.id)return;
   let value;try{value=validate(data,pending.meta);}catch{value=undefined;}
   if(value===undefined){failed();return;}
   warm=true;const request=pending;pending=null;request.resolve(value);
  });
 }
 return {
  busy:()=>Boolean(pending||abandoned),
  status:()=>({running:Boolean(child),warm,busy:Boolean(pending||abandoned),coolingDown:!child&&Date.now()-lastFailure<cooldownMs}),
  request(payload,{signal,timeoutMs,meta}={}){
   if(pending||abandoned)return Promise.reject(Error(`LOCAL_${code}_BUSY`));
   return new Promise((resolve,reject)=>{
    try{signal?.throwIfAborted();start();}catch(e){reject(e);return;}
    const id=randomUUID(),timer=setTimeout(()=>abandon(Error(`LOCAL_${code}_TIMEOUT`)),Math.max(1,Math.min(15000,timeoutMs)));
    const abort=()=>abandon(signal.reason||Error('Aborted')),clean=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
    pending={id,meta,resolve:v=>{clean();resolve(v);},reject:e=>{clean();reject(e);}};signal?.addEventListener('abort',abort,{once:true});
    child.stdin.write(JSON.stringify({id,...payload})+'\n');
   });
  },
  close(){closed=true;stop(Error(`Local ${label} closed`),false);}
 };
}
