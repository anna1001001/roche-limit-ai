import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ChatError} from './anthropic.mjs';
import {validateAttachment} from './attachments.mjs';
import {validateTranscript} from './video-attachments.mjs';
export function normalizeVideoTranscript(value,duration){
 if(typeof value?.text!=='string')throw new ChatError('转写服务未返回有效文字。');
 if(!value.text.trim())return {status:'empty',text:'',segments:[]};
 const segments=[];let group;
 for(const w of value.words||[]){
  if(typeof w.text!=='string'||!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||w.end<w.start||w.end>duration+.5)throw new ChatError('转写时间超出视频范围。');
  const speaker=String(w.speaker_id||'').slice(0,40);
  if(!group||speaker!==group.speaker||w.start-group.start>=8||group.text.length+w.text.length>800){group={start:w.start,end:w.end,speaker,text:''};segments.push(group);}
  group.text+=w.text;group.end=Math.max(group.end,w.end);
 }
 // Some upstreams omit spacing/punctuation in words. Keep the full text rather than silently losing it.
 const complete=segments.map(s=>s.text).join('').replace(/\s/g,'')===value.text.replace(/\s/g,'');
 return validateTranscript({status:'complete',text:value.text,segments:complete?segments:[]},duration);
}
export function createVideoTranscription({store,request=fetch,credentials=()=>({key:process.env.ELEVENLABS_API_KEY?.trim()}),cacheDir=fileURLToPath(new URL('../data/video-transcriptions/',import.meta.url))}){
 let active=null;const flights=new Map();
 async function save(path,value){const temp=path+'.'+randomUUID()+'.tmp';await writeFile(temp,JSON.stringify(value),{mode:0o600});await rename(temp,path);}
 return {status:()=>({busy:Boolean(active),configured:Boolean(credentials().key)}),async transcribe(input){
  // Reuse the existing container/40 MiB/5-minute validation, never fetch client URLs.
  const v=validateAttachment({...input,kind:'video',frames:[{time:0,image:'data:image/jpeg;base64,/9j/AA=='}],samplingVersion:undefined,transcript:undefined});
  const key=credentials().key;if(!key)return {status:'unavailable',error:'未配置 ElevenLabs，当前只有视频画面。'};
  const hash=createHash('sha256').update('video-scribe-v2-word-diarize-events-v1').update(key).update(Buffer.from(v.data,'base64')).digest('hex'),path=join(cacheDir,hash+'.json');
  if(flights.has(hash))return flights.get(hash);
  let old;try{old=JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code!=='ENOENT')throw new ChatError('转写缓存不可读取，未提交付费请求。');}
  if(flights.has(hash))return flights.get(hash);
  if(old?.status==='complete'||old?.status==='empty')return {...validateTranscript(old,v.duration),cached:true,credits:0};
  if(old&&input.retry!==true)return {status:'failed',error:'上次转写未确认完成，未自动重试；上游可能已扣费。请点击重试转写。'};
  if(active)throw new ChatError('另一个视频正在转写，请稍后重试；本次未提交付费请求。');
  active=hash;
  const flight=(async()=>{
   let submitted=false,attempt,credits=null;
   try{
    await mkdir(cacheDir,{recursive:true});await save(path,{status:'pending',at:new Date().toISOString(),duration:v.duration});
    attempt=randomUUID();store.speech.begin(attempt,'scribe_v2_video',0);
    const form=new FormData();form.append('model_id','scribe_v2');form.append('tag_audio_events','true');form.append('diarize','true');form.append('timestamps_granularity','word');
    form.append('file',new Blob([Buffer.from(v.data,'base64')],{type:v.mime}),v.name);
    submitted=true;
    const response=await request('https://api.elevenlabs.io/v1/speech-to-text',{method:'POST',headers:{'xi-api-key':key},body:form,redirect:'error',signal:AbortSignal.timeout(180000)});
    const raw=response.headers.get('character-cost');credits=raw!==null&&raw.trim()!==''&&Number.isFinite(Number(raw))&&Number(raw)>=0?Number(raw):null;
    if(!response.ok)throw Error('stt-status');
    const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>1500000)throw Error('stt-size');chunks.push(chunk);}
    const transcript=normalizeVideoTranscript(JSON.parse(Buffer.concat(chunks).toString('utf8')),v.duration);
    // Persist before replying so disconnect/reload/resend cannot silently bill the same file twice.
    await save(path,{...transcript,at:new Date().toISOString(),duration:v.duration,credits});
    try{store.speech.finish(attempt,'complete',credits);}catch{}return {...transcript,cached:false,credits};
   }catch(error){
    if(attempt)try{store.speech.finish(attempt,submitted?'uncertain':'failed',credits);}catch{}
    try{await save(path,{status:'failed',at:new Date().toISOString(),duration:v.duration});}catch{}
    return {status:'failed',error:submitted?'音轨转写未完成，未自动重试；上游可能已扣费。可以点击重试转写。':'转写暂存不可用，本次未提交付费请求。'};
   }finally{flights.delete(hash);active=null;}
  })();flights.set(hash,flight);return flight;
 }};
}
