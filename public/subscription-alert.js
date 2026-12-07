import './i18n-settings.js';
import {t,uiText,uiTextDyn,getLanguage} from './i18n.js';
export function subscriptionAlertView(health){
 if(!health?.active||!health.requiresLogin)return {visible:false};
 const label=health.accountLabel||'Claude 订阅';
 return {visible:true,title:t('{account}需要重新登录',{account:t(label)}),description:[health.writingEnabled?'自动随笔、小纸条和其他订阅任务目前无法完成。':'这条订阅线路暂时无法完成聊天和后台任务。',health.accountId?'请在设置的模型页选择该账号，或切换到另一个已登录的订阅。重新授权时需选择 Roche 对应账号。':'请在电脑上为 Roche 对应的订阅账号重新授权。'].map(source=>t(source)).join(getLanguage()==='en'?' ':'')};
}
export function initSubscriptionAlert({onChange=()=>{},request=fetch}={}){
 const banner=document.querySelector('#subscription-alert'),settings=document.querySelector('#subscription-settings-warning');
 const title=banner.querySelector('[data-auth-title]'),description=banner.querySelector('[data-auth-description]'),button=banner.querySelector('[data-auth-check]'),feedback=banner.querySelector('[data-auth-feedback]');
 let visible=false,height=-1,checking=null;
 function size(){const next=banner.hidden?0:Math.ceil(banner.getBoundingClientRect().height);if(next===height)return;height=next;document.documentElement.style.setProperty('--subscription-alert-height',height+'px');window.dispatchEvent(new Event('roche-subscription-alert-resize'));}
 function update(health){
  if(!health)return;
  // A failed status read is not evidence that login has recovered.
  if(health.active&&health.state==='unknown'&&visible)return;
  const view=subscriptionAlertView(health);
  if(view.visible){uiTextDyn(title,()=>subscriptionAlertView(health).title);uiTextDyn(description,()=>subscriptionAlertView(health).description);}
  banner.hidden=!view.visible;
  if(settings){settings.hidden=!view.visible;if(view.visible)uiTextDyn(settings,()=>{const current=subscriptionAlertView(health);return current.title+(getLanguage()==='en'?'. ':'。')+current.description;});}
  if(visible!==view.visible){visible=view.visible;uiText(feedback,'');onChange(visible);}
  size();
 }
 async function check(manual=false){
  if(checking)return checking;
  checking=(async()=>{try{
   if(manual){button.disabled=true;uiText(button,'正在检查…');uiText(feedback,'');}
   const response=await request('/api/subscription-health'+(manual?'?refresh=1':''),{signal:AbortSignal.timeout(6000)});if(!response.ok)throw Error('check');const health=await response.json();update(health);
   if(manual&&visible)uiTextDyn(feedback,()=>health.state==='unknown'?t('暂时无法确认登录状态，请稍后再检查。'):t('还没有检测到有效的新授权，请先完成电脑上的登录。'));
  }catch{if(manual)uiText(feedback,'暂时无法检查，请确认电脑上的 Roche 正在运行。');}
  finally{if(manual){button.disabled=false;uiText(button,'我已登录，重新检查');}checking=null;}})();return checking;
 }
 button.onclick=()=>check(true);banner.querySelector('details').addEventListener('toggle',size);
 const observer=new ResizeObserver(size);observer.observe(banner);
 const timer=setInterval(()=>{if(!document.hidden)check();},30000);
 const resume=()=>{if(!document.hidden)check();};document.addEventListener('visibilitychange',resume);check();
 const accountChanged=()=>check(true);window.addEventListener('roche-subscription-account-changed',accountChanged);
 return {update,check,close(){clearInterval(timer);observer.disconnect();document.removeEventListener('visibilitychange',resume);window.removeEventListener('roche-subscription-account-changed',accountChanged);}};
}
