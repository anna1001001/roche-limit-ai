import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange} from './i18n.js';
import './i18n-chat.js';
let dialog,body,caption,tabs,active,view='summary',current,languages,translationNotice,getToken=()=>'';
export function configureThinking(config){getToken=config.getToken;}
const translations=new Map();
async function translationRequest(url,options={}){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),options.method==='POST'?195000:15000);try{return await fetch(url,{...options,signal:controller.signal});}catch(e){if(controller.signal.aborted)throw Error('翻译连接超时，原文保留，请重试。');throw e;}finally{clearTimeout(timer);}}
function translationState(turn,data){const key=JSON.stringify([turn.id,turn.revision,data?.revision,data?.blocks]);if(!translations.has(key)){translations.set(key,{language:'original',values:{},pending:{},errors:{}});if(translations.size>32)translations.delete(translations.keys().next().value);}return translations.get(key);}
async function selectLanguage(target){
 const turn=current;if(!turn)return;const source=turn.thinking_json?turn:details.get(detailKey(turn)),data=thinkingData(source||{}),state=translationState(turn,data);state.language=target;updateThinking(turn);body.scrollTop=0;
 if(target==='original'||state.values[target]||state.pending[target])return;state.pending[target]=true;delete state.errors[target];updateThinking(turn);
 try{const input={id:turn.id,conversation:turn.conversation_id,revision:turn.revision,target};const cached=await translationRequest('/api/thinking-translation?'+new URLSearchParams(input));let result=await cached.json();if(!cached.ok)throw Error(result.error||'暂时无法读取译文。');
 if(!result.translation){const response=await translationRequest('/api/thinking-translation',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':getToken()},body:JSON.stringify(input)});result=await response.json();if(!response.ok)throw Error(result.error||'翻译失败，请重试。');}state.values[target]=result.translation;
 }catch(e){state.errors[target]=e.message;}finally{delete state.pending[target];if(current?.id===turn.id&&current.revision===turn.revision)updateThinking(current);}
}
const details=new Map(),loading=new Map(),loadErrors=new Map();
const detailKey=turn=>turn.detailUrl+'|'+(turn.detailVersion||turn.status);
async function loadDetails(turn,refresh=false){
 if(!turn.detailUrl||turn.thinking_json||turn.monologue_json)return;
 const key=detailKey(turn);
 if(loading.has(key))return loading.get(key);
 if(details.has(key)&&!refresh)return;
 loadErrors.delete(key);
 const job=(async()=>{
  try{const response=await fetch(turn.detailUrl);const data=await response.json();if(!response.ok)throw Error(data.error||'暂时无法读取这次内容。');if(data.id!==turn.id||data.revision!==turn.revision)throw Error('消息已修改，请刷新后查看。');details.set(key,data);if(details.size>32)details.delete(details.keys().next().value);}
  catch(error){loadErrors.set(key,error.message);}
  finally{loading.delete(key);if(current?.id===turn.id&&current.revision===turn.revision)updateThinking(current);}
 })();loading.set(key,job);return job;
}
export function thinkingData(turn){try{return JSON.parse(turn.thinking_json||'null');}catch{return null;}}
export function monologueData(turn){try{return JSON.parse(turn.monologue_json||'null');}catch{return null;}}
function ensure(){
 if(dialog)return;
 const css=document.createElement('link');css.rel='stylesheet';css.href='/thinking.css?v=translation-20261102';document.head.append(css);
 dialog=document.createElement('dialog');dialog.className='thinking-sheet';
 dialog.innerHTML="<div class=\"thinking-handle\" aria-hidden=\"true\"></div><header><h2 id=\"thinking-title\"><span data-i18n=\"思考过程\">思考过程</span></h2><button type=\"button\" aria-label=\"关闭思考过程\" data-i18n-aria-label=\"关闭思考过程\"><span data-i18n=\"关闭\">关闭</span></button></header><div class=\"thinking-tabs\" role=\"tablist\" aria-label=\"查看内容\" data-i18n-aria-label=\"查看内容\"><button type=\"button\" role=\"tab\" data-view=\"monologue\"><span data-i18n=\"角色独白\">角色独白</span></button><button type=\"button\" role=\"tab\" data-view=\"summary\"><span data-i18n=\"思考摘要\">思考摘要</span></button></div><div class=\"thinking-languages\" role=\"group\" aria-label=\"摘要语言\" data-i18n-aria-label=\"摘要语言\"><button type=\"button\" data-language=\"original\"><span data-i18n=\"原文\">原文</span></button><button type=\"button\" data-language=\"zh\"><span data-i18n=\"中文\">中文</span></button><button type=\"button\" data-language=\"en\">English</button></div><p class=\"thinking-translation-notice\" role=\"status\"></p><p class=\"thinking-caption\"></p><div class=\"thinking-body\" tabindex=\"0\" role=\"tabpanel\"></div>";
 dialog.setAttribute('aria-labelledby','thinking-title');document.body.append(dialog);
 body=dialog.querySelector('.thinking-body');caption=dialog.querySelector('.thinking-caption');tabs=dialog.querySelector('.thinking-tabs');
 languages=dialog.querySelector('.thinking-languages');translationNotice=dialog.querySelector('.thinking-translation-notice');for(const b of languages.children)b.onclick=()=>selectLanguage(b.dataset.language);
 for(const b of tabs.children){b.id='thinking-tab-'+b.dataset.view;b.onclick=()=>{view=b.dataset.view;updateThinking(current);body.scrollTop=0;};b.onkeydown=e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const next=[...tabs.children].find(x=>x!==b);next.click();next.focus();}};}
 dialog.querySelector('header button').onclick=()=>dialog.close();dialog.addEventListener('close',()=>{active=null;current=null;});
 dialog.addEventListener('click',e=>{if(e.target===dialog&&e.clientY<dialog.getBoundingClientRect().top)dialog.close();});
 let start;const handle=dialog.querySelector('.thinking-handle');handle.addEventListener('pointerdown',e=>{start=e.clientY;handle.setPointerCapture(e.pointerId);});handle.addEventListener('pointerup',e=>{if(e.clientY-start>65)dialog.close();});
}
export function updateThinking(turn){
 if(!turn||active!==turn.id||!dialog?.open)return;current=turn;
 const key=detailKey(turn),saved=details.get(key),source=turn.thinking_json||turn.monologue_json?turn:{...turn,...saved};
 const mono=view==='monologue',data=mono?monologueData(source):thinkingData(source),atBottom=body.scrollHeight-body.scrollTop-body.clientHeight<50;
 uiTextDyn(dialog.querySelector('h2'),()=>mono?uiT('角色独白'):uiT('思考摘要'));
 for(const b of tabs.children){b.setAttribute('aria-selected',String(b.dataset.view===view));b.tabIndex=b.dataset.view===view?0:-1;}body.setAttribute('aria-labelledby','thinking-tab-'+view);
 uiTextDyn(caption,()=>(mono?uiT('同一模型创作的人物心理描写 · 不计入事实记忆'):uiT('上游提供的思考摘要 · 不进入故事记忆'))+(data&&data.revision!==turn.revision?uiT(' · 对应修改前的回复'):''));
 const translation=translationState(turn,data),translated=!mono&&translation.language!=='original'?translation.values[translation.language]:null;
 languages.hidden=mono;translationNotice.hidden=mono;
 for(const b of languages.children){b.setAttribute('aria-pressed',String(b.dataset.language===translation.language));b.disabled=turn.status==='pending'||!data?.blocks?.some(x=>x.text);}
 uiTextDyn(translationNotice,()=>translation.pending[translation.language]?uiT('正在翻译，暂时显示原文…'):translation.errors[translation.language]?translation.errors[translation.language]+uiT(' 点击语言按钮重试。'):translated?uiT('译文已缓存 · 切换不再调用模型'):turn.status==='pending'?uiT('摘要生成结束后可翻译'):uiT('本地中英翻译 · 不消耗订阅额度'));
 const blocks=translated?.blocks||data?.blocks||[];body.replaceChildren();
 for(const [i,block] of blocks.entries()){
  if(i){const label=document.createElement('p');label.className='thinking-separator';uiTextDyn(label,()=>mono?uiT('后续独白'):uiT('继续思考'));body.append(label);}
  const p=document.createElement('div');p.className='thinking-text';p.textContent=block.text;body.append(p);
  if(mono&&block.complete!==true&&turn.status!=='pending'){const hint=document.createElement('p');hint.className='thinking-separator';uiTextDyn(hint,()=>uiT('这一段未完整结束，保留已收到的文字。'));body.append(hint);}
 }
 if(!blocks.some(b=>b.text)){
  if(loadErrors.has(key)){body.textContent=loadErrors.get(key);const retry=document.createElement('button');retry.type='button';retry.className='text-button';uiTextDyn(retry,()=>uiT('重新读取'));retry.onclick=()=>{loadErrors.delete(key);loadDetails(turn,true);updateThinking(turn);};body.append(retry);}
  else if(turn.detailUrl&&!saved&&!turn.thinking_json&&!turn.monologue_json)uiTextDyn(body,()=>uiT('正在读取已保存内容…'));
  else uiTextDyn(body,()=>turn.status==='pending'?(mono?uiT('等待本轮角色独白…'):uiT('等待上游返回可读摘要…')):(mono?uiT('本轮没有生成角色独白。可在聊天顶部的小心心中开启试用，从下一条消息生效。'):uiT('本轮未返回可读思考摘要。连接方式、模型和本轮任务都会影响是否返回。')));
 }
 else if(turn.status==='pending'){const p=document.createElement('p');p.className='thinking-separator';uiTextDyn(p,()=>uiT('正在生成…'));body.append(p);}
 else if(turn.status==='failed'||turn.stop_reason==='user_stopped'){const p=document.createElement('p');p.className='thinking-separator';uiTextDyn(p,()=>uiT('生成已中断 · 仅保留已收到的文字'));body.append(p);}
 if(atBottom)body.scrollTop=body.scrollHeight;
 if(turn.detailUrl&&!saved&&!loadErrors.has(key))loadDetails(turn);
}
export function closeThinking(){dialog?.close();}
export function attachThinking(root,turn){
 if(!turn.hasThinking&&!turn.hasMonologue&&!thinkingData(turn)&&!monologueData(turn))return;
 const mono=turn.hasMonologue||Boolean(monologueData(turn));
 ensure();const button=document.createElement('button');button.type='button';button.className='thinking-trigger';uiTextDyn(button,()=>mono?uiT('◷ 角色独白 · 思考摘要'):uiT('◷ 思考过程'));button.setAttribute('aria-haspopup','dialog');button.onclick=()=>{active=turn.id;view=mono?'monologue':'summary';dialog.showModal();updateThinking(turn);body.scrollTop=0;if(turn.status==='pending')loadDetails(turn,true);};root.append(button);updateThinking(turn);
 if(active===turn.id&&dialog.open&&turn.status==='pending')loadDetails(turn,true);
}
