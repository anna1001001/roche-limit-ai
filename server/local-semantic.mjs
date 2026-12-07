import {spawn} from 'node:child_process';
import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {randomUUID,createHash} from 'node:crypto';
import {createLocalReranker} from './local-reranker.mjs';
import {createLocalQueryExpander} from './local-query-expander.mjs';

// The deployment opt-in lives beside the private data; tests never discover it.
export function configuredSemantic(directory){
 const path=directory+'/config.json';if(!existsSync(path))return null;
 const config=JSON.parse(readFileSync(path,'utf8'));if(config.enabled!==true)return null;
 return createLocalSemantic({...config,directory});
}
export function createLocalSemantic({directory,python,model,family='e5',modelDirectory=directory+'/model',reranker:rerankerConfig,queryExpansion:expansionConfig}){
 if(!['e5','bge-m3'].includes(family))throw Error('Unsupported local model family');
 if(!python||!model||!existsSync(python)||!existsSync(modelDirectory+'/manifest.json'))throw Error('Local semantic runtime missing');
 const manifest=JSON.parse(readFileSync(modelDirectory+'/manifest.json','utf8'));
 for(const file of ['onnx/model_quantized.onnx','tokenizer.json']){const expected=manifest.files.find(x=>x.file===file)?.sha256;
  if(!expected||createHash('sha256').update(readFileSync(modelDirectory+'/'+file.replaceAll('/','-'))).digest('hex')!==expected)throw Error('Local semantic model checksum mismatch');}
 let reranker=null;
 // An unavailable optional reranker must not disable an intact first-pass index.
 if(family==='bge-m3'&&rerankerConfig?.enabled===true)try{reranker=createLocalReranker({...rerankerConfig,directory,python,embeddingDirectory:modelDirectory});}catch{}
 let queryExpansion=null;
 if(reranker&&expansionConfig?.enabled===true)try{queryExpansion=createLocalQueryExpander({...expansionConfig,directory,python});}catch{}
 let child=null,pending=null,closed=false,queue=Promise.resolve(),lastFailure=0;
 const fail=()=>{lastFailure=Date.now();pending?.reject(Error('LOCAL_EMBEDDING_UNAVAILABLE'));pending=null;};
 function start(){
  if(closed)throw Error('Local semantic runtime closed');if(child)return;
  if(Date.now()-lastFailure<30000)throw Error('Local semantic runtime cooling down');
  const process=spawn(python,['-u',fileURLToPath(new URL('./embedding-worker.py',import.meta.url)),directory+'/python-libs',modelDirectory,family],{windowsHide:true,stdio:['pipe','pipe','ignore'],env:{...globalThis.process.env,PYTHONIOENCODING:'utf-8',HF_HUB_OFFLINE:'1',TOKENIZERS_PARALLELISM:'false'}});
  child=process;process.on('error',()=>{if(child===process){child=null;fail();}});process.on('exit',()=>{if(child===process){child=null;fail();}});
  process.stdin.on('error',()=>{if(child===process)fail();});
  createInterface({input:process.stdout}).on('line',line=>{try{const data=JSON.parse(line);if(!pending||data.id!==pending.id)return;if(data.error)pending.reject(Error('LOCAL_EMBEDDING_FAILED'));else pending.resolve(data.vectors);pending=null;}catch{fail();}});
 }
 return {model,local:true,reranker,queryExpansion,dimension:family==='bge-m3'?1024:384,minScore:family==='bge-m3'?.45:.78,confidentScore:family==='bge-m3'?.5:.78,
  embedChunks(text,{kind='passage'}={}){const run=queue.then(()=>new Promise((resolve,reject)=>{
   try{start();}catch(e){reject(e);return;}
   const id=randomUUID(),timer=setTimeout(()=>{if(pending?.id===id){fail();const old=child;child=null;old?.kill();}},15000);
   pending={id,resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}};
   child.stdin.write(JSON.stringify({id,text,kind})+'\n');
  }));queue=run.catch(()=>{});return run;},
  close(){closed=true;fail();child?.kill();child=null;reranker?.close();queryExpansion?.close();}
 };
}
