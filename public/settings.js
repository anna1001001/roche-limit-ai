import './i18n-settings.js';
import {t,uiText,uiAttr,uiTextDyn,getLanguage} from './i18n.js';
import {openaiSettings} from './openai-settings.js';
import {googleSettings} from './google-settings.js';
import {uploadLimits} from './upload-limits.js';
import { cropAvatar } from './avatar-crop.js';
import {taskSettingsForm} from './task-settings.js?v=context-20261020';
import {initLookSettings,initLookDirectory,initPersonaFaces} from './look-settings.js?v=look-1';
import {lineIconNode} from './look.js?v=look-1';
const $ = selector => document.querySelector(selector);
export const profile = { userName: '我', companionName: 'Claude', userAvatar: '', companionAvatar: '', model: '', revision: -1 };
let getToken = () => '', onChange = () => {}, draft = {}, loadedModels = false, loadingModels = false;

export function avatar(person, className = '', identity) {
  const node = document.createElement('span'); node.className = className;
  fillAvatar(node, identity ? identity.avatar : profile[`${person}Avatar`], identity ? identity.name : profile[`${person}Name`]);
  return node;
}
function fillAvatar(node, source, name) {
  node.replaceChildren();
  if (source) { const image = document.createElement('img'); image.src = source; image.alt = ''; node.append(image); }
  else node.textContent = Array.from(name || '?')[0];
}
export function paintProfiles() {
  document.querySelectorAll('.home-content h1,.nav-caption').forEach(node => node.textContent = profile.homeTitle || 'Home，sweet home💗');
  for (const person of ['user', 'companion']) {
    document.querySelectorAll(`.${person}-name`).forEach(node => node.textContent = profile[`${person}Name`]);
    document.querySelectorAll(`.${person}-avatar`).forEach(node => fillAvatar(node, profile[`${person}Avatar`], profile[`${person}Name`]));
  }
  uiAttr($('#message-input'),'placeholder','发消息给 {name}…',{name:profile.companionName});
  uiAttr($('#message-input'),'aria-label','发消息给 {name}',{name:profile.companionName});
  uiText($('#empty-state h2'),'你好，{name}。',{name:profile.companionName});
  const connectionName={api:'Claude API',subscription:'Claude 订阅',apipod:'APIPod Claude',openai:'OpenAI GPT',google:'Google · APIPod'};
  uiTextDyn($('#model-name'),()=>(profile.model || t('尚未配置'))+' · '+t(connectionName[profile.connection]||'未知连接'));
}
function paintApipodKey(){
  const section=$('#apipod-key-section');if(!section)return;
  section.hidden=$('#connection-select').value!=='apipod';
  // The key can only be saved on this computer (the server refuses other devices), so elsewhere only the state shows.
  const keyHere=['127.0.0.1','localhost','[::1]'].includes(location.hostname);section.querySelector('#apipod-key-form').hidden=!keyHere;section.querySelector('#apipod-key-form+.settings-help').hidden=!keyHere;
  uiTextDyn($('#apipod-key-state'),()=>[t(profile.apipodConfigured?'本机已配置 Key；不会显示或回传密钥。':'尚未配置 Key。'),keyHere?'':t('需要填写或更换时，请在运行 Roche 的电脑上打开设置。')].filter(Boolean).join(getLanguage()==='en'?' ':''));
}
async function api(url, options) {
  const response = await fetch(url, options), data = await response.json();
  if (!response.ok) throw new Error(data.error || '暂时无法保存，请重试。');
  return data;
}
async function save(patch) {
  const settings = await api('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': getToken() }, body: JSON.stringify(patch) });
  Object.assign(profile, settings); paintProfiles(); onChange();
}
export async function syncSettings(status) {
  if (profile.revision === status.settingsRevision) return false;
  Object.assign(profile, await api('/api/settings')); paintProfiles(); return true;
}
function editProfiles() {
  draft = { userAvatar: profile.userAvatar, companionAvatar: profile.companionAvatar };
  for (const person of ['user', 'companion']) {
    $(`#${person}-name-input`).value = profile[`${person}Name`];
    fillAvatar($(`#${person}-avatar-preview`), draft[`${person}Avatar`], profile[`${person}Name`]);
  }
  uiText($('#profile-status'),'');
}
function showTab(name) {
  $('#settings-dialog').classList.remove('settings-directory-open');
  uiTextDyn($('#settings-title'),()=>matchMedia('(max-width:680px)').matches?document.querySelector(`[data-settings-tab="${name}"]`).textContent:t('设置'));
  for (const tab of document.querySelectorAll('[data-settings-tab]')) {
    const selected = tab.dataset.settingsTab === name;
    tab.setAttribute('aria-selected', selected); tab.tabIndex = selected ? 0 : -1;
    $(`#${tab.dataset.settingsTab}-panel`).hidden = !selected;
  }
  if (name === 'model' && !loadedModels) loadModels();
  document.dispatchEvent(new CustomEvent('roche-settings',{ detail:name }));
}
function showDirectory(){const dialog=$('#settings-dialog');dialog.classList.add('settings-directory-open');uiText($('#settings-title'),'设置');dialog.scrollTop=0;}
export function openSettings(name) {
  $('#connection-select').value=profile.connection||'api';loadedModels=false;
  paintApipodKey();
  editProfiles();showTab(name||'appearance');if(!name&&matchMedia('(max-width:680px)').matches)showDirectory();$('#settings-dialog').showModal();
  if (loadedModels && [...$('#model-select').options].some(option => option.value === profile.model)) $('#model-select').value = profile.model;
  if (!loadingModels) uiText($('#model-status'),'');
}
async function loadModels() {
  if (loadingModels) return;
  loadingModels = true;$('#connection-select').disabled=true;
  const select = $('#model-select'); select.disabled = true; $('#save-model').disabled = true;
  $('#reload-models').disabled = true; uiText($('#model-status'),'正在读取账户可用的模型…');
  try {
    const data = await api('/api/models?connection='+$('#connection-select').value); select.replaceChildren();
    if (!data.models.length) throw new Error('当前账户没有返回可用模型。');
    for (const model of data.models) { const option = document.createElement('option'); option.value = model.id; uiTextDyn(option,()=>`${model.name.replace(/ · 订阅$/, ' · '+t('订阅'))} · ${model.id}`); select.append(option); }
    if (data.models.some(model => model.id === profile.model)) select.value = profile.model;
    else if(['openai','google'].includes($('#connection-select').value))select.value=data.models[0].id;
    else { const option = document.createElement('option'); option.value = ''; uiText(option,'请选择可用模型'); select.prepend(option); select.value = ''; }
    loadedModels = true; select.disabled = false; $('#save-model').disabled = false; uiText($('#model-status'),'');
  } catch (error) { uiText($('#model-status'),error.message); select.replaceChildren(uiText(new Option('', ''),'模型列表读取失败')); }
  finally { loadingModels = false; $('#reload-models').disabled = false;$('#connection-select').disabled=false; }
}
export async function readAvatar(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('请选择 JPG、PNG 或 WebP 图片。');
  if (file.size > uploadLimits.imageFileBytes) throw new Error('请选择小于 80 MB 的图片。');
  const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(file); });
  const image = new Image(); image.src = data;
  try { await image.decode(); } catch { throw new Error('无法读取这张图片，请换一张。'); }
  return cropAvatar(image);
}
export function configureSettings(options) {
  taskSettingsForm({api,save,getToken:()=>getToken(),getConversation:()=>options.getConversation?.()||''});
  getToken = options.getToken; onChange = options.onChange;
  const connectionLabel=document.createElement('label');connectionLabel.className='name-field';connectionLabel.append(uiText(document.createElement('span'),'连接方式'));const connectionSelect=document.createElement('select');connectionSelect.id='connection-select';for(const [source,value] of [['Claude 订阅 · 使用 Claude 额度','subscription'],['Claude API · 按量计费','api'],['APIPod Claude · 按量计费','apipod'],['OpenAI GPT · API 额度','openai'],['Google · APIPod','google']])connectionSelect.append(uiText(new Option('',value),source));connectionLabel.append(connectionSelect);$('#model-form').prepend(connectionLabel);connectionSelect.onchange=()=>{loadedModels=false;paintApipodKey();loadModels();};
  const keySection=document.createElement('section');keySection.id='apipod-key-section';keySection.className='settings-section';keySection.hidden=true;
  keySection.innerHTML='<h3>APIPod Key</h3><p id="apipod-key-state" class="settings-help"></p><form id="apipod-key-form"><label class="name-field"><span data-i18n="在这台电脑上粘贴 Key">在这台电脑上粘贴 Key</span><input id="apipod-key-input" type="password" autocomplete="new-password" maxlength="512" required></label><button class="primary-button" type="submit" data-i18n="测试并保存 Key">测试并保存 Key</button><p id="apipod-key-message" class="save-status" role="status"></p></form><p class="settings-help" data-i18n="会用 Opus 4.6 Claude Max 发送一次不含聊天或记忆内容的短测试请求。Key 仅保存在本机，不显示在设置或用量记录中；手机端不能录入。">会用 Opus 4.6 Claude Max 发送一次不含聊天或记忆内容的短测试请求。Key 仅保存在本机，不显示在设置或用量记录中；手机端不能录入。</p>';
  $('#model-form').before(keySection);
  $('#apipod-key-form').addEventListener('submit',async event=>{
    event.preventDefault();const button=$('#apipod-key-form button'),input=$('#apipod-key-input');button.disabled=true;uiText($('#apipod-key-message'),'正在验证 Opus 4.6 Claude Max 渠道…');
    try{await api('/api/apipod/key',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':getToken()},body:JSON.stringify({key:input.value})});input.value='';profile.apipodConfigured=true;paintApipodKey();uiText($('#apipod-key-message'),'已验证并保存。现在可以选择 APIPod 模型。');loadedModels=false;await loadModels();}
    catch(error){uiText($('#apipod-key-message'),error.message);}
    finally{button.disabled=false;}
  });
  const directory=document.createElement('nav');directory.className='settings-directory';uiAttr(directory,'aria-label','设置目录');
  const descriptions={speech:'音色、朗读参数与语音用量',appearance:'深浅、配色与侧栏标题',profiles:'昵称与头像',model:'模型与 Claude 订阅账号',persona:'五种相处方式与基础设定',behavior:'时间戳、主动消息与通知',usage:'费用、订阅额度与使用次数',mobile:'手机连接、证书与配对'};
  for(const tab of document.querySelectorAll('[data-settings-tab]')){const b=document.createElement('button');b.type='button';b.dataset.settingsKey=tab.dataset.settingsTab;const title=document.createElement('strong'),sub=document.createElement('small'),arrow=document.createElement('span');uiTextDyn(title,()=>tab.textContent);uiText(sub,descriptions[tab.dataset.settingsTab]||'');uiText(arrow,'›');arrow.setAttribute('aria-hidden','true');b.append(title,sub,arrow);b.onclick=()=>{showTab(tab.dataset.settingsTab);$('#settings-dialog').scrollTop=0;};directory.append(b);}
  $('.settings-tabs').before(directory);
  initPersonaFaces();
  initLookDirectory({lineIconNode,openTab:(name,focus)=>{showTab(name);$('#settings-dialog').scrollTop=0;if(!focus)return;
    // The section may be built after the tab opens; bring it into view once it exists.
    let tries=0;const reveal=()=>{const target=$(focus);if(target&&target.childElementCount)target.scrollIntoView({block:'start'});else if(++tries<40)setTimeout(reveal,100);};reveal();}});
  const back=document.createElement('button');back.type='button';back.className='text-button settings-back';uiText(back,'设置');uiAttr(back,'aria-label','返回设置目录');back.onclick=showDirectory;$('#settings-title').before(back);
  $('#settings-dialog').addEventListener('roche-back',e=>{if(matchMedia('(max-width:680px)').matches&&!$('#settings-dialog').classList.contains('settings-directory-open')){e.preventDefault();showDirectory();}});
  matchMedia('(max-width:680px)').addEventListener('change',()=>{if($('#settings-dialog').open){const current=document.querySelector('[data-settings-tab][aria-selected=true]');showTab(current?.dataset.settingsTab||'appearance');}});
  document.querySelectorAll('.settings-trigger').forEach(button => button.addEventListener('click', () => openSettings()));
  $('#close-settings').addEventListener('click', () => $('#settings-dialog').close());
  document.querySelectorAll('[data-settings-tab]').forEach(button => {
    button.addEventListener('click', () => showTab(button.dataset.settingsTab));
    button.addEventListener('keydown', event => {
      const tabs = [...document.querySelectorAll('[data-settings-tab]')]; let index = tabs.indexOf(button);
      if (event.key === 'ArrowRight') index = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') index = (index + tabs.length - 1) % tabs.length;
      else return;
      event.preventDefault(); showTab(tabs[index].dataset.settingsTab); tabs[index].focus();
    });
  });
  initLookSettings();
  document.querySelectorAll('.upload-avatar').forEach(button => button.addEventListener('click', () => $(`#${button.dataset.person}-avatar-file`).click()));
  for (const person of ['user', 'companion']) {
    $(`#${person}-avatar-file`).addEventListener('change', async event => {
      const file = event.target.files[0]; if (!file) return;
      $('#save-profiles').disabled = true;
      try {
        const cropped = await readAvatar(file);
        if (cropped) {
          draft[`${person}Avatar`] = cropped;
          fillAvatar($(`#${person}-avatar-preview`), cropped, $(`#${person}-name-input`).value);
          uiText($('#profile-status'),'裁剪已确认，保存后生效。');
        } else uiText($('#profile-status'),'已取消裁剪，头像未改变。');
      }
      catch (error) { uiText($('#profile-status'),error.message); }
      finally { $('#save-profiles').disabled = false; event.target.value = ''; }
    });
  }
  document.querySelectorAll('.remove-avatar').forEach(button => button.addEventListener('click', () => {
    const person = button.dataset.person; draft[`${person}Avatar`] = ''; fillAvatar($(`#${person}-avatar-preview`), '', $(`#${person}-name-input`).value);
  }));
  $('#profile-form').addEventListener('submit', async event => {
    event.preventDefault(); $('#save-profiles').disabled = true;
    try { await save({ ...draft, userName: $('#user-name-input').value, companionName: $('#companion-name-input').value }); uiText($('#profile-status'),'已保存'); }
    catch (error) { uiText($('#profile-status'),error.message); }
    finally { $('#save-profiles').disabled = false; }
  });
  $('#reload-models').addEventListener('click', loadModels);
  const openaiPatch=openaiSettings({api,profile,getToken:()=>getToken(),reload:loadModels}),googlePatch=googleSettings({profile});
  $('#model-form').addEventListener('submit', async event => {
    event.preventDefault(); $('#save-model').disabled = true;
    try { await save({ connection:$('#connection-select').value,model: $('#model-select').value,...openaiPatch(),...googlePatch() }); uiText($('#model-status'),'连接和模型已保存，从下一条消息生效。'); }
    catch (error) { uiText($('#model-status'),error.message); }
    finally { $('#save-model').disabled = false; }
  });
}
