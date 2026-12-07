import './i18n-settings.js';
import {t,uiText,uiTextDyn} from './i18n.js';

const models={
 'google/gemini-4-argon':{key:'argon',name:'Gemini 4 Argon',efforts:['low','medium','high'],defaultEffort:'medium',input:'2.80',output:'14.00',cache:'0.14'},
 'google/gemini-4-neon':{key:'neon',name:'Gemini 4 Neon',efforts:['low','medium','high','xhigh'],defaultEffort:'high',input:'2.10',output:'10.50',cache:'0.105'}
};
export function googleEffortFor(model,value){const spec=models[model];return spec?(spec.efforts.includes(value)?value:spec.defaultEffort):null;}
export function createGoogleEffortDraft(profile){
 const draft=new Map();
 return {
  get(model){return googleEffortFor(model,draft.get(model)??profile.googleEfforts?.[model]);},
  set(model,effort){if(!models[model]?.efforts.includes(effort))throw new Error('Unsupported Google effort');draft.set(model,effort);},
  reset(){draft.clear();},
  patch(connection,model){return connection==='google'&&models[model]?{googleEffort:this.get(model)}:{};}
 };
}

export function googleSettings({profile}){
 const $=selector=>document.querySelector(selector),form=$('#model-form'),connection=$('#connection-select'),model=$('#model-select');
 const section=document.createElement('section');section.id='google-settings';section.className='settings-section';
 section.append(uiText(document.createElement('h3'),'Google · APIPod'));
 const help=source=>{const node=uiText(document.createElement('p'),source);node.className='settings-help';return node;};
 section.append(help('通过 APIPod 访问 Google 模型。Argon 与 Neon 使用各自的 Key；这里只显示配置状态，不显示或输入密钥。'));
 const states=[];
 for(const spec of Object.values(models)){
  const state=document.createElement('p');state.className='settings-help';state.dataset.googleKey=spec.key;
  uiTextDyn(state,()=>t('{model} · {state}',{model:spec.name,state:t(profile.googleConfigured?.[spec.key]?'已配置':'尚未配置')}));
  states.push({node:state,spec});
  const price=help('输入 ${input} · 输出 ${output} · 缓存输入 ${cache} / 百万 tokens（美元估算）');
  uiText(price,'输入 ${input} · 输出 ${output} · 缓存输入 ${cache} / 百万 tokens（美元估算）',{input:spec.input,output:spec.output,cache:spec.cache});section.append(state,price);
 }
 section.append(help('Google · APIPod 使用上游隐式缓存，不请求 Claude 的 5 分钟或 1 小时缓存时长。实际扣费以 APIPod 账单为准。'));
 form.before(section);
 const row=document.createElement('section');row.id='google-effort-section';
 const label=document.createElement('label');label.className='name-field';label.append(uiText(document.createElement('span'),'思考强度'));
 const select=document.createElement('select');select.id='google-effort';label.append(select);row.append(label,help('思考强度按模型分别保存，从下一条消息生效。Google 模型不支持关闭思考；聊天工具栏会打开这里的设置，不切换 Claude 深度思考。'));
 $('#save-model').before(row);
 const draft=createGoogleEffortDraft(profile);let lastModel='';
 function paint(){
  section.hidden=row.hidden=connection.value!=='google';if(section.hidden)return;
  for(const {node,spec} of states)uiTextDyn(node,()=>t('{model} · {state}',{model:spec.name,state:t(profile.googleConfigured?.[spec.key]?'已配置':'尚未配置')}));
  const spec=models[model.value];row.hidden=!spec;if(!spec)return;
  if(lastModel!==model.value||!select.options.length){lastModel=model.value;select.replaceChildren(...spec.efforts.map(value=>uiText(new Option('',value),{low:'轻量 · low',medium:'标准 · medium',high:'深入 · high',xhigh:'更深入 · xhigh'}[value])));select.value=draft.get(model.value);}
 }
 select.onchange=()=>draft.set(model.value,select.value);
 connection.addEventListener('change',paint);model.addEventListener('change',paint);new MutationObserver(paint).observe(model,{childList:true});
 document.addEventListener('roche-settings',event=>{if(event.detail==='model'){draft.reset();lastModel='';paint();}});
 paint();return()=>draft.patch(connection.value,model.value);
}
