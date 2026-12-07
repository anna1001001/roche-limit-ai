import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange} from './i18n.js';
import './i18n-chat.js';
import {uploadLimits} from './upload-limits.js';
import {createMemoryCapture} from './memory-capture.js?v=dismiss-20261031';
import {attachSpeech,openSpeech} from './speech.js';
import {splitReply,plainReply} from './burst.js';
import {readChatFile,attachmentCard,openPhoto} from './chat-extras.js';
import {prepareImage} from './images.js';
import {VIDEO_ACCEPT} from './videos.js';
let options, selected, selectionState, selectionTimer, capture;
export function registerMemorySource(bubble,turn,role,conversation){bubbles.set(bubble,{turn,role,conversation});}
const bubbles=new WeakMap(),$=s=>document.querySelector(s);
const messageText=(turn,role,segment)=>role==='user'?turn.user_text:(segment===undefined?plainReply(turn.assistant_text):splitReply(turn.assistant_text)[segment]);

async function copyText(text){
  if(navigator.clipboard?.writeText)return navigator.clipboard.writeText(text);
  const area=document.createElement('textarea');area.value=text;area.style.position='fixed';area.style.opacity='0';document.body.append(area);area.select();area.setSelectionRange(0,text.length);const copied=document.execCommand('copy');area.remove();if(!copied)throw Error('copy failed');
}
function selectionElement(node){return node?.nodeType===Node.ELEMENT_NODE?node:node?.parentElement;}
function hideSelectionAction(){clearTimeout(selectionTimer);const action=$('#selection-memory-action');if(action){if(action.matches(':popover-open'))action.hidePopover();action.hidden=true;}selectionState=null;}
function inspectSelection(){
  clearTimeout(selectionTimer);
  if(document.activeElement?.matches('textarea,input,[contenteditable="true"]'))return hideSelectionAction();
  selectionTimer=setTimeout(()=>{
    const rangeSelection=getSelection();if(!rangeSelection||rangeSelection.isCollapsed||!rangeSelection.rangeCount)return hideSelectionAction();
    const start=selectionElement(rangeSelection.anchorNode),end=selectionElement(rangeSelection.focusNode),bubble=start?.closest('.bubble');
    if(!bubble||!bubbles.has(bubble)||!bubbles.has(end?.closest('.bubble')))return hideSelectionAction();
    const range=rangeSelection.getRangeAt(0),host=bubble.closest('dialog')||document.body,fragments=[];
    const viewport=window.visualViewport,left=viewport?.offsetLeft||0,top=viewport?.offsetTop||0,width=viewport?.width||innerWidth,height=viewport?.height||innerHeight;
    const visibleRects=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0&&r.right>left&&r.left<left+width&&r.bottom>top&&r.top<top+height);
    if(!bubble.getClientRects().length||!visibleRects.length)return hideSelectionAction();
    for(const n of host.querySelectorAll('.bubble')){if(!bubbles.has(n)||!range.intersectsNode(n))continue;const bounds=document.createRange();bounds.selectNodeContents(n);const part=range.cloneRange();if(part.compareBoundaryPoints(Range.START_TO_START,bounds)<0)part.setStart(bounds.startContainer,bounds.startOffset);if(part.compareBoundaryPoints(Range.END_TO_END,bounds)>0)part.setEnd(bounds.endContainer,bounds.endOffset);const text=part.toString().trim();if(text)fragments.push({...bubbles.get(n),text});}
    if(!fragments.length)return hideSelectionAction();
    selectionState={fragments};
    const action=$('#selection-memory-action'),button=action.querySelector('button'),rect=visibleRects[0];
    if(action.parentElement!==host){if(action.matches(':popover-open'))action.hidePopover();host.append(action);if(host!==document.body)host.addEventListener('close',()=>{if(action.parentElement===host){hideSelectionAction();document.body.append(action);}},{once:true});}
    action.querySelector('span').textContent='';
    const tooLong=fragments.some(s=>s.text.length>1800)||fragments.reduce((n,s)=>n+s.text.length,0)>10000;button.disabled=tooLong||fragments.length>8;uiTextDyn(button,()=>tooLong?uiT('每段最多 1800 字'):fragments.length>8?uiT('最多合并 8 段'):fragments.length>1?uiT("合并 {v0} 段存为记忆",{v0:fragments.length}):capture.hasDraft()?uiT('加入本次记忆'):uiT('存为记忆'));uiTextDyn(action.querySelector('span'),()=>button.disabled?'': uiT('可跨消息 · 显示整理进度'));
    const speech=action.querySelector('#selection-speech-action'),single=fragments.length===1?fragments[0]:null;
    speech.disabled=!single||Array.from(single.text).length>10000||(single.role==='assistant'&&single.turn.status!=='complete');
    if(!speech.disabled)uiTextDyn(action.querySelector('span'),()=>uiT('语音自动收入留声机 · 记忆可跨消息'));
    uiTextDyn(speech,()=>uiT('生成语音'));uiAttrDyn(speech,'title',()=>!single?uiT('请在一条消息中选择要朗读的文字'):speech.disabled?uiT('请选择已完成消息中的 10,000 字以内文字'):uiT('只朗读选中文字，自动收入留声机'));
    action.hidden=false;if(action.showPopover&&!action.matches(':popover-open'))action.showPopover();action.style.left=Math.max(left+12,Math.min(left+width-action.offsetWidth-12,rect.left+rect.width/2-action.offsetWidth/2))+'px';action.style.top=Math.max(top+10,Math.min(top+height-action.offsetHeight-10,rect.top-action.offsetHeight-8))+'px';
  },40);
}

