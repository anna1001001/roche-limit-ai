import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange} from './i18n.js';
import './i18n-chat.js';
import {uploadLimits} from './upload-limits.js';
import {initLocationPicker,mapPreview} from './location-map.js';
import {prepareImage} from './images.js';
import {prepareVideo,transcribeVideo,VIDEO_ACCEPT} from './videos.js';
import {videoSummary} from './video-policy.js';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
function ensureReadingActive(signal){if(signal?.aborted)throw new DOMException('读取已取消。','AbortError');}
function fileBase64(file,signal){
 ensureReadingActive(signal);
 return new Promise((resolve,reject)=>{
  const reader=new FileReader(),abort=()=>reader.abort(),clean=()=>signal?.removeEventListener('abort',abort);
  reader.onload=()=>{clean();resolve(reader.result.split(',')[1]);};
  reader.onerror=()=>{clean();reject(Error('文件读取失败。'));};
  reader.onabort=()=>{clean();reject(new DOMException('读取已取消。','AbortError'));};
  signal?.addEventListener('abort',abort,{once:true});reader.readAsDataURL(file);
 });
}
export async function readChatFile(file,{getToken=()=>'',signal,onProgress}={}){
 ensureReadingActive(signal);
 if(/\.(mp4|m4v|mov|webm)$/i.test(file.name)||file.type.startsWith('video/'))return prepareVideo(file,{signal,getToken,onProgress});
 if(/\.pdf$/i.test(file.name)){if(file.size>uploadLimits.binaryFileBytes)throw Error('PDF 请控制在 40 MB 以内。');const data=await fileBase64(file,signal);ensureReadingActive(signal);if(!data.startsWith('JVBERi0'))throw Error('这不是有效的 PDF。');return {kind:'pdf',name:file.name,data};}
 if(/\.(docx|xlsx)$/i.test(file.name)){
  if(file.size>uploadLimits.binaryFileBytes)throw Error('Office 文件请控制在 40 MB 以内。');
  const data=await fileBase64(file,signal);ensureReadingActive(signal);
  let response;
  try{response=await fetch('/api/attachments/office',{method:'POST',signal,headers:{'content-type':'application/json','x-csrf-token':getToken()},body:JSON.stringify({name:file.name,data})});}catch(error){if(error.name==='AbortError')throw error;throw Error('暂时无法读取 Office 文件，请连上电脑后重试。');}
  const result=await response.json().catch(()=>{throw Error('文件读取暂时没有响应，请重试。');});ensureReadingActive(signal);if(!response.ok)throw Error(result.error||'文件读取失败。');return result;
 }
 if(!/\.(txt|md|csv|json|log)$/i.test(file.name))throw Error('支持视频 MP4、MOV、WebM，以及 PDF、DOCX、XLSX、TXT、MD、CSV、JSON、LOG。');
 if(file.size>uploadLimits.textFileBytes)throw Error('文字文件最多 60000 字。');
 const buffer=await file.arrayBuffer();ensureReadingActive(signal);const text=new TextDecoder('utf-8',{fatal:true}).decode(buffer);
 if(!text.trim()||text.length>uploadLimits.textFileChars||text.includes('\u0000'))throw Error('文字文件需非空，最多 60000 字。');return {kind:'text',name:file.name,text};
}
let reader;
function showReader(title,content){
 if(!reader){reader=el('dialog','attachment-reader');reader.innerHTML="<div class=\"dialog-heading\"><h2></h2><button type=\"button\" class=\"icon-button\" aria-label=\"关闭附件\" data-i18n-aria-label=\"关闭附件\">×</button></div><div class=\"attachment-reader-body\"></div>";reader.querySelector('button').onclick=()=>reader.close();document.body.append(reader);}
 reader.querySelector('h2').textContent=title;reader.querySelector('.attachment-reader-body').replaceChildren(content);reader.showModal();
}
export function openPhoto(source){const img=el('img','full-chat-photo');img.src=source;uiAttrDyn(img,'alt',()=>uiT('聊天图片'));showReader('照片',img);uiText(reader.querySelector('h2'),'照片');}
export function attachmentCard(a,options){
 if(a.kind==='video')return videoAttachment(a,options);
 const b=el('button','attachment-card');b.type='button';b.append(el('span','attachment-symbol',a.kind==='location'?'⌖':'▤'),el('strong','',a.name),uiTextDyn(el('small',''),()=>a.kind==='location'?(a.address||uiT('分享的地点')):a.kind==='pdf'?uiT('PDF 文件'):uiT("{v0} 字符 · 查看全文",{v0:(a.characters??(a.text||'').length).toLocaleString()})));
 if(a.kind==='location'&&Number.isFinite(a.latitude))b.prepend(mapPreview(a));
 b.onclick=async()=>{
  const content=el('div','preserve');
  uiTextDyn(content,()=>a.kind==='text'?(a.text??uiT('正在读取全文…')):a.kind==='location'?[a.address,a.latitude!==undefined?`${a.latitude}, ${a.longitude}`:''].filter(Boolean).join('\n'):uiT('这份 PDF 保存在这条消息中。'));
  if(a.kind==='location'&&a.latitude!==undefined){const link=uiTextDyn(el('a','text-button'),()=>uiT('在地图中打开 ↗'));link.href='https://maps.apple.com/?ll='+a.latitude+','+a.longitude;link.target='_blank';link.rel='noopener noreferrer';content.append(link);const preview=mapPreview(a);preview.classList.add('expanded-location-map');content.prepend(preview);}
  let temporaryURL;
  if(a.kind==='pdf'&&(a.url||a.data)){const link=uiTextDyn(el('a','text-button'),()=>uiT('打开 PDF ↗'));if(a.url)link.href=a.url;else{temporaryURL=URL.createObjectURL(new Blob([Uint8Array.from(atob(a.data),c=>c.charCodeAt(0))],{type:'application/pdf'}));link.href=temporaryURL;}link.target='_blank';link.rel='noopener noreferrer';content.append(link);}
  showReader(a.name,content);
  if(temporaryURL)reader.addEventListener('close',()=>URL.revokeObjectURL(temporaryURL),{once:true});
  if(a.kind==='text'&&a.text===undefined&&a.url){
   const load=async()=>{uiTextDyn(content,()=>uiT('正在读取全文…'));try{const response=await fetch(a.url);if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(data.error||'暂时无法读取全文。');}content.textContent=await response.text();}catch(error){uiTextDyn(content,()=>uiT(error.message));const retry=uiTextDyn(el('button','text-button'),()=>uiT('重新读取'));retry.type='button';retry.onclick=load;content.append(retry);}};
   await load();
  }
 };return b;
}
function videoAttachment(a,{onReading=()=>{},onChange=()=>{},signal}={}){
 const wrap=el('div','chat-video-attachment'),label=el('strong','',a.name),note=uiTextDyn(el('small',''),()=>videoSummary(a));wrap.append(label,note);
 if(a.samplingVersion===2){const details=el('details'),summary=uiTextDyn(el('summary',''),()=>uiT('识别范围与费用'));details.append(summary,uiTextDyn(el('small',''),()=>uiT('默认每秒一帧，变化处补帧。首次发送全部采样；后续保留字幕和概览。视觉 Token 为本地估算，不含文字、回复及缓存费用；转写另计 ElevenLabs 额度。快速动作和小字仍可能遗漏。')));wrap.append(details);}
 if(a.url){const video=el('video','chat-attached-video');video.controls=true;video.playsInline=true;video.preload='none';video.src=a.url;video.setAttribute('aria-label',a.name);wrap.append(video);const fallback=uiTextDyn(el('a','text-button'),()=>uiT('打开原视频 ↗'));fallback.href=a.url;fallback.target='_blank';fallback.rel='noopener noreferrer';wrap.append(fallback);}
 else{const preview=el('button','attachment-card');preview.type='button';preview.append(el('span','attachment-symbol','▶'),label,note);uiAttrDyn(preview,"aria-label",()=>uiT('播放待发送视频：')+a.name);preview.onclick=()=>{
  const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(a.data),c=>c.charCodeAt(0))],{type:a.mime})),video=el('video','chat-attached-video');video.controls=true;video.playsInline=true;video.src=url;
  showReader(a.name,video);reader.addEventListener('close',()=>{video.pause();video.removeAttribute('src');video.load();URL.revokeObjectURL(url);},{once:true});video.play().catch(()=>{});
 };wrap.prepend(preview);
  if(['failed','unavailable'].includes(a.transcript?.status)){const retry=uiTextDyn(el('button','text-button'),()=>uiT('重试转写（可能另计费）'));retry.type='button';retry.onclick=async()=>{retry.disabled=true;uiTextDyn(retry,()=>uiT('正在转写…'));onReading(true);try{const status=await fetch('/api/status',{signal}).then(r=>r.json());a.transcript=await transcribeVideo(a,{getToken:()=>status.csrfToken,retry:true,signal});uiTextDyn(note,()=>videoSummary(a));onChange();if(['complete','empty'].includes(a.transcript.status))retry.remove();}catch(error){if(error.name!=='AbortError')uiTextDyn(note,()=>uiT('暂时无法连接转写服务。'));}finally{retry.disabled=false;uiTextDyn(retry,()=>uiT('重试转写（可能另计费）'));onReading(false);}};wrap.append(retry);}
 }
 if(a.transcript?.status==='complete'||a.transcriptUrl){const transcript=uiTextDyn(el('button','text-button'),()=>uiT('查看音轨文字'));transcript.type='button';transcript.onclick=async()=>{const body=uiTextDyn(el('div','preserve'),()=>uiT('正在读取音轨文字…'));showReader(a.name+' · 音轨文字',body);try{if(a.transcript?.text!==undefined)body.textContent=a.transcript.text;else{const response=await fetch(a.transcriptUrl);if(!response.ok)throw Error('音轨文字暂不可读取，请刷新重试。');body.textContent=await response.text();}}catch(error){uiTextDyn(body,()=>uiT(error.message));}};wrap.append(transcript);}
 return wrap;
}
export function initChatExtras({images,attachments,conversation,notify,onChange,onSend,getToken,onReading=()=>{}}){
 const composer=document.querySelector('#composer');const plus=el('button','composer-plus');plus.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';plus.type='button';uiAttrDyn(plus,"aria-label",()=>uiT('添加照片、视频、文件或位置'));plus.setAttribute('aria-expanded','false');
 const panel=el('div','composer-tray');panel.hidden=true;uiAttrDyn(panel,"aria-label",()=>uiT('聊天附件'));const preview=el('div','chat-image-preview');composer.before(preview);composer.prepend(plus);composer.after(panel);
 plus.onclick=()=>{panel.hidden=!panel.hidden;plus.setAttribute('aria-expanded',String(!panel.hidden));if(!panel.hidden)composer.querySelector('textarea').blur();};
 composer.querySelector('textarea').addEventListener('focus',()=>{panel.hidden=true;plus.setAttribute('aria-expanded','false');});
 const icons={视频:'<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3Z"/>',照片:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m4 18 5-5 4 3 4-6 4 6"/>',拍照:'<path d="M8 6 10 3h4l2 3h5v14H3V6Z"/><circle cx="12" cy="13" r="4"/>',文件:'<path d="M5 2h9l5 5v15H5Z M14 2v6h5 M8 13h8M8 17h6"/>',位置:'<path d="M19 9c0 6-7 13-7 13S5 15 5 9a7 7 0 1 1 14 0Z"/><circle cx="12" cy="9" r="2"/>'};
 function action(name,fn){const b=el('button','tray-action');b.type='button';b.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;b.append(uiText(el('span',''),name));b.onclick=fn;panel.append(b);return b;}
 const photoInput=el('input');photoInput.type='file';photoInput.multiple=true;photoInput.accept='image/jpeg,image/png,image/webp';photoInput.hidden=true;uiAttrDyn(photoInput,"aria-label",()=>uiT('选择聊天照片'));
 const camera=photoInput.cloneNode();camera.multiple=false;camera.setAttribute('capture','environment');uiAttrDyn(camera,"aria-label",()=>uiT('拍摄聊天照片'));
 const fileInput=el('input');fileInput.type='file';fileInput.multiple=true;fileInput.accept='.pdf,.docx,.xlsx,.txt,.md,.csv,.json,.log,'+VIDEO_ACCEPT;fileInput.hidden=true;uiAttrDyn(fileInput,"aria-label",()=>uiT('选择聊天文件'));const videoInput=el('input');videoInput.type='file';videoInput.multiple=true;videoInput.accept=VIDEO_ACCEPT;videoInput.hidden=true;uiAttrDyn(videoInput,"aria-label",()=>uiT('选择聊天视频'));composer.append(photoInput,camera,fileInput,videoInput);
 action('照片',()=>photoInput.click());action('视频',()=>videoInput.click());action('拍照',()=>camera.click());action('文件',()=>fileInput.click());
 const openLocation=initLocationPicker({conversation,onSend,getToken});action('位置',()=>{panel.hidden=true;plus.setAttribute('aria-expanded','false');openLocation();});

 function done(){panel.hidden=true;plus.setAttribute('aria-expanded','false');paint();onChange();}
 let reading=false;
 function fits(pics,files){return new TextEncoder().encode(JSON.stringify({pics,files})).length<=uploadLimits.draftBundleBytes;}
 async function loadBatch(files,kind){
  if(reading||!files.length)return;const id=conversation(),jobs=files.map(file=>({file,image:kind??file.type.startsWith('image/')}));
  if((images.get(id)?.length||0)+jobs.filter(j=>j.image).length>10||(attachments.get(id)?.length||0)+jobs.filter(j=>!j.image).length>10){notify('每条消息最多 10 张图片和 10 个文件。请减少选择；原有附件保持不变。');photoInput.value=camera.value=fileInput.value=videoInput.value='';return;}
  reading=true;onReading(true);plus.disabled=true;const errors=[];let added=0;const controller=new AbortController(),cancel=uiTextDyn(el('button','text-button'),()=>uiT('取消读取'));cancel.type='button';cancel.onclick=()=>controller.abort();preview.append(cancel);
  try{for(const [index,job]of jobs.entries()){
   if(conversation()===id)notify(()=>uiT('正在读取 {index}/{count}…',{index:index+1,count:jobs.length}));
   try{if(controller.signal.aborted)break;const value=job.image?await prepareImage(job.file):await readChatFile(job.file,{getToken,signal:controller.signal,onProgress:(message,detail)=>{if(conversation()===id)notify(()=>detail?uiT(detail.source,detail.params):uiT(message));}}),pics=[...(images.get(id)||[])],docs=[...(attachments.get(id)||[])];(job.image?pics:docs).push(value);if(!fits(pics,docs))throw Error('总传输体积超过 60 MB，请分批发送。');if(job.image)images.set(id,pics);else attachments.set(id,docs);added++;if(value.kind==='video'&&['failed','unavailable'].includes(value.transcript?.status))errors.push(job.file.name+'：画面已添加，'+(value.transcript.error||'音轨未转写，可在附件上重试。'));}
   catch(e){errors.push(job.file.name+'：'+(e.message.includes('encoded data')?'请保存为 UTF-8 编码。':e.message));if(e.name==='AbortError')break;}
  }}finally{cancel.remove();reading=false;onReading(false);plus.disabled=false;photoInput.value=camera.value=fileInput.value=videoInput.value='';if(conversation()===id){done();notify(errors.length?()=>uiT('已添加 {count} 个。',{count:added})+errors.join('；'):'');}}
 }
 videoInput.onchange=()=>loadBatch([...videoInput.files],false);photoInput.onchange=()=>loadBatch([...photoInput.files],true);camera.onchange=()=>loadBatch([...camera.files],true);fileInput.onchange=()=>loadBatch([...fileInput.files],false);
 composer.addEventListener('paste',e=>{const files=[...e.clipboardData.items].filter(i=>i.kind==='file'&&i.type.startsWith('image/')).map(i=>i.getAsFile()).filter(Boolean);if(files.length){e.preventDefault();loadBatch(files,true);return;}const text=e.clipboardData.getData('text/plain'),field=composer.querySelector('textarea'),nextLength=field.value.length-(field.selectionEnd-field.selectionStart)+text.length;if(nextLength<=field.maxLength)return;e.preventDefault();if(text.length>uploadLimits.textFileChars){notify('这段文字超过 60000 字，请拆分；没有截断或发送。');return;}const id=conversation(),docs=attachments.get(id)||[];if(reading||docs.length>=10){notify('正在读取附件或文件已满 10 个，请稍后或移除一份再粘贴。');return;}const next=[...docs,{kind:'text',name:'粘贴的文字.txt',text}];if(!fits(images.get(id)||[],next)){notify('总传输体积超过 60 MB，请分批发送。');return;}attachments.set(id,next);done();notify('粘贴内容超过输入框的 8,000 字上限，已原样放入文字附件；发送时不会自动添加其他话。');});
 composer.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();});composer.addEventListener('drop',e=>{if(e.dataTransfer.files.length){e.preventDefault();loadBatch([...e.dataTransfer.files]);}});
 function paint(){
  preview.replaceChildren();const id=conversation(),pics=images.get(id)||[],docs=attachments.get(id)||[];preview.classList.toggle('has-video',docs.some(a=>a.kind==='video'));if(!pics.length&&!docs.length)return;
  const count=uiTextDyn(el('small','attachment-count'),()=>uiT("{v0}/10 张 · {v1}/10 个文件",{v0:pics.length,v1:docs.length}));preview.append(count);
  function tile(value,index,isImage){const wrap=el('div','draft-attachment');
   if(isImage){const b=el('button','preview-photo');b.type='button';uiAttrDyn(b,"aria-label",()=>uiT("查看待发送图片 {v0}",{v0:index+1}));const img=el('img');img.src=value;uiAttrDyn(img,'alt',()=>uiT("图片 {v0}",{v0:index+1}));b.append(img);b.onclick=()=>openPhoto(value);wrap.append(b);}else wrap.append(attachmentCard(value,{onReading:busy=>{reading=busy;onReading(busy);plus.disabled=busy;preview.querySelectorAll('.remove-attachment').forEach(b=>b.disabled=busy);},onChange}));
   const remove=el('button','remove-attachment','×');remove.type='button';uiAttrDyn(remove,"aria-label",()=>isImage?uiT("移除图片 {v0}",{v0:index+1}):uiT("移除文件 {v0}：{v1}",{v0:index+1,v1:value.name}));remove.onclick=()=>{const map=isImage?images:attachments,list=[...(map.get(id)||[])];list.splice(index,1);if(list.length)map.set(id,list);else map.delete(id);paint();onChange();};wrap.append(remove);preview.append(wrap);
  }
  pics.forEach((v,i)=>tile(v,i,true));docs.forEach((v,i)=>tile(v,i,false));
 }
 return {paint};
}

