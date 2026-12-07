import './i18n-settings.js';
import {t,uiText,uiTextDyn,getLanguage} from './i18n.js';
export function openaiSettings({api,profile,getToken,reload}){
 const $=s=>document.querySelector(s),form=$('#model-form'),connection=$('#connection-select'),model=$('#model-select');
 const section=document.createElement('section');section.className='settings-section';section.id='openai-settings';
 section.innerHTML='<h3>OpenAI GPT</h3><p class="settings-help" id="openai-key-state"></p><form id="openai-key-form"><label class="name-field">OpenAI API Key<input type="password" autocomplete="new-password" maxlength="512" required></label><button class="primary-button" type="submit" data-i18n="验证并保存 Key">验证并保存 Key</button><p role="status"></p></form><p class="settings-help" data-i18n="Key 仅保存在本机。验证只读取账户模型列表，不生成回复。聊天、记忆整理和后台写作使用此连接时均会消耗 API 额度。">Key 仅保存在本机。验证只读取账户模型列表，不生成回复。聊天、记忆整理和后台写作使用此连接时均会消耗 API 额度。</p>';
 form.before(section);
 const row=document.createElement('section');row.id='openai-effort-section';
 row.innerHTML='<label class="name-field"><span data-i18n="思考强度">思考强度</span><select id="openai-effort"><option value="low" data-i18n="轻量 · low">轻量 · low</option><option value="medium" data-i18n="标准 · medium">标准 · medium</option><option value="high" data-i18n="深入 · high">深入 · high</option></select></label><details id="openai-advanced"><summary data-i18n="高级思考选项">高级思考选项</summary><label class="name-field"><span data-i18n="完整档位">完整档位</span><select id="openai-full-effort"></select></label><p class="settings-help" data-i18n="更高强度可能增加等待和费用，不决定回复长度或文风。GPT 不使用聊天工具栏的 Claude 深度思考开关。当前 GPT 连接支持本地记忆工具，暂不提供联网搜索与网页读取。">更高强度可能增加等待和费用，不决定回复长度或文风。GPT 不使用聊天工具栏的 Claude 深度思考开关。当前 GPT 连接支持本地记忆工具，暂不提供联网搜索与网页读取。</p></details>';
 $('#save-model').before(row);
 const common=$('#openai-effort'),full=$('#openai-full-effort'),advanced=$('#openai-advanced');let selected='medium',lastModel='',draft={};
 function choose(value){selected=value;common.querySelector('[data-advanced]')?.remove();if(!['low','medium','high'].includes(value)){const o=uiText(new Option('',value),'高级 · {value}',{value});o.dataset.advanced='true';common.add(o);advanced.open=true;}common.value=value;full.value=value;draft[model.value]=value;}
 function paint(){const enabled=connection.value==='openai';section.hidden=row.hidden=!enabled;if(!enabled)return;
  const local=['127.0.0.1','localhost','[::1]'].includes(location.hostname);$('#openai-key-form').hidden=!local;
  uiTextDyn($('#openai-key-state'),()=>[t(profile.openaiConfigured?'已配置 Key。':'尚未配置 Key。'),local?'':t('请在运行 Roche 的电脑上填写 Key。')].filter(Boolean).join(getLanguage()==='en'?' ':''));
  if(model.value==='gpt-4o'){row.hidden=true;return;}
  if(lastModel!==model.value||!full.options.length){lastModel=model.value;const values=model.value==='gpt-5.6-sol'?['none','low','medium','high','xhigh','max']:['low','medium','high','xhigh','max'];full.replaceChildren(...values.map(v=>uiTextDyn(new Option('',v),()=>t(({none:'不启用推理',low:'轻量',medium:'标准',high:'深入',xhigh:'更深入',max:'最高'})[v])+' · '+v)));choose(draft[model.value]||profile.openaiEfforts?.[model.value]||'medium');}
 }
 common.onchange=()=>choose(common.value);full.onchange=()=>choose(full.value);connection.addEventListener('change',paint);model.addEventListener('change',paint);
 new MutationObserver(paint).observe(model,{childList:true});
 document.addEventListener('roche-settings',e=>{if(e.detail==='model'){draft={};lastModel='';paint();}});
 $('#openai-key-form').onsubmit=async e=>{e.preventDefault();const f=e.currentTarget,input=f.querySelector('input'),button=f.querySelector('button'),status=f.querySelector('[role=status]');button.disabled=true;uiText(status,'正在验证账户模型…');try{await api('/api/openai/key',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':getToken()},body:JSON.stringify({key:input.value})});input.value='';profile.openaiConfigured=true;uiText(status,'Key 已保存。请选择模型，再保存连接。');paint();await reload();}catch(error){uiText(status,error.message);}finally{button.disabled=false;}};
 paint();return()=>connection.value==='openai'&&model.value!=='gpt-4o'?{openaiEffort:selected}:{};
}