export function configureMessageActions(config){
  options=config;capture=createMemoryCapture(options);setTimeout(()=>capture.resume().catch(()=>{}),1200);
  const dialog=document.createElement('dialog');dialog.id='message-actions';dialog.setAttribute('aria-labelledby','message-action-title');
  dialog.innerHTML=`<div class="dialog-heading"><h2 id="message-action-title"><span data-i18n="修改消息">修改消息</span></h2><button id="close-message-actions" type="button" class="icon-button" aria-label="关闭" data-i18n-aria-label="关闭">×</button></div><form id="message-edit-form" novalidate hidden><label class="name-field"><span data-i18n="修改内容">修改内容</span><textarea id="edited-message" rows="8"></textarea></label><section class="message-edit-attachments" aria-labelledby="message-edit-attachments-title"><div class="message-edit-attachment-heading"><h3 id="message-edit-attachments-title"><span data-i18n="图片与文件">图片与文件</span></h3><span id="message-edit-attachment-count"></span></div><div class="message-edit-attachment-actions"><button type="button" class="text-button" data-edit-upload="photo"><span data-i18n="照片">照片</span></button><button type="button" class="text-button" data-edit-upload="video"><span data-i18n="视频">视频</span></button><button type="button" class="text-button" data-edit-upload="camera"><span data-i18n="拍照">拍照</span></button><button type="button" class="text-button" data-edit-upload="file"><span data-i18n="文件">文件</span></button></div><p class="message-edit-attachment-help"><span data-i18n="可多选，也可粘贴图片或拖入文件。未移除的原附件会保留。">可多选，也可粘贴图片或拖入文件。未移除的原附件会保留。</span></p><div id="message-edit-attachment-list"></div><p id="message-edit-upload-status" role="status" aria-live="polite"></p><input type="file" id="message-edit-photo" accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="选择消息照片" data-i18n-aria-label="选择消息照片"><input type="file" id="message-edit-camera" accept="image/jpeg,image/png,image/webp" capture="environment" hidden aria-label="拍摄消息照片" data-i18n-aria-label="拍摄消息照片"><input type="file" id="message-edit-video" accept="${VIDEO_ACCEPT}" multiple hidden aria-label="选择消息视频" data-i18n-aria-label="选择消息视频"><input type="file" id="message-edit-file" accept=".pdf,.docx,.xlsx,.txt,.md,.csv,.json,.log,${VIDEO_ACCEPT}" multiple hidden aria-label="选择消息文件" data-i18n-aria-label="选择消息文件"></section><details class="edit-original"><summary><span data-i18n="展开原消息">展开原消息</span></summary><p class="preserve"></p></details><p id="message-edit-help" class="settings-help"></p><div class="message-edit-footer"><button id="message-edit-save" type="submit" class="primary-button"><span data-i18n="保存修改">保存修改</span></button><button id="message-edit-cancel" type="button" class="text-button"><span data-i18n="取消">取消</span></button></div></form><div id="delete-message-confirmation" hidden><p><span data-i18n="只删除选中的这条消息，后续消息保留。删除后不会再传给当前模型。">只删除选中的这条消息，后续消息保留。删除后不会再传给当前模型。</span></p><button id="confirm-delete-message" class="primary-button"><span data-i18n="确认删除这条消息">确认删除这条消息</span></button></div><p id="message-action-error" role="status"></p>`;
  document.body.append(dialog);
  const selectionAction=document.createElement('div');selectionAction.id='selection-memory-action';selectionAction.hidden=true;selectionAction.setAttribute('popover','manual');selectionAction.setAttribute('role','group');uiAttrDyn(selectionAction,"aria-label",()=>uiT('选中文字操作'));selectionAction.innerHTML="<button type=\"button\" id=\"selection-save-memory\"><span data-i18n=\"存为记忆\">存为记忆</span></button><button type=\"button\" id=\"selection-speech-action\"><span data-i18n=\"生成语音\">生成语音</span></button><span role=\"status\"></span>";document.body.append(selectionAction);
  $('#close-message-actions').onclick=()=>{if(!selected?.saving)dialog.close();};
  $('#message-edit-cancel').onclick=()=>{if(!selected?.saving)dialog.close();};
  dialog.addEventListener('cancel',event=>{if(selected?.saving)event.preventDefault();});
  dialog.addEventListener('close',()=>{selected?.controller?.abort();selected=null;$('#message-edit-attachment-list').replaceChildren();$('#message-edit-upload-status').textContent='';});
  for(const [name,id] of [['photo','message-edit-photo'],['camera','message-edit-camera'],['video','message-edit-video'],['file','message-edit-file']]){
   const field=$('#'+id);$('[data-edit-upload="'+name+'"]').onclick=()=>field.click();
   field.onchange=()=>readEditorAttachments([...field.files],!['file','video'].includes(name));
  }
  const form=$('#message-edit-form');
  form.addEventListener('paste',event=>{
   if(selected?.saving){event.preventDefault();return;}
   const images=[...event.clipboardData.items].filter(item=>item.kind==='file'&&item.type.startsWith('image/')).map(item=>item.getAsFile()).filter(Boolean);
   if(images.length){event.preventDefault();readEditorAttachments(images,true);}
  });
  form.addEventListener('dragover',event=>{if(event.dataTransfer.types.includes('Files')){event.preventDefault();if(!selected?.saving)form.classList.add('is-file-drag');}});
  form.addEventListener('dragleave',event=>{if(!form.contains(event.relatedTarget))form.classList.remove('is-file-drag');});
  form.addEventListener('drop',event=>{form.classList.remove('is-file-drag');if(event.dataTransfer.files.length){event.preventDefault();readEditorAttachments([...event.dataTransfer.files]);}});
  $('#confirm-delete-message').onclick=()=>mutate('delete');
  $('#message-edit-form').onsubmit=e=>{e.preventDefault();mutate('edit');};
  selectionAction.onpointerdown=e=>e.preventDefault();
  selectionAction.querySelector('button').onclick=()=>{if(selectionState&&!selectionAction.querySelector('button').disabled){capture.addMany(selectionState.fragments);hideSelectionAction();}};
  $('#selection-speech-action').onclick=()=>{if(!selectionState||$('#selection-speech-action').disabled)return;const {turn,role,text}=selectionState.fragments[0];hideSelectionAction();getSelection()?.removeAllRanges();openSpeech(turn,text,role,{selection:true});};
  document.addEventListener('selectionchange',inspectSelection);
  // Selection handles can scroll or resize the viewport after selectionchange.
  // Reinspect instead of cancelling the pending inspection and losing the actions.
  addEventListener('resize',inspectSelection);addEventListener('scroll',inspectSelection,true);
  window.visualViewport?.addEventListener('resize',inspectSelection);window.visualViewport?.addEventListener('scroll',inspectSelection);
  document.addEventListener('pointerup',inspectSelection);document.addEventListener('touchend',inspectSelection,{passive:true});
}

