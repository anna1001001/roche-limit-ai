import {randomUUID} from 'node:crypto';
import {guardBackgroundTask} from './background-task.mjs';
import {ChatError} from './anthropic.mjs';
import {converse} from './space.mjs';
import {speechDefaults} from './speech.mjs';
import {phoneConnectedEvent} from './phone-prompt.mjs';
import {validatePhoneSummary} from './phone-memory.mjs';
export function createPhone({store,provider,apiKey,settings,ready,isBusy=()=>false,summarizeMemory,request=fetch,credentials=()=>({key:process.env.ELEVENLABS_API_KEY?.trim(),voice:process.env.ELEVENLABS_VOICE_ID?.trim()})}){
 const jobs=new Map(),memoryJobs=new Set();
 const checked=id=>{const c=store.calls.get(id);if(!c||!store.hasConversation(c.conversation))throw new ChatError('通话记录不可用。');return c;};
 const active=id=>{const c=checked(id);if(c.status!=='active')throw new ChatError('通话已经结束。');return c;};
 const configured=()=>Boolean(credentials().key&&credentials().voice);
 function end(id,reason='ended'){checked(id);store.calls.end(id,reason==='interrupted'?'interrupted':'ended');jobs.get(id)?.abort();}
 const timer=setInterval(guardBackgroundTask('phone_watchdog',()=>{for(const c of store.calls.stale())end(c.id,'interrupted');}),15000);timer.unref();
 async function reply(id,user,event){
  const call=active(id),line=store.calls.add(id,'assistant','','pending'),controller=new AbortController();jobs.set(id,controller);let text='';
  try{
   const opts=settings();const background=store.page(undefined,call.conversation).turns.slice(-12).map(t=>({user:t.user_deleted?'':t.user_text,assistant:t.assistant_deleted?'':t.assistant_text}));
   while(background.length>1&&JSON.stringify(background).length>18000)background.shift();
   const prior=store.calls.lines(id).filter(l=>l.id!==line.id&&l.text&&l.role!=='system').slice(-40).map(l=>({role:l.role,content:l.text}));
   // Messages transports require an initial user-role envelope; this is explicitly
   // system-origin control data, never persisted as an User utterance.
   if(event==='connected'||prior[0]?.role==='assistant')prior.unshift({role:'user',content:phoneConnectedEvent});
   const result=await converse({store,provider,apiKey,model:opts.model,settings:{...opts,memoryQuery:user,phoneEvent:event,phoneBackground:JSON.stringify(background)},conversation:call.conversation,purpose:'phone',readOnly:true,messages:prior,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(180000)]),onDelta:delta=>{text+=delta;store.calls.update(line.id,text,'pending');}});
   text=result.text;store.calls.update(line.id,text,'complete');
   if(controller.signal.aborted||store.calls.get(id).status!=='active')return;
   const {key,voice}=credentials(),cfg={...speechDefaults,...store.preferences().speech};const attempt=randomUUID();store.speech.begin(attempt,cfg.model,Array.from(text).length);
   try{
    const r=await request('https://api.elevenlabs.io/v1/text-to-speech/'+encodeURIComponent(voice)+'?output_format=mp3_44100_128',{method:'POST',headers:{'xi-api-key':key,'content-type':'application/json'},redirect:'error',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(120000)]),body:JSON.stringify({text,model_id:cfg.model,voice_settings:{stability:cfg.stability,similarity_boost:cfg.similarity}})});
    if(!r.ok||!r.headers.get('content-type')?.startsWith('audio/'))throw Error('tts');const bytes=Buffer.from(await r.arrayBuffer());if(bytes.length>30000000)throw Error('size');store.calls.audio(line.id,bytes);const raw=r.headers.get('character-cost'),credit=raw!==null&&Number.isFinite(Number(raw))?Number(raw):null;store.speech.finish(attempt,'complete',credit);
   }catch{store.speech.finish(attempt,'uncertain');store.calls.add(id,'system','声音生成未完成，文字已保存。未自动重试。');}
  }catch{store.calls.update(line.id,text,'interrupted');store.calls.add(id,'system','回复中断，已收到的文字保留；未自动重试。');}
  finally{jobs.delete(id);}
 }
 return {
  close(){clearInterval(timer);for(const [id]of jobs)end(id,'interrupted');},
  status(){return {configured:configured(),busy:jobs.size>0};},
  list(c,trash=false){if(!store.hasConversation(c))throw new ChatError('对话不存在。');return store.calls.list(c,trash);},
  read(id){const call=checked(id);return {call,lines:store.calls.lines(id).map(l=>({...l,hasAudio:store.calls.hasAudio(l.id),favorite:store.calls.isFavorite(l.id),saved:store.calls.saved(l.id)||null})),busy:jobs.has(id)};},
  start(c){if(!store.hasConversation(c)||!store.latest(c))throw new ChatError('请先打开已有故事对话。');if(!configured()||!ready(settings().connection)||!settings().model)throw new ChatError('请配置当前Claude连接和ElevenLabs音色。');if(isBusy()||jobs.size)throw new ChatError('请等当前生成结束。');if(store.conversations().some(c=>store.calls.list(c.id).some(x=>x.status==='active')))throw new ChatError('另一个电话仍在进行，请先挂断。');return store.calls.start(c);},
  trash(id,value){const c=checked(id);if(c.status==='active'||jobs.has(id))throw new ChatError('请先挂断再删除记录。');store.calls.trash(id,value);return {saved:true};},
  favorite(id){const l=store.calls.line(id);if(!l)throw new ChatError('录音不存在。');checked(l.call_id);return store.calls.favorite(id);},
  beat(id){active(id);store.calls.beat(id);},end,
  greet(id){active(id);if(store.calls.lines(id).length)return {accepted:false};if(jobs.has(id)||isBusy())throw new ChatError('请等当前生成结束。');store.calls.add(id,'system','语音连接已建立。');reply(id,'','connected').catch(()=>{});return {accepted:true};},
  interrupt(id){active(id);jobs.get(id)?.abort();},
  async speak(id,input){active(id);if(jobs.has(id)||isBusy())throw new ChatError('正在回复，请稍候或先打断。');if(typeof input.utteranceId!=='string'||!/^[a-f0-9-]{36}$/i.test(input.utteranceId))throw new ChatError('片段标识无效。');const old=store.calls.line(input.utteranceId);if(old){if(old.call_id!==id)throw new ChatError('片段不属于此通话。');return old;}
   let text=input.text;const lock=new AbortController();jobs.set(id,lock);
   try{
    if(input.audio){const bytes=Buffer.from(input.audio,'base64');if(bytes.length>5000000||!['audio/webm','audio/mp4','audio/ogg'].includes(input.mime?.split(';')[0]))throw new ChatError('录音格式或长度不支持。');const form=new FormData();form.append('model_id','scribe_v2');form.append('tag_audio_events','false');form.append('file',new Blob([bytes],{type:input.mime}),'voice.'+(input.mime.startsWith('audio/mp4')?'mp4':'webm'));const attempt=randomUUID();store.speech.begin(attempt,'scribe_v2',0);
     try{const r=await request('https://api.elevenlabs.io/v1/speech-to-text',{method:'POST',headers:{'xi-api-key':credentials().key},body:form,redirect:'error',signal:AbortSignal.any([lock.signal,AbortSignal.timeout(60000)])});if(!r.ok)throw Error('stt');text=(await r.json()).text;const raw=r.headers.get('character-cost'),credit=raw!==null&&Number.isFinite(Number(raw))?Number(raw):null;store.speech.finish(attempt,'complete',credit);}catch{store.speech.finish(attempt,'uncertain');throw new ChatError('语音识别未完成；未自动重试。');}
    }
    if(typeof text!=='string'||!text.trim()||text.length>8000)throw new ChatError('没有识别到有效语音。');const line=store.calls.add(id,'user',text.trim(),'complete',input.utteranceId);return line;
   }finally{jobs.delete(id);if(store.calls.get(id)?.status==='active'&&typeof text==='string'&&text.trim()&&store.calls.line(input.utteranceId))reply(id,text).catch(()=>{});}
  },
  audio(id){const l=store.calls.line(id);if(!l)throw new ChatError('录音不存在。');checked(l.call_id);return store.calls.audio(id);},
  playback(id,value){const l=store.calls.line(id);if(!l||!['playing','heard','interrupted'].includes(value))throw new ChatError('播放状态无效。');checked(l.call_id);store.calls.playback(id,value);},
  async save(id,input){
   if(store.recoveryStatus?.().pending){store.recoverResults();throw new ChatError('已有结果等待补存，请稍后查看，无需重复整理。');}
   const call=checked(id),ids=input.lineIds;
   if(call.trashed)throw new ChatError('请先从回收站恢复通话。');
   if(!Array.isArray(ids)||!ids.length||ids.length>30||ids.some(x=>typeof x!=='string'))throw new ChatError('请选择通话片段，一次最多30段。');
   const selected=[...new Set(ids)].map(x=>store.calls.line(x));
   if(selected.some(l=>!l||l.call_id!==id||!['user','assistant'].includes(l.role)))throw new ChatError('片段来源不匹配。');
   if(selected.some(l=>l.status==='pending'||!l.text?.trim()))throw new ChatError('所选片段尚无可保存的完整文字，请取消勾选空白或仍在生成的片段。');
   if((input.body!=null&&typeof input.body!=='string')||(input.title!=null&&typeof input.title!=='string'))throw new ChatError('记忆标题或内容格式无效。');
   const body=input.body?.trim()||'',customTitle=input.title?.trim()||'';
   if(body.length>1500||customTitle.length>100)throw new ChatError('自填标题最多100字，内容最多1500字；留空会自动总结。');
   if(memoryJobs.has(id))throw new ChatError('这次通话正在整理，请稍候，不必重复点击。');
   const lines=selected.filter(l=>!store.calls.saved(l.id)).sort((a,b)=>a.seq-b.seq);
   if(!lines.length)return {id:store.calls.saved(selected[0].id),duplicate:true,savedCount:0};
   memoryJobs.add(id);
   try{
    if(!body&&typeof summarizeMemory!=='function')throw new ChatError('通话记忆整理暂不可用，未保存，请稍后重试。');
    const parts=body?[{kind:'event',title:customTitle||'通话中确认的事项',body,lineIds:lines.map(l=>l.id)}]:await summarizeMemory(call.conversation,lines);
    if(!body)validatePhoneSummary(parts,lines);
    if(!parts.length)return {savedCount:0,noMemories:true};
    const result=await store.commitPhoneMemory({id,conversation:call.conversation,lines:lines.map(({id,text,status})=>({id,text,status})),parts,customTitle,summarized:!body});
    if(result?.stale)throw new ChatError('通话已变化，旧整理结果没有覆盖新记录。');
    return result;
   }catch(error){if(error.resultPending)throw new ChatError('通话整理结果已暂存，等待补存；不必再次调用模型。');throw error;}finally{memoryJobs.delete(id);}
  },
 };
}
