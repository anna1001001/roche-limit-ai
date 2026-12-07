import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createLocalWorker} from './local-worker.mjs';

// A hypothetical search hint. Never a memory writer or a conversation provider.
export function createLocalQueryExpander({directory,python,model,modelDirectory}){
 if(!python||!model||!modelDirectory||!existsSync(python))throw Error('Local query runtime missing');
 const manifest=JSON.parse(readFileSync(modelDirectory+'/manifest.json','utf8'));
 for(const file of ['onnx/model_q4.onnx','tokenizer.json']){
  const expected=manifest.files.find(x=>x.file===file)?.sha256;
  if(!expected||createHash('sha256').update(readFileSync(modelDirectory+'/'+file.replaceAll('/','-'))).digest('hex')!==expected)throw Error('Local query checksum mismatch');
 }
 const worker=createLocalWorker({command:python,args:['-u',fileURLToPath(new URL('./query-expander-worker.py',import.meta.url)),directory+'/python-libs',modelDirectory],label:'query runtime',code:'QUERY',
  validate:data=>data.error||typeof data.text!=='string'||data.text.length<2||data.text.length>240?undefined:data.text});
 return {model,local:true,status:worker.status,
  expand(query,{signal,timeoutMs=2500}={}){
   if(worker.busy())return Promise.reject(Error('LOCAL_QUERY_BUSY'));
   if(typeof query!=='string'||!query.trim()||query.length>220)return Promise.reject(Error('Invalid local query input'));
   return worker.request({query},{signal,timeoutMs});
  },
  close:worker.close
 };
}
