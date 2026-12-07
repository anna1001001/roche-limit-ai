import './i18n-settings.js';
import {t,uiText,uiTextDyn,uiAttrDyn,uiLocale,getLanguage} from './i18n.js';
const make=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)(typeof text==='function'?uiTextDyn(n,text):uiText(n,text));return n;};
const localTime=value=>new Intl.DateTimeFormat(uiLocale(),{timeZone:'Australia/Sydney',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value));
const count=value=>Number.isFinite(value)?value.toLocaleString(uiLocale()):'—';
const purposeName=value=>t(value?.startsWith('memory:')?'记忆整理':({'translation:thinking':'摘要翻译',chat:'聊天',writing:'随笔与纸条',review:'回顾',phone:'电话',wechat:'微信','wechat:tool':'微信工具',proactive:'主动留言'}[value]||'其他任务'));
const accountName=account=>account.label?t(account.label):t('订阅 {id}',{id:account.id});
const sentences=parts=>parts.filter(Boolean).join(getLanguage()==='en'?' ':'');

function accountCard(account,active){
 const selected=account.id===active;
 const card=make('section','subscription-quota usage-surface subscription-account'+(selected?' is-current':''));
 card.dataset.account=account.id;
 const heading=make('div','subscription-account-heading');
 const badge=selected?'当前使用':account.health?.requiresLogin?'待登录':account.health?.state==='unknown'?'状态待确认':'备用';
 heading.append(make('h4','',()=>accountName(account)),make('span','subscription-account-badge',badge));
 card.append(heading);
 return card;
}

export function initSubscriptionSelector(section,api){
 const refresh=section.querySelector('button'),group=section.querySelector('.subscription-accounts'),feedback=section.querySelector('[role="status"]');
 let view=null,busy=false;
 function paint(){
  group.replaceChildren();
  for(const account of view?.accounts||[]){
   const card=accountCard(account,view.active),button=make('button','text-button subscription-switch');
   button.type='button';
   uiText(button,account.id===view.active?'正在使用 订阅 {id}':'切换至 订阅 {id}',{id:account.id});
   button.disabled=Boolean(busy||view.busy||view.switching||account.id===view.active||account.health?.requiresLogin||account.health?.state==='unknown');
   button.onclick=()=>switchAccount(account.id);
   card.append(button);group.append(card);
  }
  refresh.disabled=busy;
 }
 async function switchAccount(accountId){
  if(busy)return;
  busy=true;paint();uiText(feedback,'正在切换…');
  try{
   view=await api('/api/subscription-accounts',{accountId,revision:view.revision});
   window.dispatchEvent(new Event('roche-subscription-account-changed'));
   uiText(feedback,'已切换至 订阅 {id}，后续 Claude 订阅请求使用此账号。',{id:accountId});
  }catch(error){uiText(feedback,error.message);}
  finally{busy=false;paint();}
 }
 async function load(){
  if(busy)return;
  busy=true;paint();uiText(feedback,'正在读取…');
  try{
   view=await api('/api/subscription-accounts');
   uiText(feedback,view.busy||view.switching?'当前订阅正在使用中，请结束后刷新再切换。':'');
  }catch{view=null;uiText(feedback,'账号状态暂时无法读取，请刷新后切换。');}
  finally{busy=false;paint();}
 }
 refresh.onclick=load;
 return load;
}

