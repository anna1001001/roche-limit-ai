import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange} from './i18n.js';
import './i18n-chat.js';
import {googleEffortFor} from './google-settings.js';
import {openSettings,readAvatar,profile,avatar as makeAvatar} from './settings.js';
const $=s=>document.querySelector(s);
const make=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};

export function initModes(config){
  const drafts=new Map();let librarySerial=0,pickerSerial=0,saving=false,pickerState;
  async function api(path,data){
    const r=await fetch(path,data===undefined?undefined:{method:'POST',headers:{'content-type':'application/json','x-csrf-token':config.getToken()},body:JSON.stringify(data)});
    const result=await r.json();if(!r.ok)throw Error(result.error||'暂时无法保存，请重试。');return result;
  }
  const base=make('details','base-persona');base.append(uiTextDyn(make('summary',''),()=>uiT('基础相处设定')),$('#single-persona-form'));$('#persona-panel').append(base);
  const intro=uiTextDyn(make('p','settings-help'),()=>uiT('五种相处方式，由你命名、填写。保存后，在聊天顶部的小心心里选择。')),library=make('div','mode-library'),libraryStatus=make('p','save-status');libraryStatus.setAttribute('role','status');
  $('#persona-panel').prepend(intro,libraryStatus,library);
  function drawSlot(saved,expanded=false){
    let slot={...(drafts.get(saved.id)||saved)};
    const card=make('details','mode-editor');card.dataset.mode=slot.id;card.open=expanded;
    const summary=make('summary'),number=make('span','mode-number',slot.id.slice(-1).padStart(2,'0')),name=make('strong','',slot.name),state=uiTextDyn(make('small',''),()=>drafts.has(slot.id)?uiT('未保存'):slot.prompt?uiT('已填写'):uiT('待填写'));summary.append(number,name,state);card.append(summary);
    const form=make('form','mode-editor-form'),nameLabel=uiTextDyn(make('label','name-field'),()=>uiT('名字')),nameInput=make('input'),promptLabel=uiTextDyn(make('label','name-field'),()=>uiT('提示词')),prompt=make('textarea');
    nameInput.type='text';nameInput.maxLength=24;nameInput.required=true;nameInput.value=slot.name;nameInput.autocomplete='off';nameLabel.append(nameInput);
    prompt.rows=7;prompt.maxLength=8000;prompt.value=slot.prompt;uiAttrDyn(prompt,'placeholder',()=>uiT('写下你希望这一刻怎样相处…'));promptLabel.append(prompt);
    const help=uiTextDyn(make('p','settings-help'),()=>uiT('每栏最多 8000 字。只在选中它的窗口使用；清空并保存会让正在使用这一栏的窗口回到日常。'));
    const actions=make('div','mode-editor-actions'),save=uiTextDyn(make('button','primary-button'),()=>uiT('保存这一栏')),reset=uiTextDyn(make('button','text-button'),()=>uiT('读取已保存版本')),status=make('p','save-status');save.type='submit';reset.type='button';status.setAttribute('role','status');actions.append(save,reset);form.append(nameLabel,promptLabel,help,actions,status);card.append(form);
    const avatarRow=make('div','mode-avatar-editor'),preview=makeAvatar('companion','mode-avatar-preview',{name:slot.name,avatar:slot.avatar||profile.companionAvatar}),upload=uiTextDyn(make('button','text-button'),()=>uiT('上传／裁剪头像')),remove=uiTextDyn(make('button','text-button'),()=>uiT('使用默认头像')),file=make('input');file.type='file';file.accept='image/jpeg,image/png,image/webp';file.hidden=true;uiAttrDyn(file,"aria-label",()=>slot.name+uiT('的头像'));upload.type=remove.type='button';avatarRow.append(preview,upload,remove,file);form.prepend(avatarRow);
    const paintAvatar=()=>{preview.replaceChildren(...makeAvatar('companion','',{name:slot.name,avatar:slot.avatar||profile.companionAvatar}).childNodes);};let cropping=false;
    upload.onclick=()=>file.click();remove.onclick=()=>{slot.avatar='';paintAvatar();dirty();};
    file.onchange=async()=>{if(!file.files[0])return;cropping=true;save.disabled=reset.disabled=upload.disabled=remove.disabled=true;try{const image=await readAvatar(file.files[0]);if(image){slot.avatar=image;paintAvatar();dirty();}}catch(e){uiTextDyn(status,()=>uiT(e.message));}finally{cropping=false;save.disabled=reset.disabled=upload.disabled=remove.disabled=false;file.value='';}};
    const dirty=()=>{drafts.set(slot.id,{...slot,name:nameInput.value,prompt:prompt.value});uiTextDyn(state,()=>uiT('未保存'));uiTextDyn(status,()=>uiT('尚未保存'));};nameInput.oninput=dirty;prompt.oninput=dirty;
    form.onsubmit=async e=>{e.preventDefault();if(cropping||!form.reportValidity())return;save.disabled=reset.disabled=upload.disabled=remove.disabled=true;nameInput.disabled=prompt.disabled=true;uiTextDyn(status,()=>uiT('正在保存…'));
      try{slot=await api('/api/modes',{id:slot.id,revision:slot.revision,name:nameInput.value,prompt:prompt.value,avatar:slot.avatar||''});drafts.delete(slot.id);nameInput.value=slot.name;prompt.value=slot.prompt;name.textContent=slot.name;uiTextDyn(state,()=>slot.prompt?uiT('已填写'):uiT('待填写'));uiTextDyn(status,()=>slot.prompt?uiT('已保存，可在小心心里选择。'):uiT('已保存为空；使用这一栏的窗口已回到日常。'));config.onLibrarySaved?.();}
      catch(error){uiTextDyn(status,()=>uiT(error.message));}finally{save.disabled=reset.disabled=upload.disabled=remove.disabled=false;nameInput.disabled=prompt.disabled=false;}
    };
    reset.onclick=async()=>{reset.disabled=true;try{const {slots}=await api('/api/modes');drafts.delete(slot.id);card.replaceWith(drawSlot(slots.find(s=>s.id===slot.id),true));}catch(e){uiTextDyn(status,()=>uiT(e.message));reset.disabled=false;}};
    return card;
  }
  async function loadLibrary(){const serial=++librarySerial;uiTextDyn(libraryStatus,()=>uiT('正在读取…'));try{const {slots}=await api('/api/modes');if(serial!==librarySerial)return;library.replaceChildren(...slots.map(s=>drawSlot(s,drafts.has(s.id))));libraryStatus.textContent='';}catch(e){if(serial===librarySerial)uiTextDyn(libraryStatus,()=>uiT(e.message));}}
  document.addEventListener('roche-settings',e=>{if(e.detail==='persona')loadLibrary();});

  const heart=make('button','icon-button mode-heart');heart.type='button';heart.setAttribute('aria-haspopup','dialog');heart.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-8-4.7-8-10.3C4 4.8 9.9 3.6 12 7.5c2.1-3.9 8-2.7 8 2.2C20 15.3 12 20 12 20Z"/></svg>';$('.chat-header .settings-trigger').before(heart);
  let currentMode,toggling=false;
  const natural=make('button','icon-button mode-heart natural-toggle');natural.type='button';natural.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h12v9H9l-5 3V4Z"/><path d="M9 16h6l5 3V9h-2"/></svg>';heart.after(natural);
  const thinking=make('button','icon-button mode-heart thinking-toggle');thinking.type='button';thinking.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6m-5 3h4M8 15c0-2-3-3-3-7a7 7 0 0 1 14 0c0 4-3 5-3 7"/><path d="M12 4v5m-2-2 2 2 2-2"/></svg>';natural.after(thinking);
  const alwaysThinking=()=>/^claude-opus-5-5(?:-\d{8})?$/.test((profile.model||'').split('/').at(-1));
  const thinkingLabel=enabled=>profile.connection==='google'?uiT('Google 思考强度：{effort}（点击设置）',{effort:googleEffortFor(profile.model,profile.googleEfforts?.[profile.model])||'—'}):profile.connection==='openai'?(profile.model==='gpt-4o'?uiT('GPT-4o · 模型设置'):uiT('GPT 思考强度：')+(profile.openaiEfforts?.[profile.model]||'medium')+uiT('（点击设置）')):alwaysThinking()?uiT('Opus 5.5 思考强度：')+(enabled?uiT('中'):uiT('低'))+uiT('（此模型无法关闭思考）'):uiT('深度思考：')+(enabled?uiT('已开启'):uiT('已关闭'));
  let thinkingBusy=false;
  thinking.onclick=async()=>{if(['openai','google'].includes(profile.connection)){openSettings('model');return;}if(thinkingBusy||config.isBusy()||!currentMode)return;const conversation=config.getConversation();thinkingBusy=true;thinking.disabled=true;
    try{const result=await api('/api/conversation-thinking',{conversation,enabled:!currentMode.deepThinking,revision:currentMode.revision});if(conversation===config.getConversation())config.onSelected(result);uiTextDyn(tip,()=>thinkingLabel(result.deepThinking));}
    catch(e){uiTextDyn(tip,()=>uiT(e.message));config.onLibrarySaved?.();}finally{thinkingBusy=false;thinking.disabled=false;clearTimeout(tipTimer);tipTimer=setTimeout(()=>tip.textContent='',5000);}
  };
  const tip=make('span','natural-tip');tip.setAttribute('role','status');document.body.append(tip);let tipTimer;
  natural.onclick=async()=>{if(toggling||config.isBusy()||!currentMode)return;const conversation=config.getConversation();toggling=true;natural.disabled=true;
    try{const result=await api('/api/conversation-natural',{conversation,enabled:!currentMode.naturalChat,revision:currentMode.revision});if(conversation===config.getConversation())config.onSelected(result);uiTextDyn(tip,()=>result.naturalChat?uiT('自然连发已开启'):uiT('自然连发已关闭'));}
    catch(e){uiTextDyn(tip,()=>uiT(e.message));config.onLibrarySaved?.();}finally{toggling=false;natural.disabled=false;clearTimeout(tipTimer);tipTimer=setTimeout(()=>tip.textContent='',2400);}
  };
  const dialog=make('dialog','mode-picker');dialog.setAttribute('aria-labelledby','mode-picker-title');dialog.innerHTML="<div class=\"dialog-heading\"><h2 id=\"mode-picker-title\"><span data-i18n=\"这一刻\">这一刻</span></h2><button type=\"button\" class=\"icon-button mode-picker-close\" aria-label=\"关闭相处选择\" data-i18n-aria-label=\"关闭相处选择\">×</button></div><p class=\"settings-help\"><span data-i18n=\"选好后保存，从下一条消息开始。前面的聊天照常保留。\">选好后保存，从下一条消息开始。前面的聊天照常保留。</span></p><form class=\"mode-picker-form\"><fieldset class=\"mode-choices\"><legend class=\"sr-only\"><span data-i18n=\"这一刻的相处方式\">这一刻的相处方式</span></legend></fieldset><p class=\"mode-picker-status save-status\" role=\"status\"></p><div class=\"mode-picker-actions\"><button class=\"text-button mode-manage\" type=\"button\"><span data-i18n=\"编辑五种相处方式\">编辑五种相处方式</span></button><button class=\"primary-button mode-picker-save\" type=\"submit\"><span data-i18n=\"保存\">保存</span></button></div></form>";document.body.append(dialog);
  const close=dialog.querySelector('.mode-picker-close'),choices=dialog.querySelector('.mode-choices'),status=dialog.querySelector('.mode-picker-status'),save=dialog.querySelector('.mode-picker-save'),manage=dialog.querySelector('.mode-manage');close.onclick=()=>dialog.close();
  const monologueLabel=make('label','monologue-option'),monologue=make('input'),monologueCopy=make('span');monologue.type='checkbox';monologue.name='character-monologue';monologueCopy.append(uiTextDyn(make('strong',''),()=>uiT('角色独白 · 试用')),uiTextDyn(make('small','settings-help'),()=>uiT('中文人物心理描写，与思考摘要分开展示。仅用于本对话，会增加输出用量；保存后从下一条消息生效。')));monologueLabel.append(monologue,monologueCopy);choices.after(monologueLabel);
  manage.onclick=()=>{dialog.close();openSettings('persona');};
  for(const event of ['cancel','roche-back'])dialog.addEventListener(event,e=>{if(saving)e.preventDefault();});
  dialog.addEventListener('close',()=>{pickerSerial++;});
  heart.onclick=async()=>{
    if(!config.isReady()||config.isBusy())return;
    const serial=++pickerSerial,conversation=config.getConversation();pickerState=null;monologue.disabled=true;choices.replaceChildren(uiTextDyn(make('legend','sr-only'),()=>uiT('这一刻的相处方式')));uiTextDyn(status,()=>uiT('正在读取…'));save.disabled=true;dialog.showModal();
    try{
      const data=await api('/api/conversation-mode?conversation='+encodeURIComponent(conversation));
      if(serial!==pickerSerial||!dialog.open||conversation!==config.getConversation())return;pickerState=data;
      for(const slot of [{id:'',name:'日常',configured:true},...data.slots]){
        const label=make('label','mode-choice'),radio=make('input');radio.type='radio';radio.name='conversation-mode';radio.value=slot.id;radio.checked=slot.id===(data.modeId||'');radio.disabled=!slot.configured;
        const copy=make('span','mode-choice-copy');copy.append(slot.id?make('strong','',slot.name):uiText(make('strong',''),'日常'),uiTextDyn(make('small',''),()=>slot.id?slot.configured?uiT('使用这一栏的设定'):uiT('待填写'):uiT('只使用基础设定')));
        label.append(radio,makeAvatar('companion','mode-choice-avatar',{name:slot.name,avatar:slot.avatar||profile.companionAvatar}),copy);choices.append(label);
      }
      monologue.checked=data.characterMonologue===true;monologue.disabled=false;status.textContent='';save.disabled=false;dialog.querySelector('input[name="conversation-mode"]:checked')?.focus();
    }catch(e){uiTextDyn(status,()=>uiT(e.message));}
  };
  dialog.querySelector('form').onsubmit=async e=>{
    e.preventDefault();if(!pickerState||saving)return;
    if(pickerState.conversation!==config.getConversation()){uiTextDyn(status,()=>uiT('聊天窗口已改变，请重新打开小心心。'));return;}
    if(config.isBusy()){uiTextDyn(status,()=>uiT('请等这条回复完成后再保存。'));return;}
    const modeId=dialog.querySelector('input[name="conversation-mode"]:checked')?.value||null,slot=pickerState.slots.find(s=>s.id===modeId);
    saving=true;save.disabled=close.disabled=manage.disabled=choices.disabled=monologue.disabled=true;uiTextDyn(status,()=>uiT('正在保存…'));
    try{const result=await api('/api/conversation-mode',{conversation:pickerState.conversation,modeId,revision:pickerState.revision,characterMonologue:monologue.checked,...(slot?{slotRevision:slot.revision}:{})});config.onSelected(result);dialog.close();}
    catch(error){uiTextDyn(status,()=>uiT(error.message));}finally{saving=false;save.disabled=close.disabled=manage.disabled=choices.disabled=monologue.disabled=false;}
  };
  return {sync(mode){currentMode=mode;thinking.disabled=thinkingBusy||!config.isReady()||config.isBusy();const modelEffort=profile.connection==='google';thinking.dataset.active=String(modelEffort||Boolean(mode?.deepThinking));if(modelEffort)thinking.removeAttribute('aria-pressed');else thinking.setAttribute('aria-pressed',String(Boolean(mode?.deepThinking)));uiAttrDyn(thinking,'aria-label',()=>thinkingLabel(mode?.deepThinking));uiAttrDyn(thinking,'title',()=>thinkingLabel(mode?.deepThinking)+uiT('（思考计入输出用量）'));natural.disabled=toggling||!config.isReady()||config.isBusy();natural.dataset.active=String(Boolean(mode?.naturalChat));natural.setAttribute('aria-pressed',String(Boolean(mode?.naturalChat)));uiAttrDyn(natural,"aria-label",()=>uiT('自然连发：')+(mode?.naturalChat?uiT('已开启'):uiT('已关闭')));uiAttrDyn(natural,'title',()=>uiT('自然连发 · ')+(mode?.naturalChat?uiT('已开启'):uiT('已关闭')));heart.disabled=!config.isReady()||config.isBusy();heart.dataset.active=String(Boolean(mode?.modeId));uiAttrDyn(heart,'title',()=>uiT('这一刻 · ')+(mode?.modeName||uiT('日常')));uiAttrDyn(heart,"aria-label",()=>uiT('相处方式：')+(mode?.modeName||uiT('日常')));}};
}
