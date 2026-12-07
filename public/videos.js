import {t as uiT} from './i18n.js';
import {frameDecodeError} from './i18n-media.js';
import {uploadLimits} from './upload-limits.js';
import {videoPolicy,videoSampleTimes,extraSampleTimes,imageTokenEstimate} from './video-policy.js';
export {videoSampleTimes} from './video-policy.js';
// Originals stay in the message; only bounded, timestamped frames enter model context.
export const VIDEO_ACCEPT='.mp4,.m4v,.mov,.webm,video/mp4,video/quicktime,video/webm';
function waitMedia(video,event,signal,run){
 return new Promise((resolve,reject)=>{
  let timer;
  const clean=()=>{clearTimeout(timer);video.removeEventListener(event,ok);video.removeEventListener('error',bad);signal?.removeEventListener('abort',abort);};
  const ok=()=>{clean();resolve();},bad=()=>{clean();reject(Error('浏览器无法读取这个视频，请转成 H.264 编码的 MP4 后重试。'));},abort=()=>{clean();reject(new DOMException('读取已取消。','AbortError'));};
  video.addEventListener(event,ok,{once:true});video.addEventListener('error',bad,{once:true});signal?.addEventListener('abort',abort,{once:true});
  timer=setTimeout(()=>{clean();reject(Error('视频读取超时，请选择较短的视频或转成 MP4。'));},20000);
  if(signal?.aborted)return abort();try{run();}catch(e){clean();reject(e);}
 });
}
function readBase64(file,signal){return new Promise((resolve,reject)=>{
 const r=new FileReader(),clean=()=>signal?.removeEventListener('abort',abort),abort=()=>r.abort();
 r.onload=()=>{clean();resolve(r.result.split(',')[1]);};r.onerror=()=>{clean();reject(Error('视频读取失败。'));};r.onabort=()=>{clean();reject(new DOMException('读取已取消。','AbortError'));};
 if(signal?.aborted)return reject(new DOMException('读取已取消。','AbortError'));signal?.addEventListener('abort',abort,{once:true});r.readAsDataURL(file);
});}
async function seekFrame(video,time,signal){
 if(!video.requestVideoFrameCallback){await waitMedia(video,'seeked',signal,()=>{video.currentTime=time;});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return;}
 let handle,timer,abort;
 const presented=new Promise((resolve,reject)=>{
  handle=video.requestVideoFrameCallback(resolve);
  timer=setTimeout(()=>reject(frameDecodeError(time)),10000);
  abort=()=>reject(new DOMException('读取已取消。','AbortError'));signal?.addEventListener('abort',abort,{once:true});
 });
 // Register before seeking: waiting for a *subsequent* played frame can hang at the last frame.
 try{await Promise.all([presented,waitMedia(video,'seeked',signal,()=>{video.currentTime=time;})]);}
 finally{video.pause();clearTimeout(timer);video.cancelVideoFrameCallback(handle);signal?.removeEventListener('abort',abort);}
}
export async function transcribeVideo(a,{getToken=()=>'',signal,retry=false}={}){
 try{
  const response=await fetch('/api/attachments/video/transcribe',{method:'POST',signal,headers:{'content-type':'application/json','x-csrf-token':getToken()},body:JSON.stringify({name:a.name,mime:a.mime,data:a.data,duration:a.duration,retry})});
  const result=await response.json();if(!response.ok)throw Error(result.error||'音轨转写失败。');return result;
 }catch(error){if(error.name==='AbortError')throw error;return {status:'failed',error:'音轨转写未完成，未自动重试；上游可能已经计费。可点击重试转写。'};}
}
export async function prepareVideo(file,{signal,getToken=()=>'',onProgress=()=>{},transcribe=true}={}){
 if(!/\.(mp4|m4v|mov|webm)$/i.test(file.name)||!file.size||file.size>uploadLimits.videoFileBytes)throw Error('请选择 40 MB 以内的 MP4、MOV 或 WebM 视频。');
 const video=document.createElement('video'),url=URL.createObjectURL(file);video.muted=true;video.playsInline=true;video.preload='auto';
 // Keep a tiny rendered surface so frame-presented callbacks also work on mobile.
 video.style.cssText='position:fixed;left:0;top:0;width:1px;height:1px;opacity:.01;pointer-events:none';video.tabIndex=-1;video.setAttribute('aria-hidden','true');document.body.append(video);
 try{
  await waitMedia(video,'loadeddata',signal,()=>{video.src=url;video.load();});
  let duration=video.duration;
  // Some recorded WebM files have no duration header; seeking to the end resolves it.
  if(duration===Infinity){await waitMedia(video,'seeked',signal,()=>{video.currentTime=1e10;});duration=Number.isFinite(video.duration)?video.duration:video.currentTime;}
  const times=videoSampleTimes(duration);if(!video.videoWidth||!video.videoHeight)throw Error('这个文件没有可读取的视频画面。');
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d'),probe=document.createElement('canvas');probe.width=64;probe.height=36;
  const probeCtx=probe.getContext('2d',{willReadFrequently:true}),probes=[];
  const probeTimes=videoSampleTimes(duration,.5);
  for(const [i,time]of probeTimes.entries()){
   if(signal?.aborted)throw new DOMException('读取已取消。','AbortError');
   if(Math.abs(video.currentTime-time)>.001)await seekFrame(video,time,signal);
   probeCtx.drawImage(video,0,0,64,36);probes.push({time,pixels:probeCtx.getImageData(0,0,64,36).data});
   const progress={source:'正在检查镜头与动作 {percent}%…',params:{percent:Math.round((i+1)/probeTimes.length*100)}};onProgress(uiT(progress.source,progress.params),progress);
  }
  const extra=extraSampleTimes(duration,probes,times),all=[...times,...extra].sort((a,b)=>a-b),frames=[];
  // Four labeled frames per image: bound image count and token use without dropping baseline seconds.
  const tileScale=Math.min(1,384/Math.max(video.videoWidth,video.videoHeight)),tileWidth=Math.max(64,Math.round(video.videoWidth*tileScale)),tileHeight=Math.max(64,Math.round(video.videoHeight*tileScale)),rowHeight=tileHeight+24;
  canvas.width=tileWidth*2;canvas.height=rowHeight*2;
  let sheetTimes=[];
  const flush=()=>{
   const encoded=document.createElement('canvas');let image,width,height;
   const allowance=Math.min(videoPolicy.maxFrameChars,Math.floor(videoPolicy.maxPayloadChars/Math.ceil(all.length/4)));
   for(const scale of [1,.85,.7]){
    width=Math.round(canvas.width*scale);height=Math.round(canvas.height*scale);encoded.width=width;encoded.height=height;encoded.getContext('2d').drawImage(canvas,0,0,width,height);
    for(const quality of [.7,.55,.4]){image=encoded.toDataURL('image/jpeg',quality);if(image.length<=allowance)break;}if(image.length<=allowance)break;
   }
   if(image.length>allowance)throw Error('完整采样画面超过预算，请把视频分成较短片段发送；没有删除采样秒数。');
   frames.push({time:sheetTimes[0],times:sheetTimes,width,height,image});sheetTimes=[];
  };
  for(const [i,time]of all.entries()){
   if(signal?.aborted)throw new DOMException('读取已取消。','AbortError');
   if(Math.abs(video.currentTime-time)>.001)await seekFrame(video,time,signal);
   if(!sheetTimes.length){ctx.fillStyle='#101010';ctx.fillRect(0,0,canvas.width,canvas.height);}
   const cell=sheetTimes.length,x=(cell%2)*tileWidth,y=Math.floor(cell/2)*rowHeight;
   const scale=Math.min(tileWidth/video.videoWidth,tileHeight/video.videoHeight),w=video.videoWidth*scale,h=video.videoHeight*scale;
   ctx.drawImage(video,x+(tileWidth-w)/2,y+(tileHeight-h)/2,w,h);ctx.fillStyle='#fff';ctx.font='16px sans-serif';ctx.fillText(`${time.toFixed(2)} s`,x+8,y+tileHeight+18);
   sheetTimes.push(time);if(sheetTimes.length===4||i===all.length-1)flush();
   const progress={source:'正在提取画面 {count}/{total}…',params:{count:i+1,total:all.length}};onProgress(uiT(progress.source,progress.params),progress);
  }
  const data=await readBase64(file,signal),mime=/\.webm$/i.test(file.name)?'video/webm':/\.mov$/i.test(file.name)?'video/quicktime':'video/mp4';
  const a={kind:'video',name:file.name,mime,data,duration,frames,samplingVersion:2};
  if(new TextEncoder().encode(JSON.stringify(a)).length>uploadLimits.draftBundleBytes)throw Error('视频加完整采样超过 60 MB，请稍微压缩原视频或分段发送。');
  if(transcribe){const progress={source:'画面已就绪，正在用 ElevenLabs 转写音轨（按时长计费）…',params:{}};onProgress(uiT(progress.source,progress.params),progress);
  a.transcript=await transcribeVideo(a,{getToken,signal});}
  return a;
 }finally{video.pause();video.removeAttribute('src');video.load();video.remove();URL.revokeObjectURL(url);}
}