export function renderSubscriptionAccounts(panel,{quota,subscription}){
 const accounts=quota?.accounts?.length?quota.accounts:[{id:'A',label:'订阅 A',...quota},{id:'B',label:'订阅 B',error:'暂时无法读取账号信息。'}];
 const current=quota?.active??(quota?.accounts||!quota?null:'A');
 const group=make('div','subscription-accounts');
 for(const account of accounts){
  const card=accountCard(account,current);
  const windows=account.windows||[];
  for(const w of windows){
   const row=make('div','quota-window'),title=make('div','quota-label');title.append(make('span','',()=>t('{label} · 已用',{label:t(w.label)})),make('strong','',w.used.toFixed(0)+'%'));
   const bar=make('progress');bar.max=100;bar.value=w.used;uiAttrDyn(bar,'aria-label',()=>t('{account} {label}已用 {used}%',{account:accountName(account),label:t(w.label),used:w.used}));if(w.used>=80)bar.classList.add('quota-warning');if(w.used>=95)bar.classList.add('quota-critical');
   row.append(title,bar,make('p','settings-help',()=>w.resetsAt?t(Date.parse(w.resetsAt)<=Date.now()?'重置时间已到，等待刷新 · {time}':'重置于 {time}',{time:localTime(w.resetsAt)}):t('官方未提供重置时间')));card.append(row);
  }
  if(account.error)card.append(make('p','settings-help subscription-account-error',()=>sentences([account.stale?t('这是上次成功读取的额度。'):'',t(account.error)])));
  else if(!windows.length)card.append(make('p','settings-help','暂时没有可显示的额度数据。'));
  if(account.updatedAt)card.append(make('p','subscription-updated',()=>t('额度更新于 {time}',{time:localTime(account.updatedAt)})));
  const stats=subscription?.accounts?.find(s=>s.id===account.id);
  if(stats){
   const dl=make('dl','subscription-account-totals');
   for(const [label,value] of [['本月 Roche 调用',stats.calls],['处理的输入 Token',stats.inputTokens+stats.cacheReadInputTokens+stats.cacheCreationInputTokens],['输出 Token',stats.outputTokens]])dl.append(make('dt','',label),make('dd','',()=>count(value)));
   card.append(dl);
   const details=make('details','subscription-account-breakdown');details.append(make('summary','','查看任务与缓存明细'));
   for(const [purpose,n] of Object.entries(stats.purposes||{}))details.append(make('p','settings-help',()=>t('{purpose} · {count} 次',{purpose:purposeName(purpose),count:count(n)})));
   details.append(make('p','settings-help',()=>sentences([t('缓存读取 {read} · 缓存写入 {write} Token。',{read:count(stats.cacheReadInputTokens),write:count(stats.cacheCreationInputTokens)}),stats.unreported?t('{count} 次未返回完整用量。',{count:count(stats.unreported)}):'',t('这些是 Roche 的处理量，不是额外账单。')])));card.append(details);
  }
  group.append(card);
 }
 panel.append(group);
 if(accounts.some(a=>a.windows?.some(w=>w.id==='seven_day_fable')))panel.append(make('p','settings-help','Fable 显示其专属额度的已用比例；它也受全模型周额度约束，两栏不能相加。实际可用范围以官方账号权益为准。'));
 const observation=make('section','usage-surface subscription-observation'),heading=make('div','subscription-account-heading');heading.append(make('h4','','用量观察'),make('span','subscription-account-badge','积累样本中'));observation.append(heading);
 const stats=subscription?.accounts||[],calls=stats.reduce((n,a)=>n+a.calls,0),reported=stats.reduce((n,a)=>n+a.quotaReported,0);
 observation.append(make('p','settings-help',()=>subscription?t('本月记录 {calls} 次订阅调用，其中 {reported} 次收到额度百分比反馈。',{calls:count(calls),reported:count(reported)}):t('暂时无法读取用量记录。')),make('p','settings-help',subscription?.observation?.explanation||'正在记录正常使用的额度反馈，暂时不能判断节省比例。'));
 const details=make('details','subscription-account-breakdown');details.append(make('summary','','最近的观察记录'));
 for(const r of subscription?.observation?.recent||[]){const row=make('div','subscription-observation-row'),five=r.windows?.five_hour;row.append(make('span','',()=>t('{time} · 订阅 {id} · {purpose}',{time:localTime(r.at),id:r.accountId,purpose:purposeName(r.purpose)})),make('span','settings-help',()=>(five?t('账号五小时已用 {used}%',{used:five.usedPercent.toFixed(1)}):t('本次未提供五小时额度百分比'))+(r.success?'':' · '+t('请求未完成'))));details.append(row);}
 details.append(make('p','settings-help','当前连接入口：roche。账号额度包含其他客户端；不同账号、模型、任务及重置时段分开看。'));observation.append(details);panel.append(observation);
}
