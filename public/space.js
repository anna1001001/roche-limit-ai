import {t,uiText,uiAttr,uiMarkup,uiLocale} from './i18n.js';
import {sys,liveNode,spaceText,spaceAttr,spaceContent} from './i18n-space.js';
import {uploadLimits} from './upload-limits.js';
import {openCallHistory} from './call-history.js';
import {renderSpeechUsage,openPhonograph} from './speech.js';
import {initSubscriptionSelector,renderSubscriptionAccounts} from './subscription-usage.js';
import {openMemory} from './memory-ui.js?v=navigation-20261028';
import {markFeatureSeen,setMemoryUpdates,unreadMemory,markMemorySeen} from './updates.js';
import {prepareImage} from './images.js';
import {anniversaryLabel} from './date-utils.js';
import {openJournal} from './journal.js?v=delivery-20261027-2';
import {openStatistics} from './statistics.js';
import {openPlotThreads,closePlotThreads} from './plot-threads.js';
import {lineIcon} from './look.js?v=look-1';
import {decoratePhonograph} from './look-phono.js?v=look-5';
import {storyPicker,storySelection,storySourceLabel} from './story-scope.js';
const $ = s => document.querySelector(s);
const make = (tag,cls,text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const paths = {
  'plot-threads':'<circle cx="6" cy="7" r="2.5"/><path d="M12 7h8M12 12h5M4 16l2 2 4-4M12 18h8"/>',
  calls:'<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 11h5M8 15h8"/>',
  phonograph:'<rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 14v-4l10-7v9L7 8m6 9h5"/><circle cx="7" cy="18" r="1"/>',
  statistics:'<path d="M4 20h16M6 16v-5m6 5V4m6 12V8"/>',
  tools:'<path d="M3 10 12 3l9 7v11H3Z M8 21v-8h8v8"/>',
  activity:'<path d="M5 4h14v16H5zM8 8h8M8 12h5M8 16h7"/>',
  memory:'<rect x="5" y="7" width="16" height="14" rx="3"/><path d="M3 16V5a2 2 0 0 1 2-2h12M9 12h8m-8 4h5"/>',
  notes:'<path d="M5 3h14v13l-5 5H5Z"/><path d="M14 21v-5h5M9 8h6m-6 4h6"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 4h2m3 0h2m-7 4h2"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
// Calendar record kinds; each draws the LOOK line icon of the same name.
const calendarKinds = [['todo','待办'],['period','经期'],['sick','生病'],['sad','不开心'],['special','特殊']];
let owner = 'original', pendingDelete, photoDraft = '', notesArchived = false, notesTab = null, noteQuery = '', diaryMonth = '', photoIndex = 0;
const kindFor = name => ({notes:'note',album:'photo',anniversaries:'anniversary'})[name] || name;
let memoryDestination=null;
let options, feature, entries = [], memoryFilter = 'core', month = new Date(), selectedDate = localDate(new Date()), editing;
let spaceRun=0,artifactConversation='all',artifactStories=[];
function localDate(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
async function api(url,data) {
  const response = await fetch(url,data === undefined ? undefined : { method:'POST',headers:{ 'content-type':'application/json','x-csrf-token':options.getToken() },body:JSON.stringify(data) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || t('暂时无法完成。')); return result;
}
function report(error) { uiText($('#space-status'),error.message); }
export function initSpace(config) {
  options = config;
  setInterval(()=>{if(document.visibilityState==='visible'&&!$('#chat-list-view')?.hidden)refreshReviewCounter();},60000);
  const reminders=make('section','home-reminders');reminders.id='home-reminders';reminders.hidden=true;$('.home-grid').before(reminders);loadHomeReminders();
  const reading=make('dialog'); reading.id='reading-dialog'; reading.innerHTML='<div class="dialog-heading"><h2 id="reading-title"></h2><button id="close-reading" class="text-button"><span data-i18n="关闭">关闭</span></button></div><div id="reading-body"></div><div id="reading-actions"></div>'; document.body.append(reading); $('#close-reading').onclick=()=>reading.close();
  let swipeStart; reading.onpointerdown=e=>{swipeStart=e.clientX>28?e.clientX:undefined;};reading.onpointerup=e=>{if(feature==='album' && swipeStart!==undefined && Math.abs(e.clientX-swipeStart)>60)showPhoto(photoIndex+(e.clientX<swipeStart?1:-1));swipeStart=undefined;};
  reading.onkeydown=e=>{if(feature==='album' && ['ArrowLeft','ArrowRight'].includes(e.key))showPhoto(photoIndex+(e.key==='ArrowLeft'?-1:1));};
  for (const [feature,copy] of [['album','收藏喜欢的照片'],['wechat','发消息给 Claude']]) uiText($(`[data-feature="${feature}"].home-tile > span:last-child`),copy);
  const removal = make('dialog'); removal.id = 'delete-entry-dialog'; removal.setAttribute('aria-labelledby','delete-entry-title');
  removal.innerHTML = '<h2 id="delete-entry-title"><span data-i18n="删除这条内容？">删除这条内容？</span></h2><p id="delete-entry-preview" class="preserve"></p><p id="delete-entry-help" class="settings-help"><span data-i18n="删除后无法在 App 内恢复，修改记录也会移除。聊天中已写出的文字和独立保存的记忆不会随之删除。">删除后无法在 App 内恢复，修改记录也会移除。聊天中已写出的文字和独立保存的记忆不会随之删除。</span></p><p id="delete-entry-error" role="status"></p><div class="entry-delete-actions"><button id="cancel-entry-delete" class="text-button"><span data-i18n="取消">取消</span></button><button id="confirm-entry-delete" class="danger-button"><span data-i18n="确认删除">确认删除</span></button></div>';
  document.body.append(removal);
  $('#cancel-entry-delete').onclick = () => removal.close();
  $('#confirm-entry-delete').onclick = async () => { const b = $('#confirm-entry-delete'); b.disabled = true;
    try { await api('/api/entries/delete',{id:pendingDelete.id,revision:pendingDelete.revision}); removal.close(); $('#reading-dialog').close(); $('#note-reader').close(); $('#entry-editor').close(); await openSpace(feature); uiText($('#space-status'),pendingDelete.kind==='note'&&!pendingDelete.data.trashed?'已移入回收站，可恢复。':'已永久删除。'); }
    catch(e) { uiText($('#delete-entry-error'),e.message); } finally { b.disabled = false; }
  };
  for (const [name,title,subtitle] of [['plot-threads','待填坑','故事里，留着下一次的线索'],['calls','通话记录','每一次来电，都留在这里'],['memory','Memory','珍藏我们认可的记忆'],['notes','小纸条','留一句想说的话'],['phonograph','留声机','把喜欢的声音，再听一遍'],['calendar','日历','待办与身体记录'],['activity','Roche 日志','每次改变，都有来处'],['tools','工具房','看看这里能做些什么'],['statistics','统计','一起发生过的那些事']]) {
    const tile = make('button','home-tile'); tile.dataset.feature = name;
    tile.innerHTML = `<span class="tile-icon">${icon(name)}</span><strong>${uiMarkup(title)}</strong><span>${uiMarkup(subtitle)}</span>`;
    $('.home-grid').insertBefore(tile,$('.home-grid .settings-trigger'));
    const nav = make('button','nav-button'); nav.dataset.feature = name; nav.innerHTML = `${icon(name)}${uiMarkup(title)}`; $('.feature-nav').append(nav);
  }
  uiText($('[data-feature="diary"].home-tile > span:last-child'),'读他的第一人称随笔');
  const view = make('main','space-panel'); view.id = 'space-view'; view.hidden = true;
  view.innerHTML = `<header class="space-header"><button class="text-button" data-feature="home"><span data-i18n="‹ 主界面">‹ 主界面</span></button><h1 id="space-title"></h1><button id="space-add" class="primary-button"><span data-i18n="新建">新建</span></button></header><p id="space-intro" class="space-intro"></p><div id="space-toolbar"></div><p id="space-status" role="status"></p><div id="space-content"></div>`;
  $('.app-shell').append(view);

  const listView = make('main','chat-list-panel'); listView.id = 'chat-list-view'; listView.hidden = true;
  listView.innerHTML = `<header class="space-header"><button class="text-button" data-feature="home">‹ Home</button><h1><span data-i18n="聊天">聊天</span></h1></header><div id="conversation-list" class="conversation-list"></div><button id="new-conversation" class="new-conversation-row"><span data-i18n="＋ 开始一段新聊天">＋ 开始一段新聊天</span></button><p id="conversation-status" role="status"></p>`;
  $('.app-shell').append(listView);
  const trashButton = sys('button','text-button','最近删除'); trashButton.id = 'deleted-conversations'; $('#new-conversation').after(trashButton);
  trashButton.onclick = async () => {
    try {
      const {conversations} = await api('/api/conversations?deleted=1'); uiText($('#entry-title'),'最近删除的聊天'); $('#entry-fields').replaceChildren(); $('#entry-error').textContent = ''; $('#entry-save').hidden = true;
      if (!conversations.length) $('#entry-fields').append(sys('p','empty-copy','没有已删除的聊天。'));
      for (const c of conversations) { const row = make('div','restore-row'); row.append(make('span','',c.title)); const b = sys('button','text-button','恢复'); b.type = 'button'; b.onclick = async () => { b.disabled = true; try { await api('/api/conversations/manage',{id:c.id,action:'restore'}); $('#entry-editor').close(); await openChatList(); } catch(e) { uiText($('#entry-error'),e.message); b.disabled = false; } }; const purge=sys('button','text-button conversation-purge','彻底删除');purge.type='button';purge.onclick=async()=>{
        const confirmDialog=make('dialog','conversation-title-dialog'),heading=sys('h3','','彻底删除这段对话？'),description=sys('p','settings-help','“{title}”的聊天、专属记忆、统计和关联随笔、小纸条等内容将永久移除，无法在应用中恢复。费用记录会保留；已有独立备份不会被清除。',{title:c.title}),actions=make('div','conversation-title-actions'),cancel=sys('button','text-button','取消'),confirm=sys('button','text-button conversation-purge','确认彻底删除'),error=make('p','settings-help');
        cancel.type=confirm.type='button';cancel.onclick=()=>confirmDialog.close();confirm.onclick=async()=>{confirm.disabled=true;cancel.disabled=true;try{await api('/api/conversations/purge',{id:c.id,confirm:true});confirmDialog.close();row.remove();if(!$('#entry-fields').children.length)$('#entry-fields').append(sys('p','empty-copy','没有已删除的聊天。'));}catch(e){uiText(error,e.message);confirm.disabled=false;cancel.disabled=false;}};actions.append(cancel,confirm);confirmDialog.append(heading,description,error,actions);document.body.append(confirmDialog);confirmDialog.onclose=()=>confirmDialog.remove();confirmDialog.showModal();cancel.focus();
      };row.append(b,purge); $('#entry-fields').append(row); }
      $('#entry-editor').showModal();
    } catch(e) { uiText($('#conversation-status'),e.message); }
  };
  const editor = make('dialog'); editor.id = 'entry-editor'; editor.setAttribute('aria-labelledby','entry-title');
  editor.innerHTML = `<div class="dialog-heading"><h2 id="entry-title"></h2><button type="button" class="text-button" id="entry-close"><span data-i18n="取消">取消</span></button></div><form id="entry-form"><div id="entry-fields"></div><p id="entry-error" role="status"></p><button class="primary-button" type="submit" id="entry-save"><span data-i18n="保存">保存</span></button></form>`;
  document.body.append(editor);
  const reader = make('dialog'); reader.id = 'note-reader'; uiAttr(reader,'aria-label','放大阅读小纸条');
  reader.innerHTML = `<article id="note-paper" class="sticky"><button id="close-note-reader" aria-label="关闭纸条" data-i18n-aria-label="关闭纸条">×</button><span class="pin" aria-hidden="true"></span><p id="note-full-text" class="preserve"></p><small id="note-full-author"></small><div class="note-reader-actions"><button id="note-reader-pin" class="note-edit"><span data-i18n="置顶">置顶</span></button><button id="note-reader-versions" class="note-edit"><span data-i18n="修改记录">修改记录</span></button><button id="note-reader-edit" class="note-edit"><span data-i18n="编辑纸条">编辑纸条</span></button><button id="note-reader-delete" class="delete-entry-button"><span data-i18n="删除纸条">删除纸条</span></button></div></article>`;
  document.body.append(reader); $('#close-note-reader').onclick = () => reader.close();
  $('#entry-close').onclick = () => editor.close();
  $('#new-conversation').onclick = async () => {
    const button = $('#new-conversation'); button.disabled = true;
    try { const c = await api('/api/conversations',{}); await options.selectConversation(c.id); }
    catch (e) { uiText($('#conversation-status'),e.message); }
    finally { button.disabled = false; }
  };
  $('#entry-form').onsubmit = async event => { event.preventDefault(); await saveEntry(); };
  $('#space-add').onclick = () => edit(kindFor(feature));
  const tabs = $('.settings-tabs');
  for (const [name,title] of [['persona','相处设定'],['behavior','行为与通知'],['usage','用量']]) {
    tabs.insertAdjacentHTML('beforeend',`<button role="tab" id="${name}-tab" aria-selected="false" aria-controls="${name}-panel" data-settings-tab="${name}" tabindex="-1">${uiMarkup(title)}</button>`);
    const panel = make('div'); panel.id = `${name}-panel`; panel.setAttribute('role','tabpanel'); panel.setAttribute('aria-labelledby',`${name}-tab`); panel.hidden = true; $('.dialog-footer').before(panel);
  }
  $('#persona-panel').innerHTML='<form id="single-persona-form"><label class="name-field"><span data-i18n="小心心 Persona 的共用基础层">小心心 Persona 的共用基础层</span><textarea id="single-persona-input" rows="9" maxlength="8000"></textarea></label><p class="settings-help"><span data-i18n="新窗口默认不加载 Persona。只有你在聊天顶部点亮小心心、选择一个栏位后，这份基础层才会与所选栏位一起加入该窗口。昵称和头像仍在“彼此”修改。">新窗口默认不加载 Persona。只有你在聊天顶部点亮小心心、选择一个栏位后，这份基础层才会与所选栏位一起加入该窗口。昵称和头像仍在“彼此”修改。</span></p><button class="primary-button"><span data-i18n="保存基础层">保存基础层</span></button><p id="single-persona-status" role="status"></p></form>';
  $('#single-persona-form').onsubmit=async e=>{e.preventDefault();await saveSettings({persona:$('#single-persona-input').value},'single-persona-status');};
  $('#behavior-panel').innerHTML = `<form id="behavior-form"><label class="toggle-row"><span><strong><span data-i18n="时间戳">时间戳</span></strong><small><span data-i18n="让 Claude 看见每句话的发送时间">让 Claude 看见每句话的发送时间</span></small></span><input id="timestamps-toggle" type="checkbox" role="switch"></label><p class="settings-help"><span data-i18n="关闭后，新请求不附带聊天时间；界面上的时间照常显示。你在正文里写出的时间仍会被看见。">关闭后，新请求不附带聊天时间；界面上的时间照常显示。你在正文里写出的时间仍会被看见。</span></p><label class="toggle-row"><span><strong><span data-i18n="主动发消息">主动发消息</span></strong><small><span data-i18n="允许他偶尔在这里留一句话">允许他偶尔在这里留一句话</span></small></span><input id="proactive-toggle" type="checkbox" role="switch"></label><label class="name-field"><span data-i18n="主动留言发到">主动留言发到</span><select id="proactive-conversation"></select></label><p class="settings-help"><span data-i18n="本机后台需保持运行。每隔约 90–180 分钟判断，最多 4 次判断 / 天、2 条留言 / 天；22:00–09:00 安静时段（电脑当地时间）。判断也会消耗 token。关闭后停止新判断，并取消尚未投递的主动回复。暂不发送 iPhone 系统推送。">本机后台需保持运行。每隔约 90–180 分钟判断，最多 4 次判断 / 天、2 条留言 / 天；22:00–09:00 安静时段（电脑当地时间）。判断也会消耗 token。关闭后停止新判断，并取消尚未投递的主动回复。暂不发送 iPhone 系统推送。</span></p><button class="primary-button"><span data-i18n="保存相处设置">保存相处设置</span></button><p id="behavior-status" role="status"></p></form>`;
  const timestampRow=$('#timestamps-toggle').closest('label'),timestampHelp=timestampRow.nextElementSibling,timestampSection=make('section','settings-section'),timestampStatus=make('p','save-status');timestampStatus.id='timestamps-status';timestampStatus.setAttribute('role','status');
  uiText(timestampHelp,'默认关闭，只由你手动切换，拨动后立即保存，电脑和手机共用。Claude 不能修改此开关。关闭后不再向新请求附加消息时间；界面上的时间仍显示，你写在正文里的时间也仍可见。');
  timestampSection.append(timestampRow,timestampHelp,timestampStatus);$('#behavior-form').before(timestampSection);$('#timestamps-toggle').autocomplete='off';
  $('#timestamps-toggle').onchange=async()=>{const toggle=$('#timestamps-toggle'),before=Boolean(options.profile.timestamps),enabled=toggle.checked;toggle.disabled=true;uiText(timestampStatus,'正在保存…');try{Object.assign(options.profile,await api('/api/settings',{timestamps:enabled}));toggle.checked=Boolean(options.profile.timestamps);options.onSettingsSaved();uiText(timestampStatus,toggle.checked?'已由你手动开启':'已关闭，后续请求不附加消息时间');}catch(e){toggle.checked=before;uiText(timestampStatus,'未能保存：{error}',{error:e.message});}finally{toggle.disabled=false;}};
  uiText($('#behavior-form .primary-button'),'保存主动消息设置');
  $('#behavior-panel').insertAdjacentHTML('beforeend','<section class="notification-info"><strong><span data-i18n="iPhone 锁屏通知">iPhone 锁屏通知</span></strong><span class="status-label" id="push-environment"></span><p class="settings-help"><span data-i18n="主动留言已可用，系统推送尚未接通。部署 HTTPS 并接入推送服务后，按以下步骤开启：">主动留言已可用，系统推送尚未接通。部署 HTTPS 并接入推送服务后，按以下步骤开启：</span></p><ol><li><span data-i18n="用 Safari 打开 App，分享 → 添加到主屏幕。">用 Safari 打开 App，分享 → 添加到主屏幕。</span></li><li><span data-i18n="从主屏幕打开，在 App 中点击“开启通知”，并选择允许。">从主屏幕打开，在 App 中点击“开启通知”，并选择允许。</span></li><li><span data-i18n="在 iPhone 设置 → 通知 → Roche Limit 中开启锁定屏幕；专注模式也需允许。">在 iPhone 设置 → 通知 → Roche Limit 中开启锁定屏幕；专注模式也需允许。</span></li></ol><p class="settings-help"><span data-i18n="关闭主动留言开关会停止新留言；系统通知权限将独立设置。">关闭主动留言开关会停止新留言；系统通知权限将独立设置。</span></p></section>');
  uiText($('#push-environment'),location.protocol==='https:'?'当前为 HTTPS，推送服务待接入。':'当前为 Wi-Fi HTTP 测试，不能申请 iPhone 推送权限。');
  $('#usage-panel').innerHTML = `<div class="usage-heading"><h3><span data-i18n="本 App 的 API 用量">本 App 的 API 用量</span></h3><button type="button" id="usage-refresh" class="text-button"><span data-i18n="刷新">刷新</span></button></div><p class="settings-help"><span data-i18n="从本次升级开始记录。聊天、工具续接和主动判断均计入；以前的调用及其他 App 的消费不在这里。中断调用可能只有部分用量。">从本次升级开始记录。聊天、工具续接和主动判断均计入；以前的调用及其他 App 的消费不在这里。中断调用可能只有部分用量。</span></p><div id="usage-content"></div><p class="settings-help"><span data-i18n="美元金额根据 API 回传的 token 和已核实费率估算；部分中断调用可能不完整。实际账单请在 Anthropic Console 核对。">美元金额根据 API 回传的 token 和已核实费率估算；部分中断调用可能不完整。实际账单请在 Anthropic Console 核对。</span></p><a class="text-button" href="https://platform.claude.com/" target="_blank" rel="noopener noreferrer"><span data-i18n="打开 Anthropic Console ↗">打开 Anthropic Console ↗</span></a>`;
  document.addEventListener('roche-settings',event => loadSettings(event.detail));document.addEventListener('roche-open-memory',event=>{memoryDestination=typeof event.detail==='object'?event.detail:null;memoryFilter=event.detail;openSpace('memory');});
  $('#appearance-panel').insertAdjacentHTML('beforeend','<form id="home-title-form"><label class="name-field"><span data-i18n="侧栏标题">侧栏标题</span><input id="home-title-input" maxlength="60" required></label><button class="primary-button"><span data-i18n="保存侧栏标题">保存侧栏标题</span></button><p id="home-title-status" role="status"></p></form>');
  $('#home-title-form').onsubmit = async e => { e.preventDefault(); await saveSettings({homeTitle:$('#home-title-input').value},'home-title-status'); document.querySelectorAll('.home-content h1,.nav-caption').forEach(n => n.textContent = options.profile.homeTitle || 'Home，sweet home💗'); };
  $('#behavior-form').onsubmit = async e => { e.preventDefault(); await saveSettings({ proactive:$('#proactive-toggle').checked,proactiveConversation:$('#proactive-conversation').value },'behavior-status'); };
  $('#usage-refresh').onclick = () => loadUsage();
  loadSubscriptionSelector=initSubscriptionSelector($('#subscription-model-accounts'),api);
}
async function saveSettings(patch,status) {
  const button = $(`#${status}`).closest('form').querySelector('button'); button.disabled = true;
  try { Object.assign(options.profile,await api('/api/settings',patch)); options.onSettingsSaved(); uiText($(`#${status}`),'已保存'); }
  catch (e) { uiText($(`#${status}`),e.message); }
  finally { button.disabled = false; }
}
async function loadSettings(name) {
  if(name==='persona'){$('#single-persona-input').value=options.profile.persona||'';$('#single-persona-status').textContent='';}
  if (name === 'appearance') { $('#home-title-input').value = options.profile.homeTitle || 'Home，sweet home💗'; $('#home-title-status').textContent = ''; }
  if (name === 'behavior') {
    $('#timestamps-toggle').checked = Boolean(options.profile.timestamps);$('#timestamps-status').textContent='';$('#proactive-toggle').checked = options.profile.proactive; $('#behavior-status').textContent = '';
    const toggle=$('#timestamps-toggle');toggle.disabled=true;
    try { const current=await api('/api/settings');Object.assign(options.profile,current);toggle.checked=Boolean(current.timestamps);$('#proactive-toggle').checked=current.proactive;await loadConversations(); } catch (e) { uiText($('#behavior-status'),e.message); }finally{toggle.disabled=false;}
  }
  if (name === 'model') await loadSubscriptionSelector();
  if (name === 'usage') await loadUsage();
}
export function updateConversationBadge(id,mode){
 for(const row of document.querySelectorAll('.chat-list-row')){if(row.dataset.conversation!==id)continue;const badge=row.querySelector('.conversation-mode-badge');if(!badge)continue;const face=row.querySelector('.list-avatar');if(face){face.replaceChildren();const source=mode?.modeAvatar||options.profile.companionAvatar;if(source){const img=make('img');img.src=source;img.alt='';face.append(img);}else face.textContent=Array.from(row.querySelector('.conversation-list-heading strong')?.textContent||options.profile.companionName||'C')[0];}if(mode?.modeName){spaceContent(badge,mode.modeName);}else uiText(badge,'日常');badge.dataset.mode=mode?.modeId||'daily';spaceAttr(badge,'title',()=>t('当前相处方式：{name}',{name:mode?.modeName||t('日常')}));spaceAttr(badge,'aria-label',()=>badge.title);}
}
export async function loadConversations() {
  const { conversations } = await api('/api/conversations');options.conversationNames=Object.fromEntries(conversations.map(c=>[c.id,c.title]));
  for (const [id,selected] of [['proactive-conversation',options.profile.proactiveConversation || 'main']]) {
    const select = $(`#${id}`); select.replaceChildren(...conversations.map(c => new Option(c.title,c.id))); select.value = selected;
  }
  for(const c of conversations)updateConversationBadge(c.id,c);
  return conversations;
}
export async function openChatList() {
  $('#home-view').hidden = true; $('#chat-view').hidden = true; $('#space-view').hidden = true; $('#chat-list-view').hidden = false;
  $('#conversation-status').textContent = '';
  try {
    const conversations = await loadConversations(); const list = $('#conversation-list'); list.replaceChildren();
    // Pinned chats come first; each group keeps the most recent chat on top.
    const pinned=(options.profile.pinnedConversations||[]).filter(id=>conversations.some(c=>c.id===id));
    conversations.sort((a,b)=>Number(pinned.includes(b.id))-Number(pinned.includes(a.id)));
    for (const c of conversations) {
      const isPinned=pinned.includes(c.id);
      const row = make('button','chat-list-row');row.dataset.conversation=c.id; const avatar = make('span','list-avatar');
      const identity = {name:options.profile.companionName,avatar:c.modeAvatar||options.profile.companionAvatar};
      if (identity.avatar) { const img = make('img'); img.src = identity.avatar; img.alt = ''; avatar.append(img); }
      else { avatar.textContent = Array.from(c.title || identity.name || 'C')[0]; avatar.classList.toggle('hot',c===conversations[0]); }
      const copy = make('span','list-copy'); const heading=make('span','conversation-list-heading'),badge=c.modeName?make('span','conversation-mode-badge',c.modeName):sys('span','conversation-mode-badge','日常');badge.dataset.mode=c.modeId||'daily';spaceAttr(badge,'title',()=>t('当前相处方式：{name}',{name:c.modeName||t('日常')}));spaceAttr(badge,'aria-label',()=>badge.title);heading.append(make('strong','',c.title));if(isPinned){const mark=make('span','conversation-pinned');mark.setAttribute('role','img');uiAttr(mark,'aria-label','已置顶');mark.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 3 21 9.5l-2.5 1-3.5 3.5.5 4-1.5 1.5-4-4L5 20.5 3.5 19l5-5-4-4L6 8.5l4 .5L13.5 5.5Z"/></svg>';heading.append(mark);}heading.append(badge);copy.append(heading,(c.preview?make('span','',c.preview.replace(/<\|message_break\|>/g,' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/(^|\n)\s{0,3}#{1,6}\s+/g,' ').replace(/[*`_~]/g,'').replace(/\s+/g,' ').trim()):sys('span','','还没有消息')));
      row.append(avatar,copy,liveNode('small','list-date',()=>c.updated_at?new Date(c.updated_at).toLocaleDateString(uiLocale(),{month:'numeric',day:'numeric'}):t('新的')));
      const wrap = make('div','swipe-conversation'),remove = sys('button','swipe-delete','删除'),more = make('button','conversation-more','···'); uiAttr(more,'aria-label','会话操作：{title}',{title:c.title}); more.onclick = () => wrap.classList.toggle('revealed');
      let start,dragged = false,swipedAt = 0;
      row.onclick = () => { if (Date.now()-swipedAt < 450) return; if (wrap.classList.contains('revealed')) { wrap.classList.remove('revealed'); return; } options.selectConversation(c.id); };
      wrap.onpointerdown = e => { if (e.button !== 0 || e.target.closest('.swipe-delete,.conversation-pin,.conversation-rename,.conversation-more')) return; start = [e.clientX,e.clientY]; dragged = false; };
      wrap.onpointermove = e => { if (!start) return; const dx = e.clientX-start[0],dy = e.clientY-start[1]; if (Math.abs(dy)>18 && !dragged) { start = null; return; } if (Math.abs(dx)>20 && Math.abs(dx)>Math.abs(dy)) { dragged = true; wrap.setPointerCapture(e.pointerId); wrap.classList.toggle('revealed',dx<0); } };
      wrap.onpointerup = () => { if (dragged) swipedAt = Date.now(); start = null; }; wrap.onpointercancel = () => { start = null; };
      uiAttr(remove,'aria-label','删除聊天：{title}',{title:c.title}); remove.onclick = async () => { remove.disabled = true; try { const result = await api('/api/conversations/manage',{id:c.id,action:'delete'}); if (options.getConversation() === c.id) options.onConversationRemoved(result.fallback); await openChatList(); uiText($('#conversation-status'),'已删除，可从“最近删除”恢复。'); } catch(e) { uiText($('#conversation-status'),e.message); remove.disabled = false; } };
      const rename=sys('button','conversation-rename','重命名');rename.type='button';uiAttr(rename,'aria-label','重命名聊天：{title}',{title:c.title});
      rename.onclick=()=>{
        const dialog=make('dialog','conversation-title-dialog'),form=make('form'),label=sys('label','','对话名称'),input=make('input','name-field'),help=sys('p','settings-help','只修改显示名称，聊天和记忆仍属于同一段对话。'),error=make('p','settings-help'),actions=make('div','conversation-title-actions'),cancel=sys('button','text-button','取消'),save=sys('button','primary-button','保存');
        input.value=c.title;input.required=true;uiAttr(input,'aria-label','对话名称');label.append(input);cancel.type='button';save.type='submit';cancel.onclick=()=>dialog.close();actions.append(cancel,save);form.append(label,help,error,actions);dialog.append(form);document.body.append(dialog);dialog.onclose=()=>dialog.remove();
        form.onsubmit=async e=>{e.preventDefault();save.disabled=true;try{await api('/api/conversations/rename',{id:c.id,title:input.value});dialog.close();await openChatList();uiText($('#conversation-status'),'对话已重命名。');}catch(e){uiText(error,e.message);save.disabled=false;}};
        dialog.showModal();input.focus();input.select();
      };
      const pin=sys('button','conversation-pin',isPinned?'取消置顶':'置顶');pin.type='button';uiAttr(pin,'aria-label',isPinned?'取消置顶聊天：{title}':'置顶聊天：{title}',{title:c.title});
      pin.onclick=async()=>{pin.disabled=true;const next=isPinned?pinned.filter(id=>id!==c.id):[c.id,...pinned];try{Object.assign(options.profile,await api('/api/settings',{pinnedConversations:next}));await openChatList();uiText($('#conversation-status'),isPinned?'已取消置顶。':'已置顶。');}catch(e){uiText($('#conversation-status'),e.message);pin.disabled=false;}};
      wrap.append(remove,pin,rename,row,more); list.append(wrap);
    }
  } catch (e) { uiText($('#conversation-status'),e.message); }
}
let loadSubscriptionSelector;
let usageLoad=0;
async function loadUsage() {
  const request=++usageLoad;
  const panel=$('#usage-panel');panel.replaceChildren();panel.classList.add('usage-overview');
  const heading=make('div','usage-heading'),refresh=sys('button','text-button','刷新');refresh.type='button';refresh.onclick=loadUsage;
  heading.append(sys('span','usage-eyebrow','账户与花费'),refresh);panel.append(heading);
  const loading=sys('p','settings-help','正在读取…');panel.append(loading);refresh.disabled=true;
  const results=await Promise.allSettled([api('/api/usage'),api('/api/subscription-usage'),api('/api/subscription-quota?all=1')]);
  if(request!==usageLoad)return;
  loading.remove();refresh.disabled=false;
  const usage=results[0].status==='fulfilled'?results[0].value:null,subscription=results[1].status==='fulfilled'?results[1].value:null;
  const quota=results[2].status==='fulfilled'?results[2].value:null;
  const info=make('details','usage-details usage-notes');info.append(sys('summary','','数据与统计口径'));const infoBody=make('div','usage-detail-body');info.append(infoBody);infoBody.append(sys('p','settings-help','订阅额度由账户共享，包含官方 App、Claude Code 与 Roche；查询缓存 5 分钟，不调用模型。重置时间按墨尔本时区显示。'));
  const localTime=value=>new Intl.DateTimeFormat(uiLocale(),{timeZone:'Australia/Melbourne',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value));
  renderSubscriptionAccounts(panel,{quota,subscription});
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en',{timeZone:'Australia/Melbourne',year:'numeric',month:'2-digit'}).formatToParts(new Date()).map(p=>[p.type,p.value]));
  const month=usage?.budget.month||parts.year+'-'+parts.month;
  const monthOf=at=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en',{timeZone:'Australia/Melbourne',year:'numeric',month:'2-digit'}).formatToParts(new Date(at)).map(x=>[x.type,x.value]));return p.year+'-'+p.month;};
  const rows=subscription?.rows.filter(r=>monthOf(r.at)===month)||[],groups=usage?.groups.filter(g=>g.period==='month')||[];
  const money=n=>n>0&&n<.01?'<$0.01':'$'+n.toFixed(2);
  for(const [connection,name] of [['apipod','APIPod'],['api','Claude API'],['openai','OpenAI GPT'],['google','Google · APIPod']]){
   const spending=usage?.budget.spending?.[connection],card=make('section','usage-total');card.dataset.connection=connection;
   card.append(sys('p','usage-kicker','{name} 花费 · 本月估算',{name}),spending?make('div','usage-amount',money(spending.spent)):sys('div','usage-amount','暂时无法读取'));
   if(spending){card.append(sys('p','usage-budget','今日 {amount} · {calls} 次请求 · {month}',{amount:money(spending.today),calls:spending.calls,month}));
    if(spending.since&&monthOf(spending.since)>=month)card.append(liveNode('p','usage-budget',()=>t('从 {date} 起重新累计',{date:localTime(spending.since)})));
    if(spending.unknown)card.append(sys('p','usage-caveat','{count} 次用量不完整，估算可能偏低',{count:spending.unknown}));
   }
   panel.append(card);
  }
  if(usage){const b=usage.budget;infoBody.append(liveNode('p','settings-help',()=>t('API 月预算：{limit}；{policy}',{limit:b.limit?'$'+b.limit:t('不限'),policy:t(b.enforced?'启用预算限制。':'仅作参考，不限制使用。')})));
   if(b.billingUncertain)panel.append(sys('p','usage-caveat',b.enforced?'Google · APIPod 有费用待核实，后续按量计费请求暂停；订阅请求不受影响。':'Google · APIPod 有费用待核实，当前合计可能偏低。'));
   infoBody.append(sys('p','settings-help','本月完整账本：官方 API {api}，APIPod Claude {apipod}，OpenAI GPT {openai}，Google · APIPod {google}，合计 {total}。费用均为美元估算，并非账户余额。',{api:money(b.byConnection?.api||0),apipod:money(b.byConnection?.apipod||0),openai:money(b.byConnection?.openai||0),google:money(b.byConnection?.google||0),total:money(b.spent)}));
   if(b.spending?.api.since)infoBody.append(liveNode('p','settings-help',()=>t('官方 API 花费已从 {date} 重新累计；此前记录保留。月预算、后台开销与历史明细仍按完整账本统计。',{date:localTime(b.spending.api.since)})));
   if(b.warning&&b.enforced)panel.append(sys('p','usage-caveat',b.overBudget?'已达到费用预算，后续 API 调用暂停。':'接近费用预算。'));
  }
  infoBody.append(sys('p','settings-help','订阅单独计次数，不把理论估值算成额外账单。'));const voiceCard=document.createElement('section');panel.append(voiceCard);renderSpeechUsage(voiceCard);
  const counts=make('details','usage-details usage-counts');counts.append(sys('summary','','调用次数与后台开销'));const countsBody=make('div','usage-detail-body');counts.append(countsBody);
  const dl=make('dl'),sum=key=>groups.reduce((total,g)=>total+(g[key]||0),0),count=name=>rows.reduce((total,r)=>total+(r.webCalls||[]).filter(x=>x===name).length,0);
  for(const [label,value] of [['API 调用',usage?sum('calls'):null],['订阅请求',subscription?rows.length:null],['网页搜索',usage&&subscription?sum('searches')+count('web_search'):null],['网页读取',usage&&subscription?sum('fetches')+count('web_fetch'):null]])dl.append(sys('dt','',label),liveNode('dd','',()=>value===null?t('暂不可用'):t('{count} 次',{count:value.toLocaleString(uiLocale())})));
    if(usage?.memory)dl.append(sys('dt','','记忆整理'),sys('dd','','API {api} · 订阅 {subscription} 次',{api:usage.memory.apiCalls,subscription:usage.memory.subscriptionCalls}));
    if(usage?.budget.categories.memory)countsBody.append(sys('p','settings-help','其中记忆整理 API 费用 {amount}，已计入总费用。',{amount:money(usage.budget.categories.memory)}));
    if(usage?.budget.categories.writing)countsBody.append(sys('p','settings-help','其中写作邀请 API 费用 {amount}，已计入总费用。',{amount:money(usage.budget.categories.writing)}));
    countsBody.prepend(dl);
    if(usage?.budget.cache){
     const percent=value=>value==null?t('暂无数据'):(value*100).toFixed(1)+'%',tokens=value=>Number(value||0).toLocaleString()+' tokens';
     for(const [connection,name] of [['apipod','APIPod'],['api','Claude API'],['openai','OpenAI GPT'],['google','Google · APIPod']]){
      const cache=usage.budget.cache.byConnection?.[connection]||{hitRate:null,missRate:null,reportedCalls:0};
      if(connection==='google'){
       const section=make('section','usage-cache usage-surface');section.dataset.connection='google';const heading=make('div','usage-cache-heading');heading.append(sys('h4','','{name} · 隐式缓存',{name}),liveNode('strong','usage-cache-number',()=>percent(cache.hitRate)));section.append(heading,sys('p','usage-cache-caption','本月 · 上游报告 · {count} 次请求',{count:cache.reportedCalls}));
       if(cache.reportedCalls){const totals=make('dl');for(const [label,value,cost] of [['缓存输入',cache.hitTokens,cache.hitCost],['未缓存输入',cache.missTokens,cache.missCost]])totals.append(sys('dt','',label),liveNode('dd','',()=>tokens(value)+' · '+money(cost||0)));section.append(totals);}
       section.append(sys('p','settings-help',cache.reportedCalls?'按上游报告的缓存输入占总输入比例统计。Google 缓存由上游隐式管理，不请求 5 分钟或 1 小时 TTL；零命中仍可能是正常结果，不套用 Claude 的缓存写入或意外失效判断。':'尚无 Google · APIPod 缓存样本。正常使用后会显示上游报告的命中比例；不会为此额外调用模型。'));panel.append(section);continue;
      }
      const section=make('section','usage-cache usage-surface');section.dataset.connection=connection;const cacheHeading=make('div','usage-cache-heading');cacheHeading.append(sys('h4','','{name} 缓存命中率',{name}),liveNode('strong','usage-cache-number',()=>percent(cache.hitRate)));section.append(cacheHeading,sys('p','usage-cache-caption','本月 · 当前策略 · {count} 次请求',{count:cache.reportedCalls}));const cacheDetails=make('details','usage-details');cacheDetails.append(sys('summary','','{name} · 缓存明细与策略对比',{name}));const cacheBody=make('div','usage-detail-body usage-counts');cacheDetails.append(cacheBody);
      const bar=make('div','usage-cache-bar');spaceAttr(bar,'aria-label',()=>t('{name} 缓存命中率 {rate}',{name,rate:percent(cache.hitRate)}));
      const hit=make('span','usage-cache-hit'),miss=make('span','usage-cache-miss');hit.style.width=(cache.hitRate===null?0:cache.hitRate*100)+'%';miss.style.width=(cache.missRate===null?0:cache.missRate*100)+'%';bar.append(hit,miss);
      const cacheDl=make('dl');
      if(cache.reportedCalls)for(const [label,value] of [['API 样本',()=>t('{count} 次',{count:cache.reportedCalls.toLocaleString(uiLocale())})],['命中率',()=>percent(cache.hitRate)],['命中',()=>`${tokens(cache.hitTokens)} · ${money(cache.hitCost)}`],['未命中率',()=>percent(cache.missRate)],['未命中',()=>`${tokens(cache.missTokens)} · ${money(cache.missCost)}`]])cacheDl.append(sys('dt','',label),liveNode('dd','',value));
      for(const [key,label] of [['layered-v2','原策略基线'],['anchored-v3','固定历史起点 · 旧策略'],['stable-history-v4','稳定历史 · 旧策略'],['stable-tools-v5','稳定工具与历史 · 当前策略']]){const g=cache.byStrategy?.[key];if(g)cacheDl.append(sys('dt','',label),liveNode('dd','',()=>percent(g.hitRate)+' · '+t('{count} 次',{count:g.calls})));}
      for(const [key,label] of [['chat','聊天首轮'],['tool','聊天工具后续'],['background','后台写作与查看'],['continuousChat','5 分钟内连续聊天']]){const g=cache.scopes?.[key];if(g)cacheDl.append(sys('dt','',label),liveNode('dd','',()=>percent(g.hitRate)+' · '+t('{count} 次',{count:g.calls})));}
      cacheBody.append(sys('p','settings-help','连续聊天是聊天首轮的子集：两次聊天请求间隔不超过 5 分钟，且系统、工具、思考参数和此前缓存的完整历史前缀一致。它用于排查，仍不能保证上游命中。'));
      // Unexpected misses: the same prefix sent inside the cache time, yet written again upstream.
      const u=cache.unexpected;if(u?.checked){const line=liveNode('p','usage-cache-health'+(u.calls?' warn':''),()=>u.calls?t('意外的缓存失效 {count} 次 · 估计多花 {amount}',{count:u.calls,amount:money(u.extraCost)})+(u.unknownCost?t('（另有 {count} 次无法估算）',{count:u.unknownCost}):''):t('本月 {count} 次连续聊天，没有发现意外的缓存失效',{count:u.checked}));section.append(line);
       if(u.calls){cacheBody.append(liveNode('p','settings-help',()=>t('意外失效：两次聊天之间没超过请求的缓存时长，本地记录的系统、工具、设置、历史起点和历史前缀也都没变，上游却没有读到缓存，把整段历史重新写了一遍。原因我们看不到。')+(u.withinFive?t('{count} 次发生在 5 分钟内；',{count:u.withinFive}):'')+(u.longer?t('{count} 次在 5 分钟到 1 小时之间（可能与缓存时长有关）；',{count:u.longer}):'')+t('多花的钱只算超出同一模型、同一缓存时长的正常一轮新内容的部分，按写入价减读取价估算，只是估计；没有正常样本可比的记为无法估算。')));
        const time=at=>new Intl.DateTimeFormat(uiLocale(),{timeZone:'Australia/Melbourne',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(at));
        for(const m of u.recent)cacheBody.append(liveNode('p','settings-help usage-cache-miss-row',()=>t('{date} · 距上次 {minutes} 分钟 · 重写 {tokens} tokens · {cost}',{date:time(m.at),minutes:Math.round(m.gapSeconds/60*10)/10,tokens:m.write.toLocaleString(uiLocale()),cost:m.extraCost==null?t('无法估算'):t('约 {amount}',{amount:money(m.extraCost)})})));}}
      section.append(bar);cacheBody.append(cacheDl,sys('p','settings-help',cache.reportedCalls?'主数字只统计本月 {name} 当前策略的付费请求，包含聊天、工具后续和使用同一策略的后台写作；另一线路、订阅、独立记忆整理和诊断测试不混入。按输入 token 加权，未命中包括普通输入和缓存写入。旧策略单列。':'本月 {name} 当前策略暂无样本；有请求但零命中时会显示 0.0%。旧策略记录保留在上方明细中，另一线路和诊断测试不计入。',{name}));panel.append(section,cacheDetails);
     }
    }
    if(!counts.isConnected)panel.append(counts);
    if(usage?.budget.monologue){const details=make('details','usage-details usage-monologue');details.append(sys('summary','','角色独白 · 试用用量'));const groups=usage.budget.monologue.groups;
     if(!groups.length)details.append(sys('p','settings-help','尚无试用记录。聊天顶部小心心可按对话开关；新回复后开始统计。'));
     for(const g of groups){const avg=g.turns?Math.round(g.outputTokens/g.turns):0;details.append(liveNode('p','settings-help',()=>t('{state} · {connection} · {model}：{turns} 轮 / {calls} 次调用；独白 {chars} 字；整轮输入 {input}、输出 {output} tokens（平均每轮输出 {average}）',{state:t(g.enabled?'独白开启':'独白关闭'),connection:g.connection==='google'?'Google · APIPod':g.connection,model:g.model,turns:g.turns,calls:g.calls,chars:g.monologueChars.toLocaleString(uiLocale()),input:g.inputTokens.toLocaleString(uiLocale()),output:g.outputTokens.toLocaleString(uiLocale()),average:avg.toLocaleString(uiLocale())})+' · '+(g.paidCost===null?t('订阅额度'):t('整轮 API 估算 {amount}',{amount:money(g.paidCost)}))+(g.unknown?' · '+t('{count} 次用量不完整',{count:g.unknown}):'')));}
     details.append(sys('p','settings-help','记录的是这些聊天整轮用量，已包含在总用量中，不是独白的额外账单。输出包含上游思考等内容；独白只有字符数，不能精确拆出独立 token 费用。不同话题、上下文和工具次数会影响比较。旧记录不猜测开关状态。'));panel.append(details);
    }
    if(usage?.budget.cache?.cohorts?.length){
      const details=make('details','usage-details');details.append(sys('summary','','模型与连接明细'));
      for(const c of usage.budget.cache.cohorts){
        if(c.connection==='google'){details.append(liveNode('p','settings-help',()=>t('Google · APIPod · {model} · 隐式缓存：{rate} · {calls} 次',{model:c.model,rate:c.hitRate===null?t('未知'):(c.hitRate*100).toFixed(1)+'%',calls:c.calls})));continue;}
        const ttl=c.ttl==='1h-system+1h-history'?'1 小时':c.ttl==='5m-system+5m-history'?'5 分钟':c.ttl;
        details.append(liveNode('p','settings-help',()=>t('{connection} · {model} · {strategy}：{rate} · {calls} 次；请求缓存时长 {duration}',{connection:c.connection,model:c.model,strategy:c.strategy,rate:c.hitRate===null?t('未知'):(c.hitRate*100).toFixed(1)+'%',calls:c.calls,duration:t(ttl)})));
        const w=c.reportedWrites;
        if(w)details.append(liveNode('p','settings-help',()=>t('上游报告的缓存写入：1 小时 {hour} · 5 分钟 {five} · 未报告时长 {unknown} tokens',{hour:w.hour.toLocaleString(uiLocale()),five:w.five.toLocaleString(uiLocale()),unknown:w.unknown.toLocaleString(uiLocale())})+(c.shorterWriteCalls?t('。其中 {count} 次请求 1 小时，却报告了 5 分钟写入（每轮附在消息后的本轮信息本来就会被写成 5 分钟缓存，所以这个数单看会偏高；真正多花钱的是上面的“意外的缓存失效”）。',{count:c.shorterWriteCalls}):'')));
        details.append(liveNode('p','settings-help',()=>Object.entries(c.conditions).map(([k,v])=>k+' '+t('{count} 次',{count:v})).join(' · ')));
      }
      details.append(sys('p','settings-help','时长来自上游写入明细；只有读取量时不能反推缓存时长。本地前缀校验和时间间隔是排查线索，不代表供应商未命中的确定原因。订阅 token 不换算成美元。'));panel.append(details);
    }
      if(usage?.budget.requests?.length){const details=make('details','usage-details'),summary=sys('summary','','最近请求');details.append(summary);for(const r of usage.budget.requests){const paid=!['subscription','chatgpt-web'].includes(r.connection);details.append(liveNode('p','settings-help',()=>t('{date} · {purpose} · {connection} · {calls} 次调用 · {amount}',{date:new Date(r.at).toLocaleString(uiLocale()),purpose:r.purpose,connection:r.connection==='google'?'Google · APIPod':r.connection,calls:r.calls,amount:paid?money(r.cost):t('订阅额度')})+(r.incomplete?' · '+t('用量不完整'):'')));}panel.append(details);}
      infoBody.append(sys('p','settings-help','本 App 已记录用量，不含订阅月费。Claude API、APIPod Claude、OpenAI 和 Google · APIPod 分别按所选线路估算；实际扣费和余额以各自平台账单为准。'));panel.append(info);
  }
function paintNoteTrash(root){
 root.className='diary-list';const rows=entries.filter(e=>e.data.trashed);
 if(!rows.length)root.append(sys('p','empty-copy','回收站是空的。'));
 for(const e of rows){const card=make('article','diary-page');card.append(make('p','preserve',e.data.text),liveNode('small','',()=>t('{name}移入 · {date}',{name:e.data.trashedBy==='claude'?'Claude':t('你'),date:new Date(e.data.trashedAt).toLocaleString(uiLocale())})));const restore=sys('button','text-button','恢复纸条');restore.onclick=async()=>{try{await api('/api/notes/restore',{id:e.id,revision:e.revision});await openSpace('notes');}catch(error){report(error);}};card.append(restore,deleteButton(e));root.append(card);}
}
async function loadTools(){
 const {tools,homeCamera,updateToken}=await api('/api/tools');if(feature!=='tools')return;const root=$('#space-content');root.replaceChildren();root.className='tool-room';
 const names={read_notes:'小纸条 · 查阅',write_note:'小纸条 · 留言',edit_note:'小纸条 · 编辑自己的',trash_note:'小纸条 · 移入回收站',read_calendar:'日历 · 只读',write_piece:'随笔 · 写一篇',read_writings:'随笔 · 回读本对话',write_diary:'随笔 · 历史写入',read_diary:'随笔 · 历史回读',browse_writing_material:'随笔 · 浏览故事素材',read_album:'相册 · 按需看照片',read_anniversaries:'纪念日 · 查阅',write_anniversary:'纪念日 · 记录与修改',remember:'Memory · 提交记忆',camera_snapshot:'摄像头 · 看一眼'};
 const descriptions={read_notes:'查找双方留在墙上的纸条。收起和回收站中的纸条不会被读到。',write_note:'留下一张不超过 280 字的小纸条。',edit_note:'修改自己写的纸条，旧内容保留在修改记录中。不能修改你的纸条。',trash_note:'把自己写的纸条移到回收站。你可以查看、恢复或永久删除；Claude 不能清空回收站。',read_calendar:'查看你的日历记录。不能添加、修改或删除。',read_anniversaries:'查看你们共同的纪念日，按需要查找。',write_anniversary:'记录新的纪念日，也可以修改已有记录。删除权仍由你掌握。',read_writings:'查找并回读当前对话写下的随笔，不读取其他窗口。随笔表达不会自动变成事实记忆。',write_piece:'写一篇第一人称随笔，记录来源对话。可以回望旧事，不是隐藏思考过程。',browse_writing_material:'在系统写作邀请中浏览一小组跨时段故事素材，选中后再核对细节。',read_diary:'兼容回读改名前保存的随笔。',write_diary:'兼容改名前的历史写入记录。',read_album:'在你提到相册，或当前聊天确实需要时查找照片，再看选中的图片。同一轮最多两张，重复查看不会重新传图。',remember:'明确的长期事实保存你的原话，并告诉你具体记下了什么。推测和冲突先由你确认；可以撤销。',camera_snapshot:'自动跟随发信设备：手机默认前摄，电脑默认已连接的电脑旁摄像头。每次显示实际设备并由你确认；也可明确指定本机内置或 USB 相机。拍完即关闭。'};
 root.append(liveNode('p','settings-help',()=>t(window.isSecureContext?'当前页面可以申请设备的相机权限。':'当前页面需切换到已信任的 HTTPS 地址才能直接使用相机。')+' '+t(homeCamera?'电脑旁的摄像头桥接已配置。':'电脑旁的摄像头尚未配置。')));
 for(const t of tools.filter(t=>t.name==='camera_snapshot')){const card=make('article','tool-card');card.append(sys('span','tool-status','已接通'),names[t.name]?sys('h2','',names[t.name]):make('h2','',t.name),sys('p','',descriptions[t.name]||t.description));root.append(card);}
 for(const [title,description] of [['网页搜索','你需要查资料、核实新闻时按需搜索，答案附来源。每次搜索 $0.01，另计模型 token。'],['网页读取','把链接发给 Claude 并请他阅读。无需独立工具费，读入内容计 token；登录页面和部分动态网页可能无法读取。']]){const card=make('article','tool-card');card.append(sys('span','tool-status','已接通'),sys('h2','',title),sys('p','',description));root.append(card);}
 root.append(sys('p','settings-help','这里仅展示外接工具。相机拍摄需要你的确认。查看本页不调用模型。'));
 markFeatureSeen('tools',updateToken);
}
export async function openSpace(name,{conversation}={}) {
  const run=++spaceRun,reopening=feature===name&&!$('#space-view').hidden;
  const requestedConversation=conversation??(reopening?artifactConversation:options.getConversation());
  closePlotThreads();if(feature==='plot-threads'){$('#space-content').className='';$('#space-toolbar').className='';}$('#space-view').dataset.feature=name;
  $('#chat-list-view').hidden = true;
  feature = name; $('#home-view').hidden = true; $('#chat-view').hidden = true; $('#space-view').hidden = false;
  const descriptions = {
    'plot-threads':['待填坑','那些还没写完的约定、伏笔和后续，慢慢接回来。勾选只记在这张清单里，由你决定。',''],
    calls:['通话记录','电话里的话，单独留存。按故事回看、重播，或由你确认存入记忆。',''],
    phonograph:['留声机','在 Roche 生成的声音，都收在这里。重播不消耗 credits。',''],
    statistics:['统计','每一段故事，单独珍藏。连续发生的一次，记作一次。',''],
    tools:['工具房','连接这里与外面的世界。外接工具在后台配置。',''],
    activity:['Roche 日志','',''],
    notes:['小纸条','短短一句，也值得好好留下。这里的纸条由你们共享。','写张纸条'],
    calendar:['日历','你记录生活与身体的节奏，他可以查看，不能改动。','添加记录'],
    memory:['Memory','每一段故事，都有属于自己的记忆。','添加记忆'],
    album:['相册','把喜欢的照片收在这里。按入册日期收藏；Claude 只在当前对话需要时按需查看。','添加照片'],
    anniversaries:['纪念日','值得记住的日子。你和 Claude 都能记录与修改，删除权在你。','添加纪念日'],
    diary:['随笔','他愿意留下的第一人称文字。可以回望旧事，按来源对话回读，不自动当作事实记忆。',''],
  };
  const [title,intro,add] = descriptions[name]; uiText($('#space-title'),title); uiText($('#space-intro'),intro);
  uiText($('#space-add'),add); $('#space-add').hidden = !add; $('#space-status').textContent = ''; $('#space-toolbar').replaceChildren();$('#space-toolbar').hidden=name==='memory';
  uiText($('#space-content'),'正在打开…');
  try {
    if(name==='plot-threads'){await openPlotThreads({root:$('#space-content'),toolbar:$('#space-toolbar'),getToken:options.getToken,isActive:()=>feature==='plot-threads'&&!$('#space-view').hidden,initialConversation:options.getConversation()});return;}
    if(name==='calls'){await openCallHistory({root:$('#space-content'),toolbar:$('#space-toolbar'),api,isActive:()=>run===spaceRun&&feature==='calls'&&!$('#space-view').hidden,initialConversation:conversation??options.getConversation()});return;}
    if(name==='phonograph'){artifactConversation=requestedConversation;await openPhonograph({root:$('#space-content'),toolbar:$('#space-toolbar'),isActive:()=>run===spaceRun&&feature==='phonograph'&&!$('#space-view').hidden,initialConversation:requestedConversation});if(run===spaceRun)decoratePhonograph($('#space-content'));return;}
    if(name==='memory'){$('#space-add').hidden=true;await openMemory({root:$('#space-content'),toolbar:$('#space-toolbar'),api,isActive:()=>feature==='memory',initialConversation:memoryDestination?.conversation||options.getConversation(),initialTab:memoryDestination?.tab});memoryDestination=null;return;}
    if(name==='statistics'){await openStatistics({root:$('#space-content'),toolbar:$('#space-toolbar'),api,isActive:()=>feature==='statistics',initialConversation:options.getConversation()});return;}
    if(name==='activity'){await openJournal({root:$('#space-content'),toolbar:$('#space-toolbar'),api,isActive:()=>feature==='activity'});return;}
    if(name==='tools'){await loadTools();return;}
    if (name !== 'memory' && owner === 'shared') owner = 'original';
    const selectedOwner = owner;

    owner='original';
    if(['notes','diary'].includes(name)){
      const stories=await loadConversations();if(run!==spaceRun)return;
      artifactStories=stories;artifactConversation=storySelection(stories,requestedConversation,{browse:true});
    }
    const scope=['notes','diary'].includes(name)?'&conversation='+encodeURIComponent(artifactConversation):'';
    const result = await api(`/api/entries?kind=${kindFor(name)}&character=${encodeURIComponent(owner)}${scope}`); if (run!==spaceRun || feature !== name || owner !== selectedOwner) return;
    entries = result.entries;
    if(name==='memory'){setMemoryUpdates(result.memoryGroups);memoryFilter=['draft','card','core','archived'].find(unreadMemory)||memoryFilter;}
    paint();if(name!=='memory')markFeatureSeen(name,result.updateToken);
  } catch (e) { if(run!==spaceRun)return;report(e); $('#space-content').textContent = ''; }
}
function paint() {
  const root = $('#space-content'), toolbar = $('#space-toolbar'); root.replaceChildren(); toolbar.replaceChildren(); root.className = ''; toolbar.className = '';
  if(['notes','diary'].includes(feature)){
    const picker=storyPicker({conversations:artifactStories,value:artifactConversation,browse:true,id:'space-story',onChange:conversation=>openSpace(feature,{conversation})});
    toolbar.append(picker.label);
    if(artifactConversation==='unassigned')toolbar.append(sys('p','settings-help','未关联来源的内容仅供你阅读，不会交给故事中的模型。'));
  }
  if (feature === 'notes') {
    root.className = 'note-wall';
    // F-Page 小纸条: the three tabs on their own row with a sliding pill, then a separate search pill.
    toolbar.className = 'notes-toolbar';
    const tabs=make('div','look-seg'),pill=make('span','look-seg-pill'),choices=[[false,'墙上的纸条'],[true,'已收起'],['trash','回收站']],at=choices.findIndex(([v])=>v===notesArchived);
    tabs.setAttribute('role','tablist');uiAttr(tabs,'aria-label','纸条分类');pill.setAttribute('aria-hidden','true');tabs.style.setProperty('--seg-i',at);tabs.append(pill);
    for (const [value,label] of choices) { const b=sys('button',notesArchived === value ? 'selected' : '',label); b.type='button'; b.setAttribute('role','tab'); b.setAttribute('aria-selected',notesArchived === value); b.onclick=()=>{notesArchived=value;paint();}; tabs.append(b); }
    if(notesTab!==at&&notesTab!==null&&!matchMedia('(prefers-reduced-motion: reduce)').matches)pill.animate([{transform:`translateX(${notesTab*100}%)`},{transform:`translateX(${at*100}%)`}],{duration:500,easing:'cubic-bezier(.34,1.35,.64,1)'});
    notesTab=at;
    const find=make('label','notes-search'),search=make('input');search.type='search';uiAttr(search,'placeholder','找一句话…');uiAttr(search,'aria-label','搜索纸条');search.value=noteQuery;find.append(search);toolbar.append(tabs,find);search.oninput=()=>{const position=search.selectionStart;noteQuery=search.value;paint();const next=$('#space-toolbar input');next.focus();try{next.setSelectionRange(position,position);}catch{}};
    if(notesArchived==='trash'){paintNoteTrash(root);return;}
    const notes = entries.filter(e => !e.data.trashed && Boolean(e.data.archived) === notesArchived && e.data.text.toLocaleLowerCase().includes(noteQuery.toLocaleLowerCase())).sort((a,b)=>Number(Boolean(b.data.pinned))-Number(Boolean(a.data.pinned)));
    if (!notes.length) root.append(sys('p','wall-empty',notesArchived ? '没有收起的纸条。' : '还没有纸条。写第一张，或在聊天里请他留一句话。'));
    for (const entry of notes) {
      const n = make('article',`sticky ${entry.data.color}`); n.tabIndex = 0; n.setAttribute('role','button'); uiAttr(n,'aria-label','打开纸条：{text}',{text:entry.data.text.slice(0,30)}); n.append(make('span','pin',''),make('p','note-text',entry.data.text));
      if(entry.data.pinned)n.append(sys('span','pinned-label','已置顶'));
      n.append(make('small','note-author',entry.data.author === 'claude' ? options.profile.companionName : options.profile.userName),liveNode('small','note-source',()=>storySourceLabel(entry,artifactStories)));
      const reveal = () => { $('#note-reader-versions').hidden=entry.revision<2;$('#note-reader-versions').onclick=async()=>{try{const {versions}=await api('/api/versions?id='+entry.id);$('#note-reader').close();uiText($('#reading-title'),'纸条修改记录');$('#reading-body').replaceChildren(...versions.map(v=>liveNode('p','preserve',()=>new Date(v.saved_at).toLocaleString(uiLocale())+' · v'+v.revision+'\n'+v.data.text)));$('#reading-actions').replaceChildren();$('#reading-dialog').className='diary-reader';$('#reading-dialog').showModal();}catch(e){report(e);}}; $('#note-paper').className = `sticky ${entry.data.color}`; $('#note-full-text').textContent = entry.data.text; $('#note-full-author').textContent = entry.data.author === 'claude' ? options.profile.companionName : options.profile.userName; $('#note-reader-edit').hidden = entry.data.author !== 'user'; $('#note-reader-edit').onclick = () => { $('#note-reader').close(); edit('note',entry); }; $('#note-reader-delete').onclick = () => askDelete(entry); uiText($('#note-reader-pin'),entry.data.pinned?'取消置顶':'置顶'); $('#note-reader-pin').onclick=async()=>{try{await api('/api/entries/pin',{id:entry.id,revision:entry.revision,pinned:!entry.data.pinned});$('#note-reader').close();await openSpace('notes');}catch(e){report(e);$('#note-reader').close();}}; $('#note-reader').showModal(); };
      n.onclick = reveal; n.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reveal(); } };
      root.append(n);
    }
  } else if (feature === 'calendar') paintCalendar(root,toolbar);
  else if (feature === 'memory') {
    toolbar.className = 'memory-tabs';
    for (const [value,label] of [['core','核心记忆'],['card','记忆卡'],['draft','待确认'],['archived','已归档'],['import','导入说明']]) {
      const b = sys('button',value === memoryFilter ? 'selected' : '',label); b.setAttribute('aria-pressed',value === memoryFilter);
      if(unreadMemory(value)){const star=make('span','feature-update-star');star.setAttribute('role','img');uiAttr(star,'aria-label','有新内容');b.append(star);}
      b.onclick = () => { memoryFilter = value; paint(); }; toolbar.append(b);
    }
    if (memoryFilter === 'import') {
      root.append(sys('div','memory-explanation','导出的原对话 → 你的 Word 批注与删改 → 清洗后的历史 → 来源可追溯的记忆卡 → 你认可后使用。'));
      root.append(sys('p','settings-help','当前支持聊天提交记忆：明确原话自动保存，推测和冲突先审卡；你可以撤销。认可正文上限 16000 字。百万字导入、历史时间线和大规模检索尚未接入。被你删除的原文、批注和未认可卡片不会进入聊天。')); return;
    }
    root.className = 'memory-list';
    const filtered = entries.filter(e => ['draft','archived'].includes(memoryFilter) ? e.data.status === memoryFilter : e.data.type === memoryFilter && e.data.status === 'approved');
    if (!filtered.length) root.append(sys('p','empty-copy',memoryFilter === 'draft' ? '没有待确认的记忆。' : '这里还是空的。你可以先添加一件确定想让他记住的事。'));
    for (const entry of filtered) {
      const card = make('article','memory-card'); card.append(liveNode('small','memory-label',()=>t(entry.data.status==='approved'?'已认可 · 各对话共用':entry.data.status==='draft'?'待确认 · 不传给 Claude':'已归档 · 不传给 Claude')+' · v'+entry.revision),make('h3','',entry.data.title),make('p','preserve',entry.data.text),sys('small','memory-source','来源：{source}',{source:entry.data.source}));
      const editButton = sys('button','text-button','查看与修改'); editButton.onclick = () => edit('memory',entry); card.append(editButton);
      if(entry.data.automatic&&!entry.data.undone&&!entry.data.sourceInvalidated){const undo=sys('button','text-button','撤销这条提交');undo.onclick=async()=>{try{await api('/api/memory/undo',{id:entry.id,revision:entry.revision});await openSpace('memory');}catch(e){report(e);}};card.append(undo);}
      if (entry.revision > 1) { const b = sys('button','text-button','修改记录'); b.onclick = async () => { try { const { versions } = await api(`/api/versions?id=${entry.id}`); const details = make('div','version-list'); for (const v of versions) details.append(sys('p','preserve','v{revision} · {title}\n{text}\n来源：{source}',{revision:v.revision,title:v.data.title,text:v.data.text,source:v.data.source})); b.replaceWith(details); } catch (e) { report(e); } }; card.append(b); }
      root.append(card);
    }
    // Acknowledge only after this category's actual cards have been rendered.
    markMemorySeen(memoryFilter);toolbar.querySelector('[aria-pressed="true"] .feature-update-star')?.remove();
  } else if (feature === 'album') {
    root.className = 'album-grid';
    if (!entries.length) root.append(sys('p','empty-copy','还没有照片。添加一张喜欢的照片吧。'));
    let albumDay='';
    for (const e of entries) { const day=new Date(e.created_at).toLocaleDateString(uiLocale());if(day!==albumDay){root.append(liveNode('h3','album-date',()=>t('{date} · 入册',{date:new Date(e.created_at).toLocaleDateString(uiLocale())})));albumDay=day;} const card = make('article','photo-card'),img = make('img'); img.src = e.data.image; img.alt = e.data.title; img.loading = 'lazy'; const b = make('button','photo-open'); uiAttr(b,'aria-label','查看照片：{title}',{title:e.data.title}); b.append(img); b.onclick = () => showPhoto(entries.indexOf(e)); card.append(b,make('small','photo-caption',e.data.title)); root.append(card); }
  } else if (feature === 'anniversaries') {
    root.className = 'diary-list';
    if (!entries.length) root.append(sys('p','empty-copy','还没有纪念日。记下第一个特别的日子。'));
    for (const e of entries) { const card = make('article','diary-page anniversary-page'); card.append(sys('small','',e.data.annual?'{date} · 每年纪念':'{date}',{date:e.data.date}),make('h2','',e.data.title),liveNode('strong','anniversary-count',()=>anniversaryLabel(e.data,localDate(new Date()))),make('p','preserve',e.data.text)); const b=sys('button','text-button','查看与修改'); b.onclick=()=>edit('anniversary',e); card.append(b); root.append(card); }
  } else {
    root.className = 'diary-list';
    if (!entries.length) root.append(sys('p','empty-copy','还没有随笔。你可以在聊天里请他写一篇；写作邀请按设置中的安排进行。'));
    const months=[...new Set(entries.map(e=>e.created_at.slice(0,7)))];if(!months.includes(diaryMonth))diaryMonth=months[0]||'';
    if(months.length){const label=sys('label','name-field','随笔目录');const select=make('select');select.replaceChildren(...months.map(m=>new Option(m,m)));select.value=diaryMonth;select.onchange=()=>{diaryMonth=select.value;paint();};label.append(select);toolbar.append(label);}
    for (const e of entries.filter(e=>e.created_at.startsWith(diaryMonth))) {
      const card=make('article','diary-page'),read=make('button','diary-open');
      const written=new Date(e.created_at),when=make('small','diary-when');when.append(liveNode('span','',()=>written.toLocaleDateString(uiLocale(),{month:'long',day:'numeric'})),liveNode('span','diary-time',()=>written.toLocaleTimeString(uiLocale(),{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})));
      read.append(when,make('h2','',e.data.title),make('p','',e.data.text.slice(0,110)+(e.data.text.length>110?'…':'')));
      read.onclick=()=>{spaceContent($('#reading-title'),e.data.title);$('#reading-body').replaceChildren(make('p','preserve diary-reading',e.data.text));$('#reading-actions').replaceChildren(sourceLink(e),deleteButton(e));$('#reading-dialog').className='diary-reader';$('#reading-dialog').showModal();};
      card.append(read,sourceLink(e));if(!e.data.sourceConversation)card.append(diarySourceButton(e));root.append(card);
    }
  }
}
function paintCalendar(root,toolbar) {
  toolbar.className = 'calendar-toolbar'; const prev = sys('button','text-button','‹ 上个月'),next = sys('button','text-button','下个月 ›');
  const change = n => { month = new Date(month.getFullYear(),month.getMonth()+n,1); selectedDate = localDate(month); paint(); };
  prev.onclick = () => change(-1); next.onclick = () => change(1);
  const today=sys('button','text-button','今天');today.onclick=()=>{month=new Date();selectedDate=localDate(month);paint();}; toolbar.append(prev,liveNode('strong','',()=>month.toLocaleDateString(uiLocale(),{year:'numeric',month:'long'})),next,today);
  const grid = make('div','calendar-grid'); for(const [i,w] of ['一','二','三','四','五','六','日'].entries())grid.append(liveNode('span','weekday',()=>uiLocale()==='zh-CN'?w:new Date(2026,10,2+i).toLocaleDateString(uiLocale(),{weekday:'short'})));
  const offset = (new Date(month.getFullYear(),month.getMonth(),1).getDay()+6)%7;
  for (let i = 0; i < offset; i++) grid.append(make('span'));
  const days = new Date(month.getFullYear(),month.getMonth()+1,0).getDate();
  for (let day = 1; day <= days; day++) {
    const date = localDate(new Date(month.getFullYear(),month.getMonth(),day)); const items = entries.filter(e => e.data.date === date && !e.data.archived);
    const b = make('button','calendar-day'+(date === selectedDate ? ' selected' : '')+(date === localDate(new Date()) ? ' today' : ''),String(day));
    const kinds = calendarKinds.filter(([type]) => items.some(e => e.data.type === type));
    spaceAttr(b,'aria-label',()=>`${date} ${kinds.map(k=>t(k[1])).join(' ')}`.trim()); b.setAttribute('aria-pressed',date === selectedDate);
    const dots = make('span','calendar-dots'); for (const [type] of kinds.slice(0,3)) { const dot = make('span',type); dot.innerHTML = lineIcon(type); dot.setAttribute('aria-hidden','true'); dots.append(dot); } if (kinds.length > 3) dots.append(make('small','',`+${kinds.length-3}`)); b.append(dots);
    b.onclick = () => { selectedDate = date; paint(); }; grid.append(b);
  }
  root.append(grid,sys('h3','day-heading','{date} 的记录',{date:selectedDate}));
  const rows = entries.filter(e => e.data.date === selectedDate && !e.data.archived);
  if (!rows.length) root.append(sys('p','empty-copy','这一天还没有记录。点击“添加记录”写下待办或标记经期。'));
  for (const e of rows) {
    const row = make('article','calendar-record'),body=make('div','calendar-record-body');
    if (e.data.type === 'todo') { const check = make('input'); check.type = 'checkbox'; check.checked = e.data.done; uiAttr(check,'aria-label','完成待办：{text}',{text:e.data.text}); check.onchange = async () => { check.disabled = true; try { await api('/api/entries',{ kind:'calendar',id:e.id,revision:e.revision,data:{ ...e.data,done:check.checked } }); await openSpace('calendar'); } catch (error) { check.checked = !check.checked; report(error); } finally { check.disabled = false; } }; row.append(check); }
    const kind = calendarKinds.find(k => k[0] === e.data.type) || calendarKinds[0];
    const kindTag = make('small','calendar-record-kind'); kindTag.innerHTML = lineIcon(kind[0]); kindTag.append(sys('span','',kind[1]));
    body.append(kindTag,e.data.text?make('p',e.data.done?'record-text done-text':'record-text',e.data.text):sys('p','record-text','今天记在这里'));
    const editButton = sys('button','text-button','查看与修改'); editButton.onclick = () => edit('calendar',e);body.append(editButton);row.append(body); root.append(row);
  }
  root.append(sys('p','settings-help','经期按天手动标记，不作周期或排卵预测。以上记录可供 Claude 只读查看。'));
}
function edit(kind,entry) {
  $('#entry-save').hidden = false;
  editing = { kind,entry,conversation:entry?.data.sourceConversation||(['all','unassigned'].includes(artifactConversation)?options.getConversation():artifactConversation) }; uiText($('#entry-title'),({ conversation:'新建独立对话',note:'一张小纸条',calendar:'日历记录',memory:'记忆卡',photo:'照片',anniversary:'纪念日' })[kind]); $('#entry-error').textContent = '';
  const root = $('#entry-fields'); root.replaceChildren();
  const field = (label,name,tag,value,max,type) => { const l = sys('label','name-field',label),input = make(tag); input.name = name; if (type) input.type = type; if (max) input.maxLength = max; if (tag === 'textarea') input.rows = kind === 'memory' ? 6 : 4; input.value = value || ''; l.append(input); root.append(l); return input; };
  const select = (label,name,choices,value) => { const s = field(label,name,'select'); for (const [v,t] of choices) {const option=sys('option','',t);option.value=v;s.append(option);}; s.value = value; return s; };
  const d = entry?.data || {};
  if (kind === 'photo') {
    photoDraft = d.image || '';
    const preview=make('img','photo-editor-preview'); uiAttr(preview,'alt','照片预览'); preview.hidden=!photoDraft; if (photoDraft) preview.src=photoDraft; root.append(preview);
    const upload=field('选择照片 · JPG、PNG、WebP，80 MB 内','photo','input','',null,'file'); upload.accept='image/jpeg,image/png,image/webp';
    upload.onchange=async()=>{ const f=upload.files[0]; if(!f)return; $('#entry-save').disabled=true;
      try { if(f.size>uploadLimits.imageFileBytes || !['image/jpeg','image/png','image/webp'].includes(f.type))throw new Error(t('请选择 80 MB 内的 JPG、PNG 或 WebP。'));
        const result=await prepareImage(f,{maxEdge:1600,maxLength:uploadLimits.albumImageChars,quality:0.82}); photoDraft=result;preview.src=result;preview.hidden=false;$('#entry-error').textContent='';
      }catch(e){uiText($('#entry-error'),e.message);}finally{$('#entry-save').disabled=false;}
    };
    field('照片名称','title','input',d.title,80).required=true; field('写一点备注','text','textarea',d.text,500);
    root.append(sys('p','settings-help','保存适合浏览的压缩副本，最长边 1600 像素；原文件保留在你的设备上。'));
  }
  if (kind === 'anniversary') {
    field('纪念日名称','title','input',d.title,80).required=true; field('日期','date','input',d.date || selectedDate,null,'date').required=true;
    select('纪念方式','annual',[['true','每年纪念'],['false','记录这一天']],String(d.annual ?? true)); field('想记住的话','text','textarea',d.text,500);
  }
  if (kind === 'conversation') field('对话名称','title','input','',60).required = true;
  if (kind === 'note') {
    if(!entry){const draft=editing,picker=storyPicker({conversations:artifactStories,value:storySelection(artifactStories,draft.conversation),id:'note-story',onChange:value=>{draft.conversation=value;}});root.append(picker.label,sys('p','settings-help','仅在所选故事中留下纸条。'));}
    else root.append(liveNode('p','settings-help',()=>storySourceLabel(entry,artifactStories)));
    field('想留下的话 · 280 字以内','text','textarea',d.text,280).required = true;
    select('纸条颜色','color',[['random','随机'],['butter','奶油黄'],['rose','樱花粉'],['mint','薄荷绿'],['lavender','薰衣草'],['sky','雾蓝'],['peach','蜜桃'],['coral','珊瑚粉'],['sage','鼠尾草绿'],['lilac','丁香紫'],['aqua','浅湖青'],['oat','燕麦米'],['periwinkle','长春花蓝']],d.color || 'random');
    if (entry) select('纸条状态','archived',[['false','留在墙上'],['true','收起纸条']],String(Boolean(d.archived)));
  }
  if (kind === 'calendar') {
    field('日期','date','input',d.date || selectedDate,null,'date').required = true;
    if(!entry){field('结束日期（可选，连续记录最多 93 天）','to','input','',null,'date');root.append(sys('p','settings-help','选择结束日期会按天添加相同记录，适合连续经期或连续状态；不会预测周期。'));}
    const categories = make('fieldset','calendar-kind-picker'); categories.innerHTML = '<legend><span data-i18n="这一天的状态">这一天的状态</span></legend>';
    for (const [value,label] of calendarKinds) { const l = make('label'); const radio = make('input'); radio.type = 'radio'; radio.name = 'type'; radio.value = value; radio.checked = value === (d.type || 'todo'); const face = make('span'); face.innerHTML = lineIcon(value); face.append(sys('span','',label)); l.append(radio,face); categories.append(l); } root.append(categories);
    field('写一点备注（待办必填）','text','textarea',d.text,300);
    if (entry) select('记录状态','archived',[['false','保留'],['true','移出日历']],String(Boolean(d.archived)));
  }
  if (kind === 'memory') {
    field('标题','title','input',d.title,80).required = true;
    select('放在哪里','type',[['core','核心记忆'],['card','记忆卡']],d.type || (memoryFilter === 'core' ? 'core' : 'card'));
    field('记忆正文','text','textarea',d.text,4000).required = true;
    field('来源 / 由你确认的依据','source','textarea',d.source,500).required = true;
    select('认可状态','status',[['draft','待确认，不传给 Claude'],['approved','我认可，可在各对话使用'],['archived','归档，不再传给 Claude']],d.status || 'draft');
  }
  if (entry && ['photo','anniversary','calendar','note'].includes(kind)) root.append(deleteButton(entry));
  $('#entry-editor').showModal();
}
async function saveEntry() {
  const data = Object.fromEntries(new FormData($('#entry-form'))); $('#entry-save').disabled = true;
  try {
    if (editing.kind === 'conversation') {
      const c = await api('/api/conversations',{ title:data.title }); await options.selectConversation(c.id); await loadConversations();
    } else {
      if (editing.kind === 'photo') { if (!photoDraft) throw new Error(t('请先选择照片。')); data.image=photoDraft; delete data.photo; }
      if (editing.kind === 'anniversary') data.annual = data.annual === 'true';
      if (editing.kind !== 'calendar') data.characterId = editing.entry?.data.characterId || owner;
      data.archived = data.archived === 'true'; if (editing.kind === 'calendar') data.done = editing.entry?.data.done || false;
      if(editing.kind==='calendar' && !editing.entry && data.to)await api('/api/calendar/range',{from:data.date,to:data.to,data});
      else await api('/api/entries',{ kind:editing.kind,id:editing.entry?.id,revision:editing.entry?.revision,...(editing.kind==='note'?{conversation:editing.conversation}:{}),data });
      if (editing.kind === 'calendar') { selectedDate=data.date; const [year,monthNumber]=data.date.split('-').map(Number); month=new Date(year,monthNumber-1,1); }
      await openSpace(feature);
    }
    $('#entry-editor').close();
  } catch (e) { uiText($('#entry-error'),e.message); }
  finally { $('#entry-save').disabled = false; }
}

function askDelete(entry) { pendingDelete=entry;uiText($('#delete-entry-title'),entry.kind==='note'&&!entry.data.trashed?'把纸条移入回收站？':'永久删除这条内容？');uiText($('#delete-entry-help'),entry.kind==='note'&&!entry.data.trashed?'可在小纸条回收站查看和恢复，修改记录会保留。':'删除后不能恢复，修改记录也会移除。'); $('#delete-entry-preview').textContent=(entry.data.title || entry.data.text || entry.data.date || t('这条记录')).slice(0,160); $('#delete-entry-error').textContent=''; $('#delete-entry-dialog').showModal(); }
function deleteButton(entry) { const b=sys('button','delete-entry-button','删除'); b.type='button'; uiAttr(b,'aria-label','删除：{title}',{title:entry.data.title||entry.data.text||entry.data.date}); b.onclick=()=>askDelete(entry); return b; }
function sourceLink(entry){
  const id=entry.data.sourceConversation,title=options.conversationNames?.[id];
  if(!id||!title)return sys('small','diary-source',id?'来源对话已移入最近删除':'旧随笔 · 尚未关联来源，仅供你阅读');
  const b=sys('button','diary-source source-link','来源：{title} ›',{title});b.type='button';b.title=title;b.onclick=async()=>{
    if(options.getBusy?.()){report(new Error(t('请等待当前回复结束后再打开来源对话。')));return;}
    $('#reading-dialog').close();await options.selectConversation(id);
  };return b;
}
function diarySourceButton(entry){const b=sys('button','text-button','关联来源对话');b.onclick=async()=>{try{const conversations=await loadConversations();uiText($('#reading-title'),'选择这篇随笔来自哪个对话');const select=make('select');uiAttr(select,'aria-label','随笔来源对话');select.replaceChildren(Object.assign(sys('option','','请选择来源'),{value:''}),...conversations.map(c=>new Option(c.title,c.id)));const save=sys('button','primary-button','关联并允许本对话回读');const status=make('p');save.onclick=async()=>{try{await api('/api/diary/source',{id:entry.id,revision:entry.revision,conversation:select.value});$('#reading-dialog').close();await openSpace('diary');}catch(e){uiText(status,e.message);}};$('#reading-body').replaceChildren(sys('p','settings-help','旧随笔没有记录来源，不能自动猜测。只有你选择的这个对话可以通过随笔工具回读。'),select,status);$('#reading-actions').replaceChildren(save);$('#reading-dialog').className='diary-reader';$('#reading-dialog').showModal();}catch(e){report(e);}};return b;}
// Memory digest on the home page once a week (User, 2026-10-25): shown on the first
// day of the ISO week that has suggestions, until she opens it; then not again that week.
const DIGEST_KEY='roche-memory-digest';
const isoWeek=d=>{const t=new Date(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())),day=t.getUTCDay()||7;t.setUTCDate(t.getUTCDate()+4-day);const y=t.getUTCFullYear();return y+'-W'+String(Math.ceil(((t-Date.UTC(y,0,1))/864e5+1)/7)).padStart(2,'0');};
const digestSeen=()=>{try{return JSON.parse(localStorage.getItem(DIGEST_KEY)||'null');}catch{return null;}};
const digestStore=value=>{try{localStorage.setItem(DIGEST_KEY,JSON.stringify(value));}catch{}};
async function weeklyDigest(){
  const now=new Date(),week=isoWeek(now),day=localDate(now),seen=digestSeen();
  if(seen?.week===week&&(seen.done||seen.day!==day))return null;
  let digest;try{digest=await api('/api/memory-digest');}catch{return null;}
  if(!digest?.total)return null;
  if(seen?.week!==week)digestStore({week,day});
  return {...digest,week,day};
}
export async function loadHomeReminders(){
  const root=$('#home-reminders');if(!root)return;
  try{const [{entries:items},digest]=await Promise.all([api(`/api/reminders?today=${localDate(new Date())}`),weeklyDigest()]);root.replaceChildren();root.hidden=!items.length&&!digest;if(!items.length&&!digest)return;
    const heading=make('div','reminder-heading');heading.append(sys('small','','这几天，记得这些小事'));root.append(heading);
    const row=e=>{const b=make('button','home-reminder'),mark=make('span','reminder-emoji');mark.innerHTML=lineIcon(e.kind==='calendar'?'calendar':'anniversaries');b.append(mark,make('span','reminder-title',e.data.title||e.data.text),liveNode('small','reminder-when',()=>e.kind==='calendar'?t('今天的待办'):anniversaryLabel(e.data,localDate(new Date()))));b.onclick=()=>{owner=e.data.characterId || 'original';if(e.kind==='calendar'){selectedDate=e.data.date;const[y,m]=selectedDate.split('-').map(Number);month=new Date(y,m-1,1);}openSpace(e.kind==='calendar'?'calendar':'anniversaries');};return b;};
    // The digest row opens Memory → 待处理 in the story with the most waiting, on its first non-empty view.
    const digestRow=()=>{const b=make('button','home-reminder home-digest'),mark=make('span','reminder-emoji');mark.innerHTML=lineIcon('memory');
      b.append(mark,sys('span','reminder-title','记忆整理：有 {count} 条建议等你看',{count:digest.total}),sys('small','reminder-when','本周'));
      b.onclick=()=>{digestStore({week:digest.week,day:digest.day,done:true});const top=digest.stories[0],tab=['conflicts','duplicates','groupSuggestions'].find(k=>top[k]>0)||'duplicates';
        root.querySelectorAll('.home-digest').forEach(x=>x.remove());if(!items.length)root.hidden=true;document.dispatchEvent(new CustomEvent('roche-open-memory',{detail:{conversation:top.conversation,tab}}));};return b;};
    const rows=()=>[...(digest?[digestRow()]:[]),...items.map(row)];
    root.append(...rows().slice(0,2));
    const all=sys('button','text-button reminders-all','展开');all.onclick=()=>{ uiText($('#reading-title'),'这几天，记得这些小事');const list=make('div','reminder-details');list.append(...rows().map(b=>{const go=b.onclick;b.onclick=()=>{$('#reading-dialog').close();go();};return b;}));$('#reading-body').replaceChildren(list);$('#reading-actions').replaceChildren();$('#reading-dialog').className='reminders-reader';$('#reading-dialog').showModal(); };heading.append(all);
  }catch{root.hidden=true;}
}

function showPhoto(index) {
  if(!entries.length)return;photoIndex=(index+entries.length)%entries.length;const e=entries[photoIndex],image=make('img','full-photo');image.src=e.data.image;image.alt=e.data.title;
  spaceContent($('#reading-title'),e.data.title);$('#reading-body').replaceChildren(image,liveNode('small','photo-added',()=>t('入册于 {date}',{date:new Date(e.created_at).toLocaleString(uiLocale())})),make('p','preserve',e.data.text));const prev=sys('button','text-button','‹ 上一张'),next=sys('button','text-button','下一张 ›'),editButton=sys('button','text-button','编辑');prev.onclick=()=>showPhoto(photoIndex-1);next.onclick=()=>showPhoto(photoIndex+1);editButton.onclick=()=>{$('#reading-dialog').close();edit('photo',e);};$('#reading-actions').replaceChildren(prev,make('small','',`${photoIndex+1} / ${entries.length}`),next,editButton,deleteButton(e));$('#reading-dialog').className='photo-reader';if(!$('#reading-dialog').open)$('#reading-dialog').showModal();
}
