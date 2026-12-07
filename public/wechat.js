import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange,getLanguage,registerCatalog} from './i18n.js';
import './i18n-chat.js';
import {uuid} from './uuid.js';
import {prepareImage} from './images.js';
import {prepareVideo} from './videos.js';
registerCatalog({
 '微信所属对话':'WeChat story','请选择微信来源对话':'Choose a story for WeChat','当前来源不可用，请选择对话。':'This story is unavailable. Choose a conversation.',
 '只用于当前微信，不写入来源故事记忆。':'Used only in this WeChat conversation; never written to story memory.','默认身份':'Default identity','未选择来源对话':'No story selected',
 '微信的来源对话不可用，请选择有效对话。':'The WeChat source is unavailable. Choose a valid conversation.',
 '消息不属于当前微信。':'This message belongs to another WeChat conversation.','记忆不属于当前微信。':'This memory belongs to another WeChat conversation.',
 '引用的消息不属于当前微信。':'The quoted message belongs to another WeChat conversation.','附件不属于当前微信。':'This attachment belongs to another WeChat conversation.',
 '微信原始来源不能更换。':'The original WeChat source cannot be changed.','请选择有效的来源对话。':'Choose a valid source conversation.'
});
const paths={back:'M15 5 8 12l7 7',more:'M5 12h.01M12 12h.01M19 12h.01',voice:'M8 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12m3-15a13 13 0 0 1 0 18',mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0V5Zm-3 6v1a6 6 0 0 0 12 0v-1M12 18v4m-4 0h8',smile:'M8 14c2 4 6 4 8 0M8 8h.01M16 8h.01',plus:'M12 5v14M5 12h14',file:'M6 3h8l4 4v14H6V3Zm8 0v5h4M9 12h6m-6 4h6',photo:'M3 4h18v16H3V4Zm1 13 5-6 4 4 3-3 4 5M8 8h.01'};
const icon=(name,circle=false)=>`<svg viewBox="0 0 24 24" aria-hidden="true">${circle?'<circle cx="12" cy="12" r="10.5"/>':''}<path d="${paths[name]}"/></svg>`;
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const button=(label,action,cls='')=>{const b=uiText(el('button',cls),label);b.type='button';b.onclick=action;return b;};
export function timeLabel(value,now=new Date()){
 const d=new Date(value),today=new Date(now.getFullYear(),now.getMonth(),now.getDate()),day=new Date(d.getFullYear(),d.getMonth(),d.getDate()),clock=d.toLocaleTimeString(uiLocale(),{hour:'2-digit',minute:'2-digit',hour12:false});
 if(+day===+today)return clock;const yesterday=new Date(today);yesterday.setDate(today.getDate()-1);if(+day===+yesterday)return uiT('昨天 ')+clock;if(getLanguage()==='en')return d.toLocaleDateString('en-AU',{day:'numeric',month:'short',...(d.getFullYear()!==now.getFullYear()?{year:'numeric'}:{})})+' '+clock;return `${d.getFullYear()!==now.getFullYear()?d.getFullYear()+'年':''}${d.getMonth()+1}月${d.getDate()}日 ${clock}`;
}
export function initWechat({getToken,onBack,getConversation=()=>undefined}){
 const root=el('section','wx');root.id='wechat-view';root.hidden=true;uiAttrDyn(root,"aria-label",()=>uiT('微信'));
 root.innerHTML=`<div class="wx-shell"><header class="wx-header"><button type="button" class="wx-icon wx-back" aria-label="返回 Roche" data-i18n-aria-label="返回 Roche">${icon('back')}</button><h1>Claude</h1><button type="button" class="wx-icon wx-more" aria-label="聊天详情" data-i18n-aria-label="聊天详情">${icon('more')}</button></header><div class="wx-messages" role="log" aria-label="微信聊天记录" data-i18n-aria-label="微信聊天记录"><button class="wx-older" type="button" hidden><span data-i18n="查看更早的消息">查看更早的消息</span></button><div class="wx-rows"></div></div><div class="wx-notice" role="status" hidden></div><div class="wx-quote-draft" hidden></div><form class="wx-composer"><span class="wx-icon wx-decoration" aria-hidden="true">${icon('voice',true)}</span><div class="wx-input-wrap"><textarea rows="1" aria-label="微信消息" data-i18n-aria-label="微信消息" enterkeyhint="send" maxlength="8000"></textarea><span class="wx-microphone wx-decoration" aria-hidden="true">${icon('mic')}</span></div><button class="wx-icon wx-emote" type="button" aria-label="表情包" data-i18n-aria-label="表情包">${icon('smile',true)}</button><button class="wx-icon wx-plus" type="button" aria-label="发送文件" data-i18n-aria-label="发送文件">${icon('plus',true)}</button><button class="wx-send" type="submit" hidden><span data-i18n="发送">发送</span></button></form><div class="wx-tray" hidden></div></div>`;
 document.body.append(root);const $=s=>root.querySelector(s),scroll=$('.wx-messages'),rows=$('.wx-rows'),input=$('textarea'),tray=$('.wx-tray'),notice=$('.wx-notice');
 let data=null,messages=[],quote=null,poll=null,opened=false,sending=false,preparing=false,renderKey='',pendingSend=null,longPress=null,menu=null;
 const drafts=new Map();let conversation,epoch=0,refreshSerial=0,choices=[];
 const capture=()=>({conversation,epoch}),current=ctx=>opened&&ctx.epoch===epoch,key=c=>c===undefined?'@legacy':c;
 function saveDraft(){drafts.set(key(conversation),{text:input.value,quote,pendingSend});}
 const storyBar=el('label','wx-story'),storySelect=el('select');uiAttrDyn(storySelect,'aria-label',()=>uiT('微信所属对话'));storyBar.append(uiTextDyn(el('span'),()=>uiT('微信所属对话')),storySelect);scroll.before(storyBar);
 function storyOptions(){storySelect.replaceChildren();const prompt=uiTextDyn(el('option'),()=>uiT('请选择微信来源对话'));prompt.value='';prompt.disabled=true;storySelect.append(prompt);for(const c of choices){const o=el('option','',c.title);o.value=c.id;storySelect.append(o);}const selected=conversation??data?.binding?.id;storySelect.value=choices.some(c=>c.id===selected)?selected:'';}
 async function loadChoices(ctx){const r=await fetch('/api/conversations');if(!r.ok)throw Error('当前来源不可用，请选择对话。');const v=await r.json();if(!current(ctx))return;choices=v.conversations||[];storyOptions();}
 async function api(path,payload,ctx=capture()){const url=new URL('/api/wechat'+path,location.href);if(ctx.conversation!==undefined)url.searchParams.set('conversation',ctx.conversation);const r=await fetch(url,payload===undefined?{}:{method:'POST',headers:{'content-type':'application/json','x-csrf-token':getToken()},body:JSON.stringify({...payload,...(ctx.conversation!==undefined?{conversation:ctx.conversation}:{})})});const v=await r.json();if(!r.ok)throw Error(v.error||'暂时无法完成');return v;}
 function status(text,detail){uiTextDyn(notice,()=>detail?uiT(detail.source,detail.params):typeof text==='function'?text():uiT(text||''));notice.hidden=!text;}
 function controls(){const has=Boolean(input.value.trim());$('.wx-plus').hidden=has;$('.wx-send').hidden=!has;$('.wx-send').disabled=sending||preparing||!data?.binding?.id;$('.wx-plus').disabled=$('.wx-emote').disabled=!data?.binding?.id;input.style.height='auto';input.style.height=Math.min(112,input.scrollHeight)+'px';}
 input.oninput=()=>{pendingSend=null;saveDraft();controls();};input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send();}};
 function avatar(role){const node=el('div','wx-avatar'),url=role==='user'?data.binding.userAvatar:data.binding.companionAvatar;const fallback=role==='user'?'A':'C';if(url&&/^data:image\/(jpeg|png|webp);base64,/.test(url)){const img=el('img');img.src=url;img.alt='';node.append(img);}else node.textContent=fallback;return node;}
 function quoted(q){const box=el('button','wx-quoted');box.type='button';const name=q.role==='user'?data.binding.userName:data.binding.companionName;box.append(uiTextDyn(el('span',''),()=>`${name}：${q.text||({image:uiT('[图片]'),video:uiT('[视频]'),file:uiT('[文件]'),pdf:uiT('[文件]')}[q.kind]||uiT('[附件]'))}`));if(q.asset?.kind==='image'){const img=el('img');img.src=q.asset.url;uiAttrDyn(img,'alt',()=>uiT('引用图片'));box.append(img);}box.onclick=()=>{const target=document.getElementById('wx-'+q.id);if(target){target.scrollIntoView({block:'center'});target.animate([{opacity:.35},{opacity:1}],{duration:700});}else status('引用的是更早的消息，可向上加载查看。');};return box;}
 function paintQuote(){const host=$('.wx-quote-draft'),m=quote;host.hidden=!m;if(m)host.replaceChildren(uiTextDyn(el('span',''),()=>uiT("引用：{v0}",{v0:m.text||uiT('[附件]')})),button('×',()=>{quote=null;saveDraft();host.hidden=true;}));}
 function chooseQuote(m){quote=m;pendingSend=null;saveDraft();paintQuote();closeMenu();input.focus();}
 function closeMenu(){menu?.remove();menu=null;}
 function actions(m){closeMenu();menu=el('div','wx-actions');menu.setAttribute('role','dialog');uiAttrDyn(menu,"aria-label",()=>uiT('消息操作'));menu.append(button('引用',()=>chooseQuote(m)),button('复制',async()=>{try{await navigator.clipboard.writeText(m.text);closeMenu();}catch{status('复制未完成。');}}),button('取消',closeMenu));root.append(menu);}
 function media(m,body){const a=m.asset;if(!a)return;if(a.kind==='image'){const img=el('img',m.kind==='sticker'?'wx-sticker':'wx-photo');img.src=a.url;img.alt=m.kind==='sticker'?m.text:a.name;img.loading='lazy';img.onload=()=>{if(scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<320)scroll.scrollTop=scroll.scrollHeight;};img.onclick=()=>preview(a.url);body.append(img);}
  else if(a.kind==='video'){const v=el('video','wx-video');v.src=a.url;v.controls=true;v.playsInline=true;v.preload='metadata';body.append(v);}
  else{const link=el('a','wx-file');link.href=a.url;link.download=a.name;const mark=el('span');mark.innerHTML=icon('file');link.append(el('span','',a.name),mark,el('small','',`${(a.size/1024/1024).toFixed(1)} MB`));body.append(link);}}
 function preview(url){const cover=el('div','wx-preview');cover.setAttribute('role','dialog');uiAttrDyn(cover,"aria-label",()=>uiT('查看图片'));const img=el('img');img.src=url;uiAttrDyn(img,'alt',()=>uiT('聊天图片'));cover.append(img,button('关闭',()=>cover.remove()));cover.onclick=e=>{if(e.target===cover)cover.remove();};root.append(cover);}
 function render(force=false){if(!data)return;const key=JSON.stringify([messages.map(m=>[m.id,m.status,m.text]),data.busy,data.error,data.binding]);if(key===renderKey&&!force)return;renderKey=key;const bottom=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<120,oldHeight=scroll.scrollHeight;rows.replaceChildren();let previous=0;
  for(const m of messages){const at=Date.parse(m.created_at);if(!previous||at-previous>300000)rows.append(uiTextDyn(el('div','wx-time'),()=>timeLabel(m.created_at)));previous=at;
   const row=el('div','wx-row '+(m.role==='user'?'wx-me':'wx-them'));row.id='wx-'+m.id;const body=el('div','wx-message-body');if(m.text&&m.kind!=='sticker')body.append(el('div','wx-bubble',m.text));media(m,body);if(m.quote)body.append(quoted(m.quote));if(m.status==='unanswered')body.append(button('重试回复',retry,'wx-retry'));row.append(avatar(m.role),body);rows.append(row);
   body.oncontextmenu=e=>{e.preventDefault();actions(m);};body.onpointerdown=e=>{if(e.target.closest('video,a,button'))return;longPress=setTimeout(()=>actions(m),550);};body.onpointerup=body.onpointercancel=body.onpointerleave=()=>clearTimeout(longPress);
  }
  const heading=data;uiTextDyn($('.wx-header h1'),()=>heading.busy?uiT('对方正在输入…'):heading.binding.companionName||'Claude');if(data.binding.error)status(data.binding.error);else if(data.error){notice.replaceChildren(uiText(el('span',''),data.error),button('重试',retry));notice.hidden=false;}else if(!preparing)status('');
  if(bottom)scroll.scrollTop=scroll.scrollHeight;else if(force)scroll.scrollTop+=scroll.scrollHeight-oldHeight;
 }
 async function refresh(ctx=capture()){const serial=++refreshSerial,v=await api('',undefined,ctx);if(!current(ctx)||serial!==refreshSerial)return false;data=v;if(conversation===undefined&&v.binding?.id){const draft=drafts.get('@legacy');if(draft&&!drafts.has(v.binding.id))drafts.set(v.binding.id,draft);conversation=v.binding.id;}const newer=new Map(v.messages.map(m=>[m.id,m]));messages=[...messages.filter(m=>!newer.has(m.id)),...v.messages].sort((a,b)=>a.seq-b.seq);if(messages.length<=80)$('.wx-older').hidden=!v.hasMore;storyOptions();render();controls();return true;}
 async function retry(){const ctx=capture();try{await api('/retry',{},ctx);if(current(ctx))await refresh(ctx);}catch(e){if(current(ctx))status(e.message);}}
 async function send(extra={},ctx=capture()){
  if(!current(ctx)||sending||preparing||!data?.binding?.id)return;const text=input.value.trim(),raw=input.value;if(!text&&!extra.asset&&!extra.sticker)return;sending=true;
  try{controls();pendingSend ||= {id:uuid(),text,...extra,quote:quote?.id};const payload=pendingSend;saveDraft();await api('',payload,ctx);
   const old=drafts.get(key(ctx.conversation));if(old?.pendingSend?.id===payload.id)drafts.set(key(ctx.conversation),{text:'',quote:null,pendingSend:null});
   if(!current(ctx))return;if(input.value===raw){input.value='';quote=null;paintQuote();}pendingSend=null;saveDraft();tray.hidden=true;await refresh(ctx);if(current(ctx))scroll.scrollTop=scroll.scrollHeight;
  }catch(e){if(current(ctx))status(e.message);}finally{if(current(ctx)){sending=false;controls();}}
 }
 $('.wx-composer').onsubmit=e=>{e.preventDefault();send();};
 async function fileData(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('文件读取失败'));reader.readAsDataURL(file);});}
 async function upload(file,ctx){if(file.size>40*1024*1024)throw Error('单个文件最多 40 MB。');let raw,video;
  if(/\.(mp4|m4v|mov|webm)$/i.test(file.name)){video=await prepareVideo(file,{transcribe:false,onProgress:(...args)=>{if(current(ctx))status(...args);}});raw=video.data;delete video.data;}
  else if(['image/jpeg','image/png','image/webp'].includes(file.type)&&file.size>2500000)raw=(await prepareImage(file)).split(',')[1];else raw=await fileData(file);
  if(!current(ctx))return null;return api('/upload',{name:file.name,data:raw,...(video?{video}:{})},ctx);
 }
 const picker=el('input');picker.type='file';picker.multiple=true;picker.hidden=true;root.append(picker);let addingSticker=false,pickerContext;
 picker.onchange=async()=>{
  const ctx=pickerContext,list=[...picker.files],sticker=addingSticker;picker.value='';if(!ctx||!current(ctx)||!list.length)return;preparing=true;controls();
  try{for(const file of list){if(!current(ctx))return;status(()=>uiT('正在准备 {name}…',{name:file.name}));const a=await upload(file,ctx);if(!a||!current(ctx))return;
   if(sticker){const label=await ask('这张表情表达什么？','例如：嘴硬地说想你');if(!current(ctx))return;if(label)await api('/stickers',{asset:a.id,label},ctx);}
   else{preparing=false;await send({asset:a.id},ctx);if(!current(ctx))return;preparing=true;}}
   if(!current(ctx))return;await refresh(ctx);if(!current(ctx))return;if(sticker)showStickers();status('');
  }catch(e){if(current(ctx))status(e.message);}finally{if(current(ctx)){preparing=false;controls();}}
 };
 function pick(accept='',sticker=false){if(preparing||sending||!data?.binding?.id)return;addingSticker=sticker;pickerContext=capture();picker.accept=accept;picker.multiple=!sticker;picker.click();}
 $('.wx-plus').onclick=()=>{const was=!tray.hidden&&tray.dataset.kind==='files';tray.replaceChildren();tray.dataset.kind='files';for(const [label,name,accept]of [['照片 / 视频','photo','image/*,video/*'],['文件','file','']]){const b=button('',()=>pick(accept),'wx-tile');const mark=el('span');mark.innerHTML=icon(name);b.append(mark,uiText(el('small',''),label));tray.append(b);}tray.hidden=was;};
 function showStickers(){tray.replaceChildren();tray.dataset.kind='stickers';for(const s of data?.stickers||[]){const b=button('',()=>send({sticker:s.id}),'wx-sticker-choice');b.setAttribute('aria-label',s.label);const img=el('img');img.src=s.asset.url;img.alt=s.label;b.append(img);tray.append(b);}tray.append(button('＋ 添加',()=>pick('image/png,image/jpeg,image/webp,image/gif',true),'wx-sticker-add'));tray.hidden=false;}
 $('.wx-emote').onclick=()=>{if(!tray.hidden&&tray.dataset.kind==='stickers')tray.hidden=true;else showStickers();};
 function sheet(title){const panel=el('div','wx-sheet'),head=el('header');head.append(button('‹ 返回',()=>panel.remove()),uiText(el('h2',''),title));panel.append(head);root.append(panel);return panel;}
 function ask(title,placeholder,value=''){return new Promise(resolve=>{const panel=sheet(title),t=el('textarea');uiAttr(t,'placeholder',placeholder);t.value=value;t.maxLength=800;panel.append(t,button('保存',()=>{const text=t.value.trim();panel.remove();resolve(text);},'wx-confirm'));panel.cancel=()=>{panel.remove();resolve(null);};panel.querySelector('header button').onclick=panel.cancel;t.focus();});}
 async function memories(){
  const ctx=capture();try{const panel=sheet('聊天记忆');panel.append(uiTextDyn(el('p','wx-help'),()=>uiT('只用于当前微信，不写入来源故事记忆。')));const {memories}=await api('/memories',undefined,ctx);if(!current(ctx)||!panel.isConnected)return;
   if(!memories.length)panel.append(uiTextDyn(el('p','wx-help'),()=>uiT('还没有微信记忆。')));
   for(const m of memories){const card=el('article','wx-memory');card.append(el('p','',m.text),el('blockquote','',m.evidence),button('修改',async()=>{const text=await ask('修改微信记忆','',m.text);if(text&&current(ctx)){try{await api('/memories',{action:'edit',id:m.id,text},ctx);if(current(ctx)&&card.isConnected)card.querySelector('p').textContent=text;}catch(e){if(current(ctx))status(e.message);}}}),button('删除',async()=>{if(!current(ctx))return;try{await api('/memories',{action:'delete',id:m.id},ctx);if(current(ctx))card.remove();}catch(e){if(current(ctx))status(e.message);}}));panel.append(card);}
  }catch(e){if(current(ctx))status(e.message);}
 }
 $('.wx-more').onclick=()=>{const panel=sheet('聊天详情'),binding=data?.binding;panel.append(uiTextDyn(el('p','wx-help'),()=>uiT("来自 {v0} · {v1}",{v0:binding?.title||uiT('未选择来源对话'),v1:binding?.persona||uiT('默认身份')})),uiTextDyn(el('p','wx-help'),()=>uiT('独立使用 Claude 订阅 · 沿用当前 A/B 选择')),button('聊天记忆',memories,'wx-detail-row'),button('添加表情包',()=>pick('image/png,image/jpeg,image/webp,image/gif',true),'wx-detail-row'));};
 $('.wx-older').onclick=async()=>{const ctx=capture();if(!messages.length)return;try{const page=await api('?before='+messages[0].seq,undefined,ctx);if(!current(ctx))return;const seen=new Set(messages.map(m=>m.id));messages=[...page.messages.filter(m=>!seen.has(m.id)),...messages];$('.wx-older').hidden=!page.hasMore;render(true);}catch(e){if(current(ctx))status(e.message);}};
 $('.wx-back').onclick=()=>{close();onBack();};
 root.addEventListener('roche-back',event=>{
  event.preventDefault();
  const layer=[...root.querySelectorAll('.wx-sheet,.wx-preview')].at(-1);
  if(layer){layer.querySelector('.wx-sheet>header button,.wx-preview>button')?.click();return;}
  close();onBack();
 });
 let viewportWidth=innerWidth,viewportBaseline=innerHeight;
 const restoreViewport=()=>{root.style.height='';root.style.top='';};
 function viewport(){
  if(!opened)return;
  if(viewportWidth!==innerWidth){viewportWidth=innerWidth;viewportBaseline=innerHeight;}
  const active=document.activeElement,focused=root.contains(active)&&active.matches('textarea,input:not([type=file])')&&!active.closest('[hidden]');
  if(!focused){viewportBaseline=Math.max(viewportBaseline,innerHeight);restoreViewport();return;}
  const v=window.visualViewport,height=v?.height??innerHeight,top=v?.offsetTop??0;
  if(v&&Math.abs(v.scale-1)>.05)return;
  // Match the layout viewport, not the already keyboard-reduced innerHeight.
  const layoutHeight=Math.max(document.documentElement.clientHeight,viewportBaseline,innerHeight);
  if(!Number.isFinite(height)||height<=0||!Number.isFinite(top)||layoutHeight-height<=120){restoreViewport();return;}
  root.style.height=height+'px';root.style.top=Math.max(0,Math.min(top,Math.max(0,layoutHeight-height)))+'px';
 }
 window.visualViewport?.addEventListener('resize',viewport);window.visualViewport?.addEventListener('scroll',viewport);
 window.addEventListener('resize',viewport);window.addEventListener('scroll',viewport,{passive:true});window.addEventListener('pageshow',viewport);document.addEventListener('visibilitychange',viewport);
 root.addEventListener('focusin',viewport);root.addEventListener('focusout',()=>queueMicrotask(viewport));
 function dismissLayers(){closeMenu();clearTimeout(longPress);root.querySelectorAll('.wx-sheet,.wx-preview').forEach(n=>{if(n.cancel)n.cancel();else n.remove();});}
 async function selectStory(next){
  saveDraft();conversation=next;epoch++;refreshSerial++;data=null;messages=[];renderKey='';sending=false;preparing=false;dismissLayers();tray.hidden=true;rows.replaceChildren();$('.wx-older').hidden=true;
  const draft=drafts.get(key(conversation));input.value=draft?.text||'';quote=draft?.quote||null;pendingSend=draft?.pendingSend||null;paintQuote();status('');$('.wx-header h1').textContent='Claude';storyOptions();controls();const ctx=capture();
  try{await refresh(ctx);if(current(ctx))scroll.scrollTop=scroll.scrollHeight;}catch(e){if(current(ctx))status(e.message);}
 }
 storySelect.onchange=()=>selectStory(storySelect.value);
 async function open(requested){
  const next=requested===undefined?getConversation():requested;opened=true;root.hidden=false;document.body.classList.add('wx-open');viewport();clearInterval(poll);
  const selected=selectStory(next);const ctx=capture();await Promise.all([selected,loadChoices(ctx).catch(e=>{if(current(ctx))status(e.message);})]);
  if(!current(ctx))return;poll=setInterval(()=>{if(opened&&!document.hidden){const ctx=capture();refresh(ctx).catch(()=>{if(current(ctx))status('连接中断，正在等待恢复。');});}},1500);
 }
 function close(){saveDraft();opened=false;epoch++;refreshSerial++;if(root.contains(document.activeElement))document.activeElement.blur();restoreViewport();root.hidden=true;clearInterval(poll);dismissLayers();document.body.classList.remove('wx-open');}
 return {open,close};
}
