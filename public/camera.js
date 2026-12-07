import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange} from './i18n.js';
import './i18n-chat.js';
import {prepareImage} from './images.js';
import {uuid} from './mobile.js';
export const deviceId=uuid();
export const deviceKind=/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)?'mobile':'desktop';
export function initCamera(getToken,notify){
 const dialog=document.createElement('dialog');dialog.className='camera-dialog';dialog.innerHTML="<div class=\"dialog-heading\"><h2><span data-i18n=\"看一眼\">看一眼</span></h2><button class=\"text-button\" id=\"camera-cancel\"><span data-i18n=\"取消\">取消</span></button></div><p id=\"camera-copy\"></p><label class=\"name-field\" id=\"camera-facing-label\"><span data-i18n=\"摄像头\">摄像头</span><select id=\"camera-facing\"><option value=\"user\" data-i18n=\"前置 / 默认摄像头\">前置 / 默认摄像头</option><option value=\"environment\" data-i18n=\"后置摄像头\">后置摄像头</option></select></label><video id=\"camera-live\" autoplay muted playsinline hidden aria-label=\"实时取景\" data-i18n-aria-label=\"实时取景\"></video><img id=\"camera-preview\" alt=\"本次拍摄预览\" data-i18n-alt=\"本次拍摄预览\" hidden><p id=\"camera-state\" role=\"status\"></p><div><button id=\"camera-take\" class=\"primary-button\"><span data-i18n=\"拍一张\">拍一张</span></button><button id=\"camera-send\" class=\"text-button\" hidden><span data-i18n=\"发送这张\">发送这张</span></button></div>";
 document.body.append(dialog);const $=s=>dialog.querySelector(s);let active,image='',stream,epoch=0,expiry;const video=$('#camera-live');
 if(deviceKind==='desktop')$('#camera-facing').replaceChildren(uiText(new Option('','default'),'本机内置 / USB 默认摄像头'));
 else uiTextDyn($('#camera-facing').options[0],()=>uiT('手机前置摄像头（默认）'));
 const stop=()=>{stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;video.hidden=true;};
 const reply=async body=>{const r=await fetch('/api/camera/reply',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':getToken()},body:JSON.stringify({...body,id:active.id,token:active.token,deviceId})});const d=await r.json();if(!r.ok)throw Error(d.error||'发送失败。');return d;};
 const cancel=()=>{if(active)reply({cancel:true}).catch(()=>{});active=null;clearTimeout(expiry);epoch++;stop();dialog.close();};
 $('#camera-cancel').onclick=cancel;dialog.addEventListener('cancel',e=>{e.preventDefault();cancel();});dialog.addEventListener('close',()=>{if(active)cancel();});
 async function startPreview(){if(!active)return;const round=++epoch;stop();image='';$('#camera-preview').hidden=true;$('#camera-send').hidden=true;$('#camera-facing').disabled=true;$('#camera-take').disabled=true;uiTextDyn($('#camera-state'),()=>uiT('正在连接摄像头…'));
  try{if(active.target==='home'){await reply({confirm:true});if(round!==epoch)return;active=null;dialog.close();return;}
   if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia)throw new DOMException('请使用已信任的 HTTPS 地址，或在电脑浏览器打开 localhost 地址。','SecurityError');
   let late=false,timer;
   const acquire=navigator.mediaDevices.getUserMedia({video:{...(deviceKind==='mobile'?{facingMode:{ideal:$('#camera-facing').value}}:{}),width:{ideal:1280},height:{ideal:960}},audio:false}).then(s=>{if(late||round!==epoch){s.getTracks().forEach(t=>t.stop());throw new DOMException('拍照请求已结束。','AbortError');}return s;});
   let acquired;try{acquired=await Promise.race([acquire,new Promise((_,reject)=>{timer=setTimeout(()=>{late=true;reject(new DOMException('浏览器相机启动超时，请检查是否允许相机权限。','TimeoutError'));},15000);})]);}finally{clearTimeout(timer);}
   if(round!==epoch){acquired.getTracks().forEach(t=>t.stop());return;}stream=acquired;
   video.muted=true;video.playsInline=true;video.hidden=false;video.srcObject=stream;
   let readyTimer;try{await Promise.race([(async()=>{await video.play();if(video.readyState<2)await new Promise(resolve=>video.addEventListener('loadeddata',resolve,{once:true}));})(),new Promise((_,reject)=>{readyTimer=setTimeout(()=>reject(new DOMException('相机未返回可用画面，请重试。','TimeoutError')),6000);})]);}finally{clearTimeout(readyTimer);}
   if(round!==epoch)return;uiTextDyn($('#camera-state'),()=>uiT('实时取景中。选好画面后，按下拍照。'));uiTextDyn($('#camera-take'),()=>uiT('拍照'));
  }catch(e){if(round===epoch){const messages={NotAllowedError:'相机权限未允许。请在浏览器网站设置中允许相机。',NotFoundError:'没有找到本机摄像头。电脑旁的独立相机请使用默认拍照请求。',NotReadableError:'相机被其他程序占用，或暂时无法读取。'};uiTextDyn($('#camera-state'),()=>uiT(messages[e.name]||e.message));try{await reply({failure:e.name||'CaptureError'});}catch{}if(round===epoch){active=null;$('#camera-send').hidden=true;uiTextDyn($('#camera-cancel'),()=>uiT('关闭'));}}}finally{if(round===epoch){if(!active)stop();$('#camera-facing').disabled=!active;$('#camera-take').disabled=!active;}}
 };
 $('#camera-facing').onchange=()=>startPreview();
 $('#camera-take').onclick=async()=>{
  if(!active)return;if(!stream)return startPreview();
  const round=epoch;$('#camera-take').disabled=true;$('#camera-facing').disabled=true;
  try{
   if(video.readyState<2||!video.videoWidth)throw Error('画面尚未就绪，请稍后重试。');
   const canvas=document.createElement('canvas');canvas.width=video.videoWidth;canvas.height=video.videoHeight;canvas.getContext('2d').drawImage(video,0,0);stop();
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.9));if(!blob)throw Error('拍照失败，请重试。');
   const captured=await prepareImage(blob);if(round!==epoch)return;image=captured;
   $('#camera-preview').src=image;$('#camera-preview').hidden=false;$('#camera-send').hidden=false;
   uiTextDyn($('#camera-state'),()=>uiT('摄像头已关闭。确认后才会发送给 Claude。'));uiTextDyn($('#camera-take'),()=>uiT('重拍'));
  }catch(e){if(round===epoch){stop();uiTextDyn($('#camera-state'),()=>uiT(e.message));uiTextDyn($('#camera-take'),()=>uiT('重新打开相机'));}}
  finally{if(round===epoch){$('#camera-take').disabled=false;$('#camera-facing').disabled=false;}}
 };
 $('#camera-send').onclick=async()=>{if(!active||!image)return;const round=epoch;$('#camera-send').disabled=true;try{await reply({image});if(round!==epoch)return;active=null;clearTimeout(expiry);stop();dialog.close();}catch(e){if(round===epoch)uiTextDyn($('#camera-state'),()=>uiT(e.message));}finally{if(round===epoch)$('#camera-send').disabled=false;}};
 return event=>{if(active)cancel();active=event;image='';epoch++;uiTextDyn($('#camera-cancel'),()=>uiT('取消'));$('#camera-take').disabled=false;$('#camera-facing').disabled=false;$('#camera-send').disabled=false;$('#camera-preview').hidden=true;$('#camera-send').hidden=true;$('#camera-state').textContent='';$('#camera-facing-label').hidden=event.target==='home';uiTextDyn($('#camera-copy'),()=>event.target==='home'?uiT('Claude 请求拍一张电脑旁摄像头的照片。确认后拍摄一次并发送。'):uiT('Claude 请求通过你正在使用的这台设备拍一张照片。你可以拍摄后预览，也可以取消。'));uiTextDyn($('#camera-take'),()=>event.target==='home'?uiT('确认拍摄并发送'):uiT('打开相机'));dialog.showModal();clearTimeout(expiry);expiry=setTimeout(()=>{if(!active)return;cancel();notify('拍照等待已结束，请重新发起拍照。');},90000);};
}
