import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createLocalWorker} from './local-worker.mjs';

// Optional second opinion for ambiguous retrieval, never a generation provider.
export function createLocalReranker({directory,python,model,modelDirectory,embeddingDirectory}){
 if(!python||!model||!modelDirectory||!embeddingDirectory||!existsSync(python))throw Error('Local reranker runtime missing');
 for(const [root,files] of [[modelDirectory,['onnx/model_quantized.onnx','tokenizer.json']],[embeddingDirectory,['tokenizer.json']]]){
  const manifest=JSON.parse(readFileSync(root+'/manifest.json','utf8'));
  for(const file of files){const expected=manifest.files.find(x=>x.file===file)?.sha256;
   if(!expected||createHash('sha256').update(readFileSync(root+'/'+file.replaceAll('/','-'))).digest('hex')!==expected)throw Error('Local reranker checksum mismatch');}
 }
 const worker=createLocalWorker({command:python,args:['-u',fileURLToPath(new URL('./reranker-worker.py',import.meta.url)),directory+'/python-libs',modelDirectory,embeddingDirectory],label:'reranker',code:'RERANK',
  validate:(data,count)=>{if(data.error||!Array.isArray(data.scores)||data.scores.length!==count||data.scores.some(v=>!Number.isFinite(v))||typeof data.queryComplete!=='boolean'||!Array.isArray(data.documentsComplete)||data.documentsComplete.length!==count||data.documentsComplete.some(v=>typeof v!=='boolean'))return undefined;
   return Object.assign(data.scores,{queryComplete:data.queryComplete!==false,documentsComplete:data.documentsComplete});}});
 return {model,local:true,status:worker.status,
  score(query,documents,{signal,timeoutMs=2000}={}){
   if(worker.busy())return Promise.reject(Error('LOCAL_RERANK_BUSY'));
   if(typeof query!=='string'||query.length>5001||!Array.isArray(documents)||!documents.length||documents.length>8||documents.some(d=>typeof d.text!=='string'||d.text.length>24000||!Number.isInteger(d.chunk)||d.chunk<0||d.chunk>63))return Promise.reject(Error('Invalid local rerank input'));
   return worker.request({query,documents},{signal,timeoutMs,meta:documents.length});
  },
  close:worker.close
 };
}
