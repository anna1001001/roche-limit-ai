import './i18n-settings.js';
import './i18n-writing-invitations.js';
import {storyPicker,storySelection} from './story-scope.js';
import {t,uiText,uiTextDyn,uiLocale} from './i18n.js';
let requestedConversation=null;
export function openWritingInvitations(conversation){requestedConversation=conversation??null;}
export function taskSettingsForm({api,save,getToken=()=>'',getConversation=()=>''}){
 let generation=0;
 document.addEventListener('roche-settings',async e=>{
  if(e.detail!=='behavior')return;
  const requested=requestedConversation??getConversation();requestedConversation=null;
  const current=++generation,panel=document.querySelector('#behavior-panel');
  panel.querySelector('#writing-invitations')?.remove();
  let section=panel.querySelector('#task-settings');if(!section){section=document.createElement('section');section.id='task-settings';panel.append(section);}
  uiText(section,'正在读取费用与后台设置…');
  try{
   const [p,conversations,invitations]=await Promise.all([api('/api/settings'),api('/api/conversations'),api('/api/writing-invitations')]);if(current!==generation)return;
   section.removeAttribute('data-i18n');section.replaceChildren();const title=document.createElement('h3');uiText(title,'费用与后台任务');section.append(title);
   const form=document.createElement('form'),fields={};section.append(form);
   function field(key,label,type,options=[]){const row=document.createElement('label');row.className='name-field';const span=document.createElement('span');uiText(span,label);row.append(span);const input=document.createElement(type==='select'?'select':'input');input.id='task-'+key;fields[key]=input;if(type==='select'){for(const [value,text] of options){const option=new Option(text,value);if(key!=='writingConversation'||value==='')uiText(option,text);input.add(option);}input.value=p[key]??options[0][0];}else{input.type=type;if(type==='checkbox')input.checked=p[key]===true;else{input.min='0';input.max='100000';input.step=key.endsWith('Calls')?'1':'0.01';input.value=p[key]??0;}}row.append(input);form.append(row);return input;}
   field('monthlyBudget','每月 API 预算（美元，0 为不限）','number');field('dailyBudget','每日 API 预算（美元，0 为不限）','number');field('backgroundDailyBudget','后台每日 API 预算（美元，0 为不限）','number');field('backgroundDailyCalls','后台每日模型调用数（0 为不限，工具续轮也计数）','number');field('enforceBudget','达到费用预算后暂停后续 API 调用','checkbox');
   field('cacheTtl','Claude API 缓存有效期','select',[['1h','1 小时 · 适合间隔聊天'],['5m','5 分钟 · 写入较便宜，需频繁连续聊']]);
   for(const [key,label] of [['contextWindowOpenai','OpenAI GPT · 近期原文'],['contextWindowApi','官方 API · 近期原文'],['contextWindowApipod','APIPod · 近期原文'],['contextWindowSubscription','Claude 订阅 · 近期原文']])field(key,label,'select',[['balanced','均衡 · 扩大近期原文（默认）'],['extended','宽裕 · Opus 5.5 / Fable 5.2 扩展，其余同均衡'],['legacy','原大小 · 节省输入']]);
   field('contextWindowGoogle','Google · APIPod · 近期原文','select',[['balanced','均衡 · 扩大近期原文（默认）'],['extended','宽裕 · Google 当前与均衡相同'],['legacy','原大小 · 节省输入']]);
   const googleHelp=document.createElement('p');googleHelp.className='settings-help';uiText(googleHelp,'Google 近期原文单独保存；均衡和宽裕均为约 6.4 万→9.6 万本地估算文本 Token。Google 使用隐式缓存，不使用上方 Claude 缓存时长。');form.append(googleHelp);
   const contextHelp=document.createElement('p');contextHelp.className='settings-help';uiText(contextHelp,'近期原文按线路分别保存，正常聊天默认扩大，仍保留固定起点并成批移动。Opus 5.5 / Fable 5.2 均衡档按约 8 万→12 万本地估算文本 Token、宽裕档约 10 万→15 万；旧模型或未知模型保守限制为约 6.4 万→9.6 万。估算并非官方 Token 计数，不含图片、PDF或订阅内部提示。首次切换档位、历史起点变化或缓存过期可能增加缓存写入费用，命中缓存仍有费用；订阅会消耗更多套餐额度。原大小沿用约 2.4 万→3.6 万字符。记忆卡与本轮记忆注入量不变，后台主动留言不跟随扩大。');form.append(contextHelp);
   const memoryConnection=field('memoryConnection','记忆整理连接','select',[['follow','跟随聊天连接'],['openai','固定 · 官方 OpenAI API']]);
   const modelOptions=key=>[['follow','跟随当前聊天模型'],['legacy','沿用旧规则（订阅记忆用 Sonnet，其余跟随）'],...(!['follow','legacy'].includes(p[key])&&p[key]?[[p[key],p[key]]]:[])];
   const memoryModel=field('memoryModel','记忆整理模型','select',modelOptions('memoryModel'));
   const memoryLoad=document.createElement('button');memoryLoad.type='button';memoryLoad.id='task-load-memory-models';uiText(memoryLoad,'加载记忆整理模型');form.append(memoryLoad);
   const memoryHelp=document.createElement('p');memoryHelp.className='settings-help';uiText(memoryHelp,'固定官方 OpenAI 后，自动整理、圈选整理、统计提取和通话整理均使用这里的模型，切换聊天连接不会改变它。使用已保存的官方 OpenAI Key 并消耗 API 额度；连接不可用时提示失败，不改用聊天模型。各故事仍分别保存记忆，微信记忆保持独立。');form.append(memoryHelp);
   field('writingModel','晚间写作模型','select',modelOptions('writingModel'));
   const writingLoad=document.createElement('button');writingLoad.type='button';writingLoad.id='task-load-writing-models';uiText(writingLoad,'加载写作模型（当前聊天连接）');form.append(writingLoad);
   const help=document.createElement('p');help.className='settings-help';uiText(help,'写作模型使用当前聊天连接；记忆整理按上方独立设置执行，记忆卡仍需通过来源校验。费用上限按本机已收到的用量估算，在下一次调用前检查；未上报费用、在途请求可能超出预算，并非平台余额或硬封顶。0 表示不限。');form.append(help);
   const submit=document.createElement('button');submit.type='submit';submit.className='primary-button';uiText(submit,'保存费用与后台设置');form.append(submit);const status=document.createElement('p');status.setAttribute('role','status');form.append(status);
   let memoryRequest=0,memoryLoading=false,submitting=false;
   const fixedMemory=()=>memoryConnection.value==='openai';
   const updateSubmit=()=>{submit.disabled=submitting||memoryLoading||(fixedMemory()&&(!memoryModel.value||memoryModel.selectedOptions[0]?.disabled||['follow','legacy'].includes(memoryModel.value)));};
   const addModel=(select,m)=>{if(![...select.options].some(o=>o.value===m.id))select.add(uiTextDyn(new Option('',m.id),()=>String(m.name||m.id).replace(/ · 订阅$/, ' · '+t('订阅'))+' · '+m.id));};
   const loadMemory=async()=>{
    const request=++memoryRequest,connection=fixedMemory()?'openai':p.connection,previous=memoryModel.value;
    memoryLoading=true;memoryModel.disabled=true;memoryLoad.disabled=true;updateSubmit();uiText(status,'正在读取记忆整理模型…');
    try{
     const data=await api('/api/models?connection='+encodeURIComponent(connection));if(current!==generation||request!==memoryRequest)return;
     if(!Array.isArray(data.models)||!data.models.length)throw new Error('该连接没有可用的记忆整理模型。');
     if(fixedMemory())memoryModel.replaceChildren();
     for(const model of data.models)addModel(memoryModel,model);
     const choices=[...memoryModel.options].map(o=>o.value);
     if(fixedMemory()&&previous&&!choices.includes(previous)){
      const unavailable=uiText(new Option('',previous),'不可用：{model}',{model:previous});unavailable.disabled=true;memoryModel.add(unavailable);memoryModel.value=previous;uiText(status,'已保存的记忆模型不在可用列表中，请重新选择后保存。');
     }else{memoryModel.value=choices.includes(previous)?previous:choices.includes('gpt-6.2-sol')?'gpt-6.2-sol':choices[0];uiText(status,'');}
    }catch(e){if(current!==generation||request!==memoryRequest)return;if(fixedMemory()){memoryModel.replaceChildren(uiText(new Option('',''),'请先加载可用模型'));}uiText(status,e.message);}
    finally{if(current===generation&&request===memoryRequest){memoryLoading=false;memoryModel.disabled=false;memoryLoad.disabled=false;updateSubmit();}}
   };
   const renderMemoryConnection=(initial=false)=>{
    memoryRequest++;memoryLoading=false;memoryModel.disabled=false;memoryLoad.disabled=false;memoryModel.replaceChildren();
    if(fixedMemory()){
     if(initial&&p.memoryConnection==='openai'&&p.memoryModel&&!['follow','legacy'].includes(p.memoryModel))memoryModel.add(new Option(p.memoryModel,p.memoryModel));
     else memoryModel.add(uiText(new Option('',''),'请先加载可用模型'));
     loadMemory();
    }else{
     const options=initial?modelOptions('memoryModel'):modelOptions('memoryModel').slice(0,2);
     for(const [value,label] of options)memoryModel.add(uiText(new Option('',value),label));
     memoryModel.value=initial?(p.memoryModel||'legacy'):'follow';uiText(status,'');updateSubmit();
    }
   };
   memoryConnection.onchange=()=>renderMemoryConnection();memoryModel.onchange=()=>{uiText(status,'');updateSubmit();};memoryLoad.onclick=loadMemory;
   writingLoad.onclick=async()=>{writingLoad.disabled=true;try{const data=await api('/api/models?connection='+encodeURIComponent(p.connection));if(current!==generation)return;for(const model of data.models)addModel(fields.writingModel,model);}catch(e){if(current===generation)uiText(status,e.message);}finally{if(current===generation)writingLoad.disabled=false;}};
   form.onsubmit=async e=>{e.preventDefault();updateSubmit();if(submit.disabled)return;submitting=true;updateSubmit();try{const patch=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.type==='checkbox'?v.checked:v.type==='number'?Number(v.value):v.value]));await save(patch);if(current===generation)uiText(status,'已保存。');}catch(e){if(current===generation)uiText(status,e.message);}finally{if(current===generation){submitting=false;updateSubmit();}}};
   renderMemoryConnection(true);
   const writing=document.createElement('section');writing.id='writing-invitations';panel.prepend(writing);
   const writingTitle=document.createElement('h3');uiText(writingTitle,'日记与小纸条邀请');writing.append(writingTitle);
   const writingForm=document.createElement('form');writing.append(writingForm);
   const {label:pickerLabel,select:picker}=storyPicker({conversations:conversations.conversations,value:storySelection(conversations.conversations,requested),id:'writing-invitation-story'});uiText(pickerLabel.querySelector('span'),'写作邀请所属故事');writingForm.append(pickerLabel);
   const schedules=new Map(invitations.schedules.map(s=>[s.conversation,s]));
   const enabledLabel=document.createElement('label');enabledLabel.className='name-field';const enabledText=document.createElement('span');uiText(enabledText,'为这个故事开启写作邀请');const enabled=document.createElement('input');enabled.type='checkbox';enabled.id='writing-invitation-enabled';enabledLabel.append(enabledText,enabled);writingForm.append(enabledLabel);
   const hours=document.createElement('fieldset'),legend=document.createElement('legend');
   uiText(legend,'每天邀请时间（悉尼时间）');hours.append(legend);writingForm.append(hours);
   const details=document.createElement('details'),frequency=document.createElement('summary'),grid=document.createElement('div');
   grid.className='writing-hours-grid';details.append(frequency,grid);hours.append(details);
   const hourInputs=Array.from({length:24},(_,hour)=>{
    const label=document.createElement('label'),input=document.createElement('input'),text=document.createElement('span');
    input.type='checkbox';input.value=String(hour);text.textContent=String(hour).padStart(2,'0')+':00';
    label.append(input,text);grid.append(label);return input;
   });
   const updateFrequency=()=>{
    const selected=hourInputs.filter(input=>input.checked);
    if(!selected.length){uiText(frequency,'选择邀请时间');return;}
    const times=selected.map(input=>input.nextElementSibling.textContent).join(' · ');
    uiText(frequency,'每天 {count} 次 · {times}',{count:selected.length,times});
   };
   hours.addEventListener('change',updateFrequency);
   const starts=document.createElement('p');starts.className='settings-help';writingForm.append(starts);
   const writingHelp=document.createElement('p');writingHelp.className='settings-help';uiText(writingHelp,'Roche 运行时，每个选中的时间都会用当前写作模型邀请一篇日记和一张小纸条。可以为不同故事分别设置。');writingForm.append(writingHelp);
   const writingSubmit=document.createElement('button');writingSubmit.type='submit';writingSubmit.className='primary-button';uiText(writingSubmit,'保存本故事写作邀请');writingForm.append(writingSubmit);const writingStatus=document.createElement('p');writingStatus.setAttribute('role','status');writingForm.append(writingStatus);
   const render=()=>{const schedule=schedules.get(picker.value);enabled.checked=schedule?.enabled===true;enabled.disabled=!schedule;hours.disabled=!schedule;writingSubmit.disabled=!schedule;for(const input of hourInputs)input.checked=(schedule?.hours||[0,6,12,18]).includes(Number(input.value));starts.hidden=!schedule?.startsAt;if(schedule?.startsAt)uiTextDyn(starts,()=>t('开始时间：{time}（悉尼时间）',{time:new Intl.DateTimeFormat(uiLocale(),{timeZone:'Australia/Sydney',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(schedule.startsAt))}));uiText(writingStatus,'');};
   picker.onchange=()=>{render();updateFrequency();};picker.onchange();
   writingForm.onsubmit=async e=>{e.preventDefault();const conversation=picker.value,patch={conversation,enabled:enabled.checked,hours:hourInputs.filter(input=>input.checked).map(input=>Number(input.value))};if(!patch.hours.length){uiText(writingStatus,'请选择至少一个有效写作时段。');return;}writingSubmit.disabled=true;picker.disabled=true;try{const result=await api('/api/writing-invitations',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':getToken()},body:JSON.stringify(patch)});if(current!==generation)return;schedules.set(conversation,result.schedule);uiText(writingStatus,'已保存。');}catch(error){if(current===generation)uiText(writingStatus,error.message);}finally{if(current===generation){writingSubmit.disabled=false;picker.disabled=false;}}};
  }catch(error){uiText(section,error.message);}
 });
}
