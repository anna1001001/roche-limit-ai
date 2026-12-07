import {t,uiLocale} from './i18n.js';
import './i18n-chat.js';
// Local, deterministic sampling. No provider calls or story state in this module.
export const videoPolicy=Object.freeze({version:2,maxSeconds:300,maxExtra:60,maxSheets:91,maxFrameChars:80000,maxPayloadChars:3200000,maxTranscriptChars:24000,maxRequestTokens:80000,maxRequestImages:100});
export function videoSampleTimes(duration,step=1){
 if(!Number.isFinite(duration)||duration<=0||duration>videoPolicy.maxSeconds)throw Error('视频需在 5 分钟以内。');
 const end=Math.max(0,duration-Math.min(.05,duration/4)),times=[];
 for(let t=0;t<end;t+=step)times.push(Number(t.toFixed(3)));
 if(!times.length||end-times.at(-1)>.1)times.push(Number(end.toFixed(3)));
 return times;
}
export function frameChange(a,b){
 if(!a||a.length!==b.length)return 0;
 let sum=0,changed=0;for(let i=0;i<a.length;i+=4){const d=(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]))/765;sum+=d;if(d>.12)changed++;}
 const pixels=a.length/4;return Math.max(sum/pixels,changed/pixels*.35);
}
export function extraSampleTimes(duration,probes,baseline=videoSampleTimes(duration)){
 const candidates=new Map();
 for(let i=1;i<probes.length;i++){
  const score=frameChange(probes[i-1].pixels,probes[i].pixels);if(score<.055)continue;
  // Quarter-second probes around the changing interval; the 1 fps baseline is never removed.
  const t=probes[i].time;for(const time of [t-.25,t,t+.25]){
   const v=Number(Math.max(0,Math.min(duration-.01,time)).toFixed(3));
   if(v<0||baseline.some(x=>Math.abs(x-v)<.1))continue;
   candidates.set(v,Math.max(score,candidates.get(v)||0));
  }
 }
 const ranked=[...candidates].map(([time,score])=>({time,score})).sort((a,b)=>b.score-a.score||a.time-b.time);
 // Spread extra frames across the whole clip instead of spending all of them on its opening.
 const slots=Math.min(videoPolicy.maxExtra,Math.max(4,Math.ceil(duration))),selected=[],buckets=new Map();
 for(const x of ranked){const bucket=Math.min(9,Math.floor(x.time/duration*10));if((buckets.get(bucket)||0)>=Math.max(3,Math.ceil(slots/10)))continue;selected.push(x.time);buckets.set(bucket,(buckets.get(bucket)||0)+1);if(selected.length===slots)break;}
 return selected.sort((a,b)=>a-b);
}
export const imageTokenEstimate=(width,height)=>Math.max(Math.ceil(width/28)*Math.ceil(height/28),Math.ceil(width*height/750));
export function videoSummary(a){
 const count=a.frameCount??a.frames?.reduce((n,f)=>n+(f.times?.length||1),0)??0,tokens=a.visualTokens??a.frames?.reduce((n,f)=>n+(f.width?imageTokenEstimate(f.width,f.height):1000),0)??0;
 const status=a.transcriptStatus??a.transcript?.status;
 const sound={complete:'音轨已转写',empty:'未识别到语音',unavailable:'转写未配置',failed:'转写失败，未自动重试'}[status]||'未转写音轨';
 return t('{seconds} 秒 · {count} 帧 · {sound}',{seconds:Math.ceil(a.duration),count,sound:t(sound)})+(a.samplingVersion===2?t(' · 画面约 {tokens} Token',{tokens:tokens.toLocaleString(uiLocale())}):'');
}