function openEditor(turn,role,segment){
  if(options.isBusy()||selected?.saving)return;
  selected?.controller?.abort();const attachments=editorAttachments(turn,role,segment),keys=new Set(attachments.map(item=>item.key));selected={turn,role,segment,conversation:options.getConversation(),attachments,otherAttachments:segment===undefined?[]:editorAttachments(turn,role).filter(item=>!keys.has(item.key)),controller:new AbortController(),reading:false,saving:false};const original=messageText(turn,role,segment)||'',assistant=role==='assistant';
  uiTextDyn($('#message-action-title'),()=>assistant?uiT('修改 Claude 的回复'):uiT('修改我的消息'));
  const editor=$('#edited-message');if(assistant)editor.removeAttribute('maxlength');else editor.maxLength=8000;editor.value=original;
  $('#message-edit-form .edit-original p').textContent=original;
  uiTextDyn($('#message-edit-help'),()=>assistant?uiT('保存后将移除这条之后的全部旧消息。修改后的回复会直接成为后续上下文，不会重新调用模型。'):uiT('保存后将移除这条之后的全部旧消息，并让当前模型从修改后的内容重新回复。不会保留旧分支。'));
  $('#message-edit-upload-status').textContent='';$('#message-edit-form').classList.remove('is-file-drag');
  uiTextDyn($('.message-edit-attachment-help'),()=>segment===undefined?uiT('可多选，也可粘贴图片或拖入文件。未移除的原附件会保留。'):uiT('只修改这一分条的附件，其他分条会保留。图片、文件与传输体积按整轮计数。'));
  for(const id of ['message-edit-photo','message-edit-camera','message-edit-video','message-edit-file'])$('#'+id).value='';
  paintEditorAttachments();editorControls();
  $('#message-action-error').textContent='';$('#delete-message-confirmation').hidden=true;$('#message-edit-form').hidden=false;$('#message-actions').showModal();$('#edited-message').focus();
}
function openDelete(turn,role,segment){
  if(options.isBusy()||selected?.saving)return;selected?.controller?.abort();selected={turn,role,segment,conversation:options.getConversation(),saving:false};uiTextDyn($('#message-action-title'),()=>uiT('删除这条消息'));$('#message-action-error').textContent='';$('#message-edit-form').hidden=true;$('#delete-message-confirmation').hidden=false;$('#message-actions').showModal();
}
function editorAttachments(turn,role,segment){
 let raw;try{raw=JSON.parse((role==='user'?turn.attachment_json:turn.assistant_attachment_json)||'null');}catch{raw=null;}
 const items=raw?(raw.kind==='bundle'?raw.items:[raw]):[],list=[];
 if(role==='user'&&turn.attached_image)list.push({kind:'image',image:turn.attached_image,url:turn.attached_image,key:'legacy',existing:true});
 for(const [index,item] of (Array.isArray(items)?items:[]).entries()){
  if(segment!==undefined&&(item.segment??0)!==segment)continue;
  list.push({...item,key:item.key??String(index),existing:true});
 }
 return list;
}
function editorControls(){
 const session=selected,busy=Boolean(session?.reading||session?.saving),saving=Boolean(session?.saving);
 $('#message-edit-save').disabled=busy;uiTextDyn($('#message-edit-save'),()=>saving?uiT('正在保存…'):session?.reading?uiT('正在读取附件…'):uiT('保存修改'));
 $('#edited-message').readOnly=saving;$('#edited-message').disabled=saving;$('#message-edit-cancel').disabled=saving;$('#close-message-actions').disabled=saving;
 for(const id of ['message-edit-photo','message-edit-camera','message-edit-video','message-edit-file'])$('#'+id).disabled=busy;
 document.querySelectorAll('[data-edit-upload],.message-edit-remove').forEach(button=>button.disabled=busy);
 $('#message-edit-form').setAttribute('aria-busy',String(busy));
}
function paintEditorAttachments(){
 const session=selected,list=$('#message-edit-attachment-list');list.replaceChildren();if(!session?.attachments)return;
 const all=[...session.otherAttachments,...session.attachments],images=all.filter(item=>item.kind==='image').length;uiTextDyn($('#message-edit-attachment-count'),()=>(session.segment===undefined?'':uiT('本轮 '))+images+uiT('/10 张 · ')+(all.length-images)+uiT('/10 个文件'));
 for(const [index,item] of session.attachments.entries()){
  const tile=document.createElement('div');tile.className='message-edit-attachment'+(item.kind==='video'?' message-edit-video':'');
  if(item.kind==='image'){
   const preview=document.createElement('button');preview.type='button';preview.className='message-edit-photo-preview';uiAttrDyn(preview,"aria-label",()=>uiT('查看图片 ')+(index+1));
   const image=document.createElement('img');image.src=item.image||item.url;uiAttrDyn(image,'alt',()=>item.name||uiT('图片 ')+(index+1));image.decoding='async';preview.append(image);preview.onclick=()=>openPhoto(item.image||item.url);tile.append(preview);
  }else tile.append(attachmentCard(item,{signal:session.controller.signal,onReading:busy=>{session.reading=busy;if(selected===session)editorControls();}}));
  const caption=document.createElement('span');caption.className='message-edit-attachment-origin';uiTextDyn(caption,()=>item.existing?uiT('原附件'):uiT('新添加'));tile.append(caption);
  const remove=document.createElement('button');remove.type='button';remove.className='message-edit-remove';remove.textContent='×';uiAttrDyn(remove,"aria-label",()=>uiT('移除')+(item.kind==='image'?uiT('图片 ')+(index+1):uiT('文件：')+item.name));
  remove.onclick=()=>{if(selected!==session||session.reading||session.saving)return;session.attachments.splice(index,1);paintEditorAttachments();editorControls();};tile.append(remove);list.append(tile);
 }
}
function editorPayloadBytes(items){
 let bytes=2;const encoder=new TextEncoder();
 for(const item of items){
  if(item.existing&&item.kind==='video'){bytes+=(Number(item.payloadBytes)||Math.ceil((Number(item.bytes)||0)*4/3)+650000)+150;}
  else if(item.existing){const stored=Math.max(0,Number(item.bytes)||0);bytes+=item.kind==='image'||item.kind==='pdf'?Math.ceil(stored*4/3)+150:stored+250;}
  else bytes+=encoder.encode(JSON.stringify(item)).length+1;
 }
 return bytes;
}
async function readEditorAttachments(files,imageKind){
 const session=selected;if(!session?.attachments||session.reading||session.saving||!files.length)return;
 const active=()=>selected===session&&!session.controller.signal.aborted&&$('#message-actions').open;
 const jobs=files.map(file=>({file,image:imageKind??file.type.startsWith('image/')}));
 const all=[...session.otherAttachments,...session.attachments],pics=all.filter(item=>item.kind==='image').length,docs=all.length-pics;
 if(pics+jobs.filter(job=>job.image).length>10||docs+jobs.filter(job=>!job.image).length>10){uiTextDyn($('#message-edit-upload-status'),()=>uiT('每条消息最多 10 张图片和 10 个文件。请减少选择；原有附件保持不变。'));for(const id of ['message-edit-photo','message-edit-camera','message-edit-video','message-edit-file'])$('#'+id).value='';return;}
 session.reading=true;editorControls();const errors=[];let added=0;
 try{for(const [index,job] of jobs.entries()){
  if(!active())return;uiTextDyn($('#message-edit-upload-status'),()=>uiT('正在读取 ')+(index+1)+'/'+jobs.length+'…');
  try{
   const item=job.image?{kind:'image',name:job.file.name,image:await prepareImage(job.file)}:await readChatFile(job.file,{getToken:()=>options.getToken(),signal:session.controller.signal,onProgress:(message,detail)=>{if(active())uiTextDyn($('#message-edit-upload-status'),()=>detail?uiT(detail.source,detail.params):uiT(message));}});
   if(!active())return;
   if(editorPayloadBytes([...session.otherAttachments,...session.attachments,item])>uploadLimits.draftBundleBytes)throw Error('总传输体积超过 60 MB，请减少附件。');
   session.attachments.push(item);added++;paintEditorAttachments();if(item.kind==='video'&&['failed','unavailable'].includes(item.transcript?.status))errors.push(job.file.name+uiT('：画面已添加，音轨未转写，可在附件上重试。'));
  }catch(error){if(error.name==='AbortError'||!active())return;errors.push(job.file.name+'：'+(/encoded data/i.test(error.message)?uiT('请保存为 UTF-8 编码。'):uiT(error.message)));}
 }}finally{
  session.reading=false;if(active()){
   for(const id of ['message-edit-photo','message-edit-camera','message-edit-video','message-edit-file'])$('#'+id).value='';
   uiTextDyn($('#message-edit-upload-status'),()=>errors.length?uiT('已添加 ')+added+uiT(' 个。')+errors.join('；'):uiT('已添加 ')+added+uiT(' 个附件。'));editorControls();
  }
 }
}
async function mutate(action){
  const current=selected;if(!current||current.saving||current.reading)return;const editor=$('#edited-message'),text=editor.value;
  if(action==='edit'&&current.segment!==undefined&&!text.trim()){ uiTextDyn($('#message-action-error'),()=>uiT('分条回复请保留文字，再添加附件。'));return; }
  if(action==='edit'&&!text.trim()&&!current.attachments.length){ uiTextDyn($('#message-action-error'),()=>current.role==='assistant'?uiT('Claude 的回复需要文字或附件。'):uiT('消息需要文字或附件。'));return; }
  if(action==='edit'&&current.role==='user'&&text.length>8000){ uiTextDyn($('#message-action-error'),()=>uiT('我的消息最多 8,000 个字符。'));return; }
  if(action==='edit'&&editorPayloadBytes([...current.otherAttachments,...current.attachments])>uploadLimits.draftBundleBytes){uiTextDyn($('#message-action-error'),()=>uiT('总传输体积超过 60 MB，请减少附件。'));return;}
  current.saving=true;const buttons=[...$('#message-actions').querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);editorControls();$('#message-action-error').textContent='';
  try{const result=await options.mutate({id:current.turn.id,revision:current.turn.revision,role:current.role,action,conversation:current.conversation,...(current.segment===undefined?{}:{segment:current.segment}),...(action==='edit'?{text,attachments:current.attachments.map(item=>item.existing?{kind:'existing',key:item.key}:item)}:{})});if(selected===current)$('#message-actions').close();if(action==='edit'&&current.role==='user')options.regenerate(result.turn);}
  catch(error){if(selected===current)uiTextDyn($('#message-action-error'),()=>uiT(error.message));}
  finally{current.saving=false;buttons.forEach(b=>b.disabled=false);if(selected===current)editorControls();}
}

export function attachMessageActions(message,bubble,turn,role,segment){
  bubbles.set(bubble,{turn,role,segment});
  const bar=document.createElement('div');bar.className='message-quick-actions';bar.setAttribute('role','group');uiAttrDyn(bar,"aria-label",()=>role==='user'?uiT('我的消息操作'):uiT('回复操作'));
  const paths={copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',edit:'<path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14Z"/>',retry:'<path d="M20 4v6h-6M20 10a8 8 0 1 0 0 5"/>',delete:'<path d="M4 7h16M9 7V4h6v3m3 0-1 14H7L6 7m4 4v6m4-6v6"/>',forgot:'<circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.6M12 16.8h.01"/>'};
  const button=(icon,label,action)=>{const b=document.createElement('button');b.type='button';b.className='message-quick-action';uiAttr(b,'title',label);uiAttr(b,'aria-label',label);b.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+paths[icon]+'</svg>';b.onclick=()=>{if(!options.isBusy())action(b);};bar.append(b);return b;};
  button('edit',role==='assistant'?'修改 Claude 的回复':'编辑消息',()=>openEditor(turn,role,segment));
  button('retry',role==='user'?'重新生成这条消息的回复':segment===undefined?'重新生成回复':'重新生成这一轮回复',()=>options.regenerate(turn));
  const status=document.createElement('span');status.className='message-copy-status';status.setAttribute('role','status');
  button('copy','复制消息',async()=>{try{await copyText(messageText(turn,role,segment));uiTextDyn(status,()=>uiT('已复制'));}catch{uiTextDyn(status,()=>uiT('复制失败，请选择文字复制'));}setTimeout(()=>{status.textContent='';},2500);});
  // "他忘了": records a to-verify case with this reply's retrieval trace.
  if(role==='assistant')button('forgot','他忘了：记下这条回复没想起来的事',async()=>{
   try{const response=await fetch('/api/story-memory',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':options.getToken()},body:JSON.stringify({action:'feedback-report',conversation:options.getConversation(),turnId:turn.id,revision:turn.revision})});
    if(!response.ok)throw Error((await response.json().catch(()=>({}))).error||'没有记下，请稍后再试。');uiTextDyn(status,()=>uiT('已记下，可以在记忆页“他忘了”里补充'));}
   catch(error){uiTextDyn(status,()=>uiT(error.message));}setTimeout(()=>{status.textContent='';},4000);});
  button('delete','删除这条消息',()=>openDelete(turn,role,segment));
  attachSpeech(bar,turn,messageText(turn,role,segment),role);
  bar.append(status);
  // Name and time sit in the action row from the start, so nothing moves when the reply finishes.
  const timestamp=message.querySelector(':scope > .message-meta');if(timestamp){timestamp.classList.add('message-action-time');bar.prepend(timestamp);}message.append(bar);
}
