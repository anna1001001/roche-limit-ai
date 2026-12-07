import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange} from './i18n.js';
import './i18n-chat.js';
import {initViewportDiagnostics} from './viewport-diagnostics.js?v=reading-probe-3';
import {initWechat} from './wechat.js?v=send-compat-1';
import {initConversationHub} from './conversation-hub.js';
import {openWritingInvitations} from './task-settings.js?v=context-20261020';
import {initPhone} from './phone.js';
import {attachThinking,updateThinking,closeThinking,configureThinking} from './thinking.js?v=local-translation-20261102';
import {initSpeech} from './speech.js';
import {readDraft,saveDraft} from './drafts.js';
import {splitReply,BREAK,plainReply} from './burst.js';
import {refreshIndicators} from './updates.js';
import {initModes} from './modes.js?v=monologue-1';
import {initReadingPosition,initChatViewport,initVisibleScrollbar,initComposerInput,initTextareaAutosize,initEdgeBack} from './chat-interaction.js?v=reading-position-1';
import { profile, avatar, configureSettings, syncSettings,openSettings } from './settings.js';
import { initSpace,openSpace,loadConversations,openChatList,loadHomeReminders,updateConversationBadge } from './space.js?v=navigation-20261028';
import { configureMessageActions,attachMessageActions,registerMemorySource } from './message-actions.js?v=selection-stability-20261101';
import {initMobile,uuid} from './mobile.js';
import {initChatExtras,attachmentCard,openPhoto} from './chat-extras.js';
import {paintIcons} from './sky.js';
import {initHome} from './home.js?v=look-2';
import {initLookChat} from './look-chat.js?v=look-3';
import {initLookCall} from './look-call.js?v=look-6';
import {initCamera,deviceId,deviceKind} from './camera.js';
import {renderMarkdown} from './markdown.js';
import {initSubscriptionAlert} from './subscription-alert.js';
import {initLook} from './look.js?v=look-1';
initLook();
const access=await fetch('/api/access').then(r=>r.json());
if(!access.authenticated){location.replace('/login');await new Promise(()=>{});}
const $ = selector => document.querySelector(selector);
const messages = $('#messages'), scroller = $('#message-scroll'), input = $('#message-input');
initChatViewport(input,scroller);
initVisibleScrollbar(scroller);
const state = { turns: [], hasMore: false, busy: false, configured: false, csrf: '', activeId: null, loaded: false };
configureThinking({getToken:()=>state.csrf});
const readingPosition=initReadingPosition(scroller,()=>state.conversation+':'+state.generation+':'+Boolean(state.reading));
let modeUI,composerRun,interrupting=false;
const cameraRequest=initCamera(()=>state.csrf,notice);
state.conversation = 'main';
state.generation = 0;
initViewportDiagnostics(()=>state.csrf).catch(()=>{});
try { state.conversation = sessionStorage.getItem('roche-conversation') || 'main'; } catch {}
const drafts = new Map();
const inputAutosize=initTextareaAutosize(input,{maximum:()=>matchMedia('(max-width:680px)').matches?120:164});
function restoreComposerDraft() {
  input.value = drafts.get(state.conversation) ?? readDraft(state.conversation);
  inputAutosize.resize();
}
restoreComposerDraft();
input.addEventListener('input',()=>{saveDraft(state.conversation,input.value);});
const imageDrafts=new Map(),attachmentDrafts=new Map();let readingAttachments=false;
configureMessageActions({ isBusy:() => state.busy || Boolean(state.activeId),getToken:()=>state.csrf,regenerate:turn => send(turn.id,turn.revision),mutate:async data => {
  if(data.conversation && data.conversation!==state.conversation)throw Error('聊天窗口已改变，请重新打开这条消息。');
  closeThinking();
  const response = await request('/api/messages',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':state.csrf},body:JSON.stringify({...data,conversation:data.conversation||state.conversation})});
  const result = await response.json();
  state.reading=null;state.generation++; state.turns = []; state.loaded = false; state.hasMore = false; await refresh();
  return result;
},saveMemory:async data=>{
  const targetConversation=data.conversation||state.conversation;
  const response=await request('/api/story-memory',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':state.csrf},body:JSON.stringify({...data,conversation:targetConversation,action:'enqueue-selection'})});
  const result=await response.json();refreshIndicators();return result.result;
},getConversation:()=>state.conversation,memoryJobs:async conversation=>(await request('/api/story-memory-jobs?conversation='+encodeURIComponent(conversation))).json() });
initSpace({ profile,getToken:() => state.csrf,getConversation:() => state.conversation,getBusy:() => state.busy,
  onConversationRemoved:id => { state.generation++; state.conversation = id;state.mode=null; state.turns = []; state.loaded = false; state.hasMore = false; restoreComposerDraft(); try { sessionStorage.setItem('roche-conversation',id); } catch {} refresh().catch(() => {}); },
  onSettingsSaved:() => { render(); controls(); },selectConversation:async id => {
    if (state.busy) return;
    closeThinking();
    $('#chat-list-view').hidden = true; $('#home-view').hidden = true; $('#space-view').hidden = true; $('#chat-view').hidden = false;
    state.reading=null;state.generation++; drafts.set(state.conversation,input.value);saveDraft(state.conversation,input.value); state.conversation = id; restoreComposerDraft();
    try { sessionStorage.setItem('roche-conversation',id); } catch {}
    state.turns = []; state.hasMore = false; state.loaded = false;state.mode=null; characterCount.textContent='…'; render(); controls();
    try { await refresh(); bottom(); } catch (error) { notice(error.message); }
  },
});
const wechatUI=initWechat({getToken:()=>state.csrf,getConversation:()=>state.conversation,onBack:()=>navigate('home')});
initPhone({conversation:()=>state.conversation,csrf:()=>state.csrf,isBusy:()=>state.busy||Boolean(state.activeId)});
initConversationHub({getConversation:()=>state.conversation,openFeature:(feature,conversation)=>{
 if(feature==='writing'){openWritingInvitations(conversation);openSettings('behavior');return;}
 if(feature==='phone'){document.dispatchEvent(new CustomEvent('roche-open-phone',{detail:{conversation}}));return;}
 navigate(feature,{conversation});
}});
initMobile();
initHome();paintIcons();
const {paint:paintImageDraft}=initChatExtras({images:imageDrafts,attachments:attachmentDrafts,conversation:()=>state.conversation,onReading:value=>{readingAttachments=value;controls();},notify:notice,onChange:controls,getToken:()=>state.csrf,onSend:(a,id)=>{if(id!==state.conversation)throw Error('聊天窗口已改变，请重新选择位置。');if(state.busy||state.activeId||!state.configured)throw Error('请等待当前回复结束后再发送。');send(undefined,undefined,a);}});
const stopButton=uiTextDyn(el('button','text-button stop-generation'),()=>uiT('■ 停止'));stopButton.type='button';uiAttrDyn(stopButton,"aria-label",()=>uiT('停止生成'));stopButton.hidden=true;$('#send-button').before(stopButton);
stopButton.onclick=async()=>{stopButton.disabled=true;uiTextDyn(stopButton,()=>uiT('停止中…'));try{await request('/api/chat/stop',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':state.csrf},body:JSON.stringify({id:state.sendingId || state.activeId,conversation:state.conversation})});if(!state.busy)await refresh();}catch(e){notice(e.message);}finally{stopButton.disabled=false;uiTextDyn(stopButton,()=>uiT('■ 停止'));controls();}};
const searchButton=el('button','icon-button chat-search-button');searchButton.type='button';uiAttrDyn(searchButton,"aria-label",()=>uiT('查找本对话'));uiAttrDyn(searchButton,'title',()=>uiT('查找本对话'));searchButton.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>';$('.chat-header .settings-trigger').before(searchButton);
const characterCount=el('span','chat-character-count','0');uiAttrDyn(characterCount,'title',()=>uiT('本对话双方累计字数（含标点，不含空白、思考摘要及已删除消息）'));$('.chat-toolbar').before(characterCount);
modeUI=initModes({getToken:()=>state.csrf,getConversation:()=>state.conversation,isReady:()=>state.loaded,isBusy:()=>state.busy||Boolean(state.activeId),onSelected:mode=>{updateConversationBadge(mode.conversation,mode);if(mode.conversation===state.conversation){state.mode=mode;controls();render();}},onLibrarySaved:()=>{refresh().catch(()=>{});loadConversations().catch(()=>{});}});
const searchDialog=el('dialog','chat-search-dialog');searchDialog.setAttribute('aria-labelledby','chat-search-title');searchDialog.innerHTML="<div class=\"dialog-heading\"><h2 id=\"chat-search-title\"><span data-i18n=\"查找本对话\">查找本对话</span></h2><button class=\"text-button\" id=\"close-search\"><span data-i18n=\"关闭\">关闭</span></button></div><form id=\"chat-search-form\"><label class=\"name-field\"><span data-i18n=\"关键词\">关键词</span><input id=\"chat-search-input\" type=\"search\" placeholder=\"输入人物、地点或一句话…\" data-i18n-placeholder=\"输入人物、地点或一句话…\" maxlength=\"100\" autocomplete=\"off\" autofocus required></label><button class=\"primary-button\"><span data-i18n=\"查找\">查找</span></button></form><div id=\"chat-search-results\" role=\"status\"></div>";document.body.append(searchDialog);searchButton.onclick=()=>searchDialog.showModal();$('#close-search').onclick=()=>searchDialog.close();
let searchSerial=0;
$('#chat-search-form').onsubmit=async e=>{e.preventDefault();const serial=++searchSerial,conversation=state.conversation,query=$('#chat-search-input').value.trim(),root=$('#chat-search-results');uiTextDyn(root,()=>uiT('正在查找…'));try{const result=await request('/api/messages/search?conversation='+encodeURIComponent(conversation)+'&q='+encodeURIComponent(query)).then(r=>r.json());if(serial!==searchSerial||conversation!==state.conversation)return;root.replaceChildren();for(const t of result.turns){root.append(uiTextDyn(el('p','day-separator'),()=>dateLabel(t.created_at)));for(const role of ['user','assistant']){const text=t[role+'_text'];if(t[role+'_deleted']||!text||!text.toLocaleLowerCase().includes(query.toLocaleLowerCase()))continue;const b=el('button','search-message-result');b.type='button';b.append(el('small','',role==='user'?profile.userName:profile.companionName),el('span','preserve',searchExcerpt(text.replaceAll(BREAK,' '),query)));b.onclick=()=>openSearchMessage(t,role,conversation);root.append(b,makeLocateButton(t,role,conversation));}}if(!result.turns.length)uiTextDyn(root,()=>uiT('没有找到。'));}catch(e){if(serial===searchSerial)uiTextDyn(root,()=>uiT(e.message));}};
function searchExcerpt(text,query){const index=text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()),start=Math.max(0,index-100),end=Math.min(text.length,start+420);return (start?'…':'')+text.slice(start,end)+(end<text.length?'…':'');}
const sourceDialog=el('dialog','search-source-dialog');sourceDialog.innerHTML="<div class=\"dialog-heading\"><h2><span data-i18n=\"消息原文\">消息原文</span></h2><button type=\"button\" class=\"text-button\"><span data-i18n=\"返回结果\">返回结果</span></button></div><p class=\"settings-help\"><span data-i18n=\"选中文字，可整理为记忆卡。\">选中文字，可整理为记忆卡。</span></p><div class=\"search-source-content\"></div>";document.body.append(sourceDialog);
sourceDialog.querySelector('button').onclick=()=>sourceDialog.close();
sourceDialog.addEventListener('close',()=>{getSelection()?.removeAllRanges();sourceDialog.querySelector('.search-source-content').replaceChildren();});
function openSearchMessage(turn,role,conversation){
 if(conversation!==state.conversation)return;
 const root=sourceDialog.querySelector('.search-source-content'),bubble=el('div','bubble preserve',role==='assistant'?plainReply(turn.assistant_text):turn.user_text);
 messageAttachments(bubble,turn,role);
 root.replaceChildren(el('p','message-meta',dateLabel(turn.created_at)+' · '+(role==='user'?profile.userName:profile.companionName)),bubble);
 const context=uiTextDyn(el('button','text-button search-context-button'),()=>uiT('查看上下文'));context.type='button';
 context.onclick=()=>openSearchContext(turn,role,conversation,context);
 root.prepend(makeLocateButton(turn,role,conversation));root.append(context);uiTextDyn(sourceDialog.querySelector('h2'),()=>uiT('消息原文'));
 registerMemorySource(bubble,turn,role,conversation);sourceDialog.showModal();sourceDialog.scrollTop=0;
}
function makeLocateButton(turn,role,conversation){
 const b=uiTextDyn(el('button','text-button locate-message-button'),()=>uiT('定位到原文'));b.type='button';b.onclick=()=>locateMessage(turn,role,conversation,b);return b;
}
let locateSerial=0;
async function locateMessage(target,role,conversation,button){
 if(conversation!==state.conversation)return;
 if(state.busy||state.activeId){notice('请等当前回复结束后再定位历史消息。');return;}
 const serial=++locateSerial,generation=state.generation;button.disabled=true;uiTextDyn(button,()=>uiT('正在定位…'));
 try{
  const data=await request('/api/messages/context?conversation='+encodeURIComponent(conversation)+'&id='+encodeURIComponent(target.id)).then(r=>r.json());
  if(serial!==locateSerial||generation!==state.generation||conversation!==state.conversation)return;
  const turn=data.turns.find(t=>t.id===target.id);if(!turn||turn[role+'_deleted'])throw Error('这条消息已删除，请重新查找。');
  state.reading={...data,conversation,targetId:target.id,role};
  sourceDialog.close();searchDialog.close();getSelection()?.removeAllRanges();
  $('#chat-list-view').hidden=true;$('#home-view').hidden=true;$('#space-view').hidden=true;$('#chat-view').hidden=false;
  render();
  requestAnimationFrame(()=>{const article=[...messages.querySelectorAll('.turn')].find(n=>n.dataset.id===target.id);const row=article?.querySelector('.message.'+role);row?.scrollIntoView({block:'center'});row?.focus({preventScroll:true});});
 }catch(error){notice(error.message);}finally{button.disabled=false;uiTextDyn(button,()=>uiT('定位到原文'));}
}
function exitHistory(){locateSerial++;state.reading=null;render();bottom();}
let contextSerial=0,contextConversation=null;
document.addEventListener('roche-memory-source',event=>{const {conversation,turnId,role}=event.detail;contextConversation=conversation;sourceDialog.showModal();const button=uiTextDyn(el('button','text-button'),()=>uiT('查看上下文'));sourceDialog.querySelector('.search-source-content').replaceChildren(button);openSearchContext({id:turnId},role,conversation,button);});
document.addEventListener('roche-plot-source',event=>{const {conversation,turnId,role}=event.detail;contextConversation=conversation;sourceDialog.showModal();const button=uiTextDyn(el('button','text-button'),()=>uiT('查看上下文'));sourceDialog.querySelector('.search-source-content').replaceChildren(button);openSearchContext({id:turnId},role,conversation,button);});
sourceDialog.addEventListener('close',()=>contextSerial++);
async function openSearchContext(target,role,conversation,button){
 const serial=++contextSerial;contextConversation=conversation;button.disabled=true;uiTextDyn(button,()=>uiT('正在定位…'));
 try{
  const data=await request('/api/messages/context?conversation='+encodeURIComponent(conversation)+'&id='+encodeURIComponent(target.id)).then(r=>r.json());
  if(serial!==contextSerial||conversation!==contextConversation||!sourceDialog.open)return;
  if(data.error)throw Error(data.error);
  getSelection()?.removeAllRanges();
  const root=sourceDialog.querySelector('.search-source-content');root.replaceChildren();uiTextDyn(sourceDialog.querySelector('h2'),()=>uiT('对话上下文'));
  const navigation=(turn,label)=>{const b=uiText(el('button','text-button search-context-button'),label);b.type='button';b.onclick=()=>openSearchContext(turn,'user',conversation,b);return b;};
  if(data.hasBefore)root.append(navigation(data.turns[0],'查看更早的对话'));
  let anchor;
  for(const turn of data.turns){
   for(const side of ['user','assistant']){
    if(turn[side+'_deleted']||!(turn[side+'_text']||(side==='user'?(turn.attachment_json||turn.attached_image):turn.assistant_attachment_json)))continue;
    const hit=turn.id===target.id&&side===role;
    const row=el('section',hit?'search-context-target':'search-context-row');
    row.append(uiTextDyn(el('p','message-meta'),()=>dateLabel(turn.created_at)+' · '+(side==='user'?profile.userName:profile.companionName)+(hit?uiT(' · 定位消息'):'')));
    const bubble=el('div','bubble preserve',side==='assistant'?plainReply(turn.assistant_text):turn.user_text);messageAttachments(bubble,turn,side);registerMemorySource(bubble,turn,side,conversation);row.append(bubble);root.append(row);if(hit)anchor=row;
   }
  }
  if(data.hasAfter)root.append(navigation(data.turns.at(-1),'查看更晚的对话'));
  requestAnimationFrame(()=>{if(serial===contextSerial&&sourceDialog.open)anchor?.scrollIntoView({block:'center'});});
 }catch(error){if(serial===contextSerial){button.disabled=false;uiTextDyn(button,()=>uiT('重试查看上下文'));button.title=error.message;}}
}
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
let theme = 'system';
try { theme = localStorage.getItem('roche-theme') || 'system'; } catch {}
if (!['light', 'dark', 'system'].includes(theme)) theme = 'system';
function applyTheme() {
  const resolved = theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : theme;
  document.documentElement.dataset.theme = resolved;
  $('meta[name=theme-color]').content = resolved === 'dark' ? '#121117' : '#F5F3EF';
  document.querySelectorAll('input[name=theme]').forEach(radio => radio.checked = radio.value === theme);
}
applyTheme(); systemTheme.addEventListener('change', applyTheme);
document.querySelectorAll('input[name=theme]').forEach(radio => radio.addEventListener('change', () => {
  theme = radio.value; try { localStorage.setItem('roche-theme', theme); } catch {} applyTheme();
}));
initSpeech(()=>state.csrf);
configureSettings({ getToken: () => state.csrf,getConversation:()=>state.conversation, onChange: () => { render(); controls(); } });
$('#settings-dialog').addEventListener('click', event => { if (event.target === event.currentTarget) {
  const rect = event.currentTarget.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) event.currentTarget.close();
} });
const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
const unreadReplies = new Set();
// Turns already on screen: only a turn that newly arrives at the end gets the entry motion.
let shownTurns=new Set(),shownConversation=null;
function updateUnreadButton() {
  if (!state.loaded) unreadReplies.clear();
  const visible = !$('#chat-view').hidden && !document.hidden;
  const edge = scroller.getBoundingClientRect().bottom;
  let unreadBelow = false;
  for (const id of unreadReplies) {
    const article = [...messages.querySelectorAll('.turn')].find(node => node.dataset.id === id);
    const reply = article?.querySelector('.message.assistant');
    if (!reply) { unreadReplies.delete(id); continue; }
    if (visible && (nearBottom() || reply.getBoundingClientRect().bottom <= edge + 2)) unreadReplies.delete(id);
    else if (reply.getBoundingClientRect().bottom > edge + 2) unreadBelow = true;
  }
  $('#scroll-bottom').hidden = !state.reading && !unreadBelow;
}
function bottom() { if(state.reading)return;scroller.scrollTop = scroller.scrollHeight; updateUnreadButton(); }
$('#scroll-bottom').addEventListener('click',()=>state.reading?exitHistory():bottom());
function navigate(feature,options={}) {
  if(feature==='wechat'){wechatUI.open(options.conversation||state.conversation);return;}
  wechatUI.close();
  if (feature === 'chat') { openChatList(); return; }
  if (feature === 'home') {
    loadHomeReminders();
    $('#chat-list-view').hidden = true;
    $('#space-view').hidden = true;
    $('#home-view').hidden = feature !== 'home'; $('#chat-view').hidden = feature !== 'chat';
    $('#home-view').scrollTop = 0;
    $('#chat-nav').classList.toggle('selected', feature === 'chat');
    if (feature === 'chat') { $('#chat-nav').setAttribute('aria-current', 'page'); bottom(); }
    else $('#chat-nav').removeAttribute('aria-current');
  } else if (['plot-threads','memory','notes','calendar','diary','album','anniversaries','activity','tools','statistics','phonograph','calls'].includes(feature)) {
    $('#chat-nav').classList.remove('selected'); $('#chat-nav').removeAttribute('aria-current'); openSpace(feature,options);
  } else {
    const content = { diary: ['随笔', '读他愿意留下的第一人称文字。'], album: ['相册', '收起聊天中的照片与共同影像。'], anniversaries: ['纪念日', '记住你亲手选定的日子。'] }[feature];
    uiText($('#feature-title'),content[0]); uiText($('#feature-description'),content[1]); $('#feature-dialog').showModal();
  }
}
document.querySelectorAll('[data-feature]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.feature)));
initEdgeBack(navigate);
$('#close-feature').addEventListener('click', () => $('#feature-dialog').close());
scroller.addEventListener('scroll', updateUnreadButton);
function notice(text = '') { uiTextDyn($('#notice'),()=>typeof text==='function'?text():uiT(text)); $('#notice').hidden = !text; }
function showMemorySaved(entry){
 let root=$('#memory-notifications');if(!root){root=el('section','memory-notifications');root.id='memory-notifications';root.setAttribute('aria-live','polite');document.body.append(root);}
 const card=el('article','memory-saved');card.append(uiTextDyn(el('strong',''),()=>entry.data.status==='approved'?uiT('记忆已更新'):uiT('记忆待你确认')),el('p','',entry.data.text));
 const undo=uiTextDyn(el('button','text-button'),()=>uiT('撤销')),close=uiTextDyn(el('button','text-button'),()=>uiT('知道了'));
 undo.onclick=async()=>{undo.disabled=true;try{await request('/api/memory/undo',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':state.csrf},body:JSON.stringify({id:entry.id,revision:entry.revision})});card.remove();}catch(e){undo.disabled=false;card.append(el('p','',e.message));}};close.onclick=()=>card.remove();const view=uiTextDyn(el('button','text-button'),()=>entry.data.status==='draft'?uiT('去确认'):uiT('查看 Memory'));view.onclick=()=>{document.dispatchEvent(new CustomEvent('roche-open-memory',{detail:entry.data.status==='draft'?'draft':'card'}));card.remove();};card.append(undo,view,close);root.append(card);
}
function syncComposerControls() {
  $('#send-button').hidden=!stopButton.hidden && !(state.mode?.naturalChat && (input.value.trim() || imageDrafts.has(state.conversation) || attachmentDrafts.has(state.conversation)));
  $('#send-button').disabled = readingAttachments || input.disabled || interrupting || ((state.busy || Boolean(state.activeId)) && !(state.mode?.naturalChat && composerRun)) || (!input.value.trim() && !imageDrafts.has(state.conversation) && !attachmentDrafts.has(state.conversation));
}
function controls() {
  const last=state.turns.at(-1);$('#continue-button').disabled=!state.loaded||!state.configured||state.busy||Boolean(state.activeId)||readingAttachments||!last||last.status!=='complete'||last.assistant_deleted||!(last.assistant_text?.trim()||last.assistant_attachment_json);
  modeUI?.sync(state.mode);
  const face=document.querySelector('.chat-header .header-avatar');if(face){const source=state.mode?.modeAvatar||profile.companionAvatar;if(face._source!==source){face.replaceChildren(...avatar('companion','',{name:profile.companionName,avatar:source}).childNodes);face._source=source;}}
  stopButton.hidden=!(state.busy || (state.activeId && state.turns.some(t=>t.id===state.activeId)));
  $('#new-conversation').disabled = state.busy;
  input.disabled = !state.configured || !state.loaded;
  syncComposerControls();
  uiTextDyn($('#connection-status'),()=>state.busy || state.activeId ? uiT('正在回复…') : state.subscriptionBlocked ? uiT('订阅需重新登录') : state.configured ? uiT('已连接') : uiT('未配置'));
  uiTextDyn($('#reply-status'),()=>state.busy || state.activeId ? uiT("{v0} 正在回复…",{v0:profile.companionName}) : '');
}
const subscriptionAlert=initSubscriptionAlert({onChange:blocked=>{state.subscriptionBlocked=blocked;controls();}});
function resizeInput() {
  const follow=nearBottom(),saved=scroller.scrollTop;
  inputAutosize.resize();
  syncComposerControls();scroller.scrollTop=follow?scroller.scrollHeight:saved;
}
initComposerInput(input,{update:resizeInput,submit:()=>{if(!$('#send-button').disabled)$('#composer').requestSubmit();}});
resizeInput();
function el(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
function dateLabel(date) {
  const parsed = new Date(date); return new Intl.DateTimeFormat(uiLocale(), { timeZone:'Australia/Melbourne',month: 'long', day: 'numeric', year: 'numeric' }).format(parsed);
}
function timeLabel(date) { return new Intl.DateTimeFormat(uiLocale(), { timeZone:'Australia/Melbourne',hour: '2-digit', minute: '2-digit', hourCycle:'h23' }).format(new Date(date)); }
function messageAttachments(bubble,turn,role,segment){
  const items=[];
  if(role==='user'&&turn.attached_image)items.push({kind:'image',image:turn.attached_image});
  try{const a=JSON.parse((role==='user'?turn.attachment_json:turn.assistant_attachment_json)||'null');if(a)items.push(...(a.kind==='bundle'?a.items:[a]));}catch{}
  const visible=segment===undefined?items:items.filter(item=>(item.segment??0)===segment);
  if(!visible.length)return;
  const group=el('div','sent-attachments');
  for(const item of visible){
    if(item.kind==='image'){const img=el('img','chat-attached-image');img.loading='lazy';img.decoding='async';img.src=item.image;uiAttrDyn(img,'alt',()=>role==='user'?uiT('我的消息中的图片'):uiT('回复中的图片'));img.onclick=()=>openPhoto(item.image);group.append(img);}
    else group.append(attachmentCard(item));
  }
  bubble.prepend(group);
}
function paintNatural(root,turn,identity){
  const parts=splitReply(turn.assistant_text,turn.status==='pending');
  if(!parts.length&&turn.assistant_attachment_json)parts.push('');
  const signature=JSON.stringify([parts,turn.status,turn.stop_reason,turn.replied_at,turn.assistant_attachment_json]);if(root._naturalSignature===signature)return;
  root._naturalSignature=signature;
  if(!root.classList.contains('natural-messages')){root.replaceChildren();root.classList.add('natural-messages');}
  root.dataset.naturalReply=turn.id;
  root.querySelectorAll(':scope > .natural-pending,:scope > .message-meta').forEach(n=>n.remove());
  const rows=[...root.querySelectorAll(':scope > .message')];
  parts.forEach((text,i)=>{let row=rows[i];if(!row){row=el('div','message assistant');row.append(avatar('companion','message-avatar',identity),el('div','bubble'));root.append(row);}
    const bubble=row.querySelector('.bubble');if(bubble._text!==text||bubble._attachments!==turn.assistant_attachment_json){renderMarkdown(bubble,text);messageAttachments(bubble,turn,'assistant',i);bubble._text=text;bubble._attachments=turn.assistant_attachment_json;}
    if(turn.status==='complete'&&!row.dataset.actions){attachMessageActions(row,bubble,turn,'assistant',i);row.dataset.actions='true';}
  });rows.slice(parts.length).forEach(n=>n.remove());
  if(turn.status==='pending'){const dots=el('div','pending-dots natural-pending');uiAttrDyn(dots,"aria-label",()=>uiT('正在输入'));for(let i=0;i<3;i++)dots.append(el('i'));root.append(dots);}
  else if(turn.replied_at){
    const label=identity.name+' · '+timeLabel(turn.replied_at);
    root.append(el('div','message-meta natural-time-desktop',label));
    root.querySelectorAll('.natural-time-mobile').forEach(n=>n.remove());
    const bar=root.querySelector(':scope > .message:last-of-type .message-quick-actions')||[...root.querySelectorAll('.message-quick-actions')].at(-1);
    if(bar)bar.prepend(el('span','natural-time-mobile',label));
  }
  if(turn.stop_reason==='user_stopped')root.append(uiTextDyn(el('div','message-meta'),()=>uiT('已停止生成')));
  if(turn.stop_reason==='max_tokens')root.append(uiTextDyn(el('div','message-meta'),()=>uiT('回复达到长度上限，可以请他继续。')));
}
function readingAnchor(){const top=scroller.getBoundingClientRect().top;const node=[...messages.querySelectorAll('.turn')].find(n=>n.getBoundingClientRect().bottom>top);return {id:node?.dataset.id,offset:node?node.getBoundingClientRect().top-top:0,scroll:scroller.scrollTop};}
function restoreReading(a){const node=[...messages.querySelectorAll('.turn')].find(n=>n.dataset.id===a.id);scroller.scrollTop=node?scroller.scrollTop+node.getBoundingClientRect().top-scroller.getBoundingClientRect().top-a.offset:a.scroll;}
function render() {
  const anchor=readingAnchor();
  paintImageDraft();

  if(state.reading?.conversation!==state.conversation)state.reading=null;
  const reading=state.reading,visibleTurns=reading?reading.turns:state.turns;
  messages.replaceChildren(); let previousDay,boundaryShown = false;
  if(reading){const bar=el('div','history-location-bar');bar.append(uiTextDyn(el('span',''),()=>uiT('正在查看历史原文')));const back=uiTextDyn(el('button','text-button'),()=>uiT('回到最新消息'));back.type='button';back.onclick=exitHistory;bar.append(back);messages.append(bar);}
  for (const turn of visibleTurns) {
    const identity = {name:profile.companionName,avatar:state.mode?.modeAvatar||profile.companionAvatar};
    const day = dateLabel(turn.created_at);
    if (day !== previousDay) { messages.append(uiTextDyn(el('div', 'day-separator'),()=>dateLabel(turn.created_at))); previousDay = day; }
    const article = el('article', 'turn'); article.dataset.id = turn.id;
    if (!turn.proactive && !turn.continuation && !turn.user_deleted) { const user = el('div', 'message user'),bubble = el('div','bubble',turn.user_text); user.append(avatar('user', 'message-avatar'), bubble, el('div', 'message-meta', `${profile.userName} · ${timeLabel(turn.created_at)}`)); messageAttachments(bubble,turn,'user');attachMessageActions(user,bubble,turn,'user'); article.append(user); }
    if (!turn.assistant_deleted && (turn.status === 'complete' || turn.status === 'pending' || turn.assistant_text)) {
      const assistant = el('div', 'message assistant'); const bubble = el('div', 'bubble'); bubble.dataset.reply = turn.id;
      if (turn.assistant_text) renderMarkdown(bubble,plainReply(turn.assistant_text,turn.status==='pending'));
      else if(turn.status==='pending') { const dots = el('span', 'pending-dots'); uiAttrDyn(dots,"aria-label",()=>uiT('正在等待回复')); for (let i = 0; i < 3; i++) dots.append(el('i')); bubble.append(dots); }
      messageAttachments(bubble,turn,'assistant');
      assistant.append(avatar('companion', 'message-avatar',identity), bubble);
      if (turn.replied_at) assistant.append(el('div', 'message-meta', `${identity.name} · ${timeLabel(turn.replied_at)}`));
      if (turn.stop_reason === 'max_tokens') assistant.append(uiTextDyn(el('div','message-meta'),()=>uiT('这条回复达到长度上限，可以请 Claude 继续。')));
      if (turn.stop_reason === 'user_stopped') assistant.append(uiTextDyn(el('div','message-meta'),()=>uiT('已停止生成 · 保留收到的内容')));
      article.append(assistant);
      const natural=turn.naturalChat;
      if(natural)paintNatural(assistant,turn,identity);
      else if (turn.status === 'complete') {attachMessageActions(assistant,bubble,turn,'assistant');}
    }
    if(!turn.assistant_deleted&&(turn.hasThinking||turn.hasMonologue||turn.thinking_json||turn.monologue_json))attachThinking(article,turn);
    if (turn.status === 'failed') {
      const error = uiTextDyn(el('div','failed'),()=>turn.error || uiT('回复未完成。'));
      if (turn.id === state.turns.at(-1)?.id || turn.regenerating) { const retry = uiTextDyn(el('button','retry-button'),()=>uiT('重试')); retry.disabled = state.busy || Boolean(state.activeId); retry.addEventListener('click', () => turn.regenerating ? send(turn.id,turn.revision) : send(turn.id)); error.append(retry); }
      article.append(error);
    }
    if(reading?.targetId===turn.id){const row=article.querySelector('.message.'+reading.role);if(row){row.classList.add('located-message');row.tabIndex=-1;}}
    if(!reading&&shownConversation===state.conversation&&!shownTurns.has(turn.id)&&visibleTurns.slice(-2).includes(turn))article.classList.add('turn-enter');
    messages.append(article);
  }
  if(reading?.hasAfter){const newer=makeLocateButton(reading.turns.at(-1),'assistant',state.conversation);uiTextDyn(newer,()=>uiT('查看后面的对话 ↓'));newer.onclick=()=>{const t=reading.turns.at(-1);locateMessage(t,t.assistant_deleted?'user':'assistant',state.conversation,newer);};messages.append(newer);}
  $('#empty-state').hidden = !state.loaded || visibleTurns.length > 0;
  $('#load-older').hidden = !(reading?reading.hasBefore:state.hasMore);
  restoreReading(anchor);readingPosition.sync();
  if(!reading&&state.loaded){shownTurns=new Set(visibleTurns.map(t=>t.id));shownConversation=state.conversation;}
  updateUnreadButton();
}
async function request(url, options) {
  const response = await fetch(url, options);
  if(response.status===401)location.replace('/login');
  if (!response.ok) { const data = await response.json(); throw new Error(data.error || '暂时无法连接。'); }
  return response;
}
async function refresh() {
  refreshIndicators();
  const conversation = state.conversation;
  const generation = state.generation;
  const version=state.loaded&&state.versionConversation===conversation&&state.messageVersion?'&version='+encodeURIComponent(state.messageVersion):'';
  const [status, history] = await Promise.all([request('/api/status').then(r => r.json()), request(`/api/messages?conversation=${encodeURIComponent(conversation)}${version}`).then(r => r.json()).catch(error => { if (error.message === '对话不存在。') return {removed:true}; throw error; })]);
  subscriptionAlert.update(status.subscriptionHealth);
  if (conversation !== state.conversation || generation !== state.generation) return;
  if (history.removed) {
    state.turns = []; state.hasMore = false; state.loaded = false; render();
    const choices = await loadConversations();
    if (conversation !== state.conversation || !choices.length) return;
    state.generation++; state.conversation = choices[0].id;state.mode=null; restoreComposerDraft();
    try { sessionStorage.setItem('roche-conversation',state.conversation); } catch {}
    await refresh(); if (!$('#chat-view').hidden) await openChatList(); return;
  }
  const wasBottom = nearBottom();
  state.csrf = status.csrfToken; state.configured = status.configured; state.activeId = history.activeId;
  let budgetNote=$('#budget-notice');
  if(!budgetNote){budgetNote=document.createElement('aside');budgetNote.id='budget-notice';budgetNote.className='budget-toast';budgetNote.setAttribute('role','status');document.body.append(budgetNote);}
  const budget=status.budget,key=budget?.warning?'roche-budget-ack:'+budget.month+':'+budget.limit+':'+(budget.overBudget?'over':'near'):'';
  let acknowledged=budgetNote.dataset.ack===key;try{acknowledged=acknowledged||localStorage.getItem(key)==='yes';}catch{}
  budgetNote.hidden=!key||acknowledged;
  if(key&&!acknowledged){const copy=document.createElement('span');uiTextDyn(copy,()=>(budget.overBudget?uiT('本月已达到 '):uiT('本月估算接近 '))+budget.limit+uiT(' 美元预算。')+(budget.enforced?uiT('已开启费用预算拦截。'):uiT('当前仅提醒。'))+uiT('详见设置 → 用量。'));const close=document.createElement('button');close.type='button';close.className='text-button';uiTextDyn(close,()=>uiT('知道了'));close.onclick=()=>{budgetNote.dataset.ack=key;try{localStorage.setItem(key,'yes');}catch{}budgetNote.hidden=true;};budgetNote.replaceChildren(copy,close);}
  const profileChanged = await syncSettings(status);
  if (conversation !== state.conversation || generation !== state.generation) return;
  state.messageVersion=history.version;state.versionConversation=conversation;
  if(history.unchanged){
    uiTextDyn($('#model-name'),()=>status.model||uiT('尚未配置'));uiTextDyn($('#model-state'),()=>state.subscriptionBlocked?uiT('需重新登录'):status.configured?uiT('已配置'):uiT('未配置'));
    if(profileChanged)render();controls();return;
  }
  const revised = state.historyRevision !== history.revision;
  if(revised&&state.reading){state.reading=null;locateSerial++;}
  characterCount.textContent=Number(history.characterCount??0).toLocaleString('en-US');uiAttrDyn(characterCount,"aria-label",()=>uiT('双方累计 ')+(history.characterCount??0)+uiT(' 字'));
  state.persona = history.persona;
  const modeChanged=state.mode?.modeAvatar!==history.mode?.modeAvatar;
  if(!state.mode||history.mode?.revision>=state.mode.revision)state.mode=history.mode;
  updateConversationBadge(conversation,state.mode);
  const older = revised ? [] : state.turns.filter(turn => turn.seq < (history.turns[0]?.seq || 0));
  state.historyRevision = history.revision;
  const nextTurns = [...older, ...history.turns];
  if (state.loaded) for (const turn of nextTurns) {
    const previous = state.turns.find(item => item.id === turn.id);
    if (!turn.assistant_deleted && turn.assistant_text && turn.assistant_text !== previous?.assistant_text) unreadReplies.add(turn.id);
  }
  const changed = !state.loaded || modeChanged || profileChanged || JSON.stringify(state.turns) !== JSON.stringify(nextTurns);
  state.turns = nextTurns; state.hasMore = older.length ? state.hasMore : history.hasMore; state.loaded = true;
  uiTextDyn($('#model-name'),()=>status.model || uiT('尚未配置')); uiTextDyn($('#model-state'),()=>state.subscriptionBlocked ? uiT('需重新登录') : status.configured ? uiT('已配置') : uiT('未配置'));
  controls(); if (changed) render(); if (changed && wasBottom) bottom();
  if (!status.configured) notice('请先填写本地连接配置，再重新启动 Roche Limit。');
}
$('#load-older').addEventListener('click', async () => {
  const button = $('#load-older');
  if(state.reading){const t=state.reading.turns[0];await locateMessage(t,t.user_deleted||t.continuation||t.proactive?'assistant':'user',state.conversation,button);uiTextDyn(button,()=>uiT('加载更早的消息'));return;}
  button.disabled = true;
  try {
    const anchor=readingAnchor();
    const conversation = state.conversation;
    const data = await request(`/api/messages?conversation=${encodeURIComponent(conversation)}&before=${state.turns[0].seq}`).then(r => r.json());
    if (conversation !== state.conversation) return;
    state.turns.unshift(...data.turns); state.hasMore = data.hasMore; render(); restoreReading(anchor);
  } catch (error) { notice(error.message); } finally { button.disabled = false; }
});
function upsert(turn) { const index = state.turns.findIndex(item => item.id === turn.id); if (index < 0) state.turns.push(turn); else state.turns[index] = turn; }
async function send(retryId,regenerateRevision,locationMessage,continuation=false) {
  if (state.busy || state.activeId || readingAttachments) return;
  const image=continuation||locationMessage?undefined:imageDrafts.get(state.conversation),attachment=continuation?undefined:locationMessage||attachmentDrafts.get(state.conversation),text=continuation?'':input.value.trim();if(!continuation&&!retryId&&!text&&!image&&!attachment)return;
  if(state.reading)exitHistory();
  const id = retryId || uuid();
  state.sendingId=id;
  state.generation++;
  state.busy = true; notice(); controls(); let accepted = Boolean(retryId);
  try {
    const response = await request('/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': state.csrf },
      body: JSON.stringify(continuation?{id,deviceId,deviceKind,continue:true,anchorId:state.turns.at(-1)?.id,anchorRevision:state.turns.at(-1)?.revision,conversation:state.conversation}:regenerateRevision !== undefined ? { id,deviceId,deviceKind,regenerate:true,revision:regenerateRevision,conversation:state.conversation } : retryId ? { id,deviceId,deviceKind, retry: true,conversation:state.conversation } : { id,deviceId,deviceKind, text,image,attachment,conversation:state.conversation }),
    });
    if (response.headers.get('content-type')?.includes('application/json')) {
      upsert((await response.json()).turn); render(); bottom(); return;
    }
    const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '', finished = false;
    function event(data) {
      const follow = nearBottom();
      if (data.type === 'accepted') {
        if(!retryId&&!locationMessage&&image){const rest=(imageDrafts.get(state.conversation)||[]).filter(x=>!image.includes(x));if(rest.length)imageDrafts.set(state.conversation,rest);else imageDrafts.delete(state.conversation);}
        if(!retryId&&!locationMessage&&attachment){const rest=(attachmentDrafts.get(state.conversation)||[]).filter(x=>!attachment.includes(x));if(rest.length)attachmentDrafts.set(state.conversation,rest);else attachmentDrafts.delete(state.conversation);}
        if (Number.isInteger(data.truncateAfter)) {
          state.turns=state.turns.filter(turn=>turn.seq<=data.truncateAfter);
          const remaining=new Set(state.turns.map(turn=>turn.id));
          for(const unreadId of unreadReplies)if(!remaining.has(unreadId))unreadReplies.delete(unreadId);
        }
        accepted = true; upsert(data.turn); if (!continuation && !retryId && !locationMessage && input.value.trim() === text) { input.value = '';saveDraft(state.conversation,''); } resizeInput(); render(); bottom();
      } else if(data.type==='camera_request'){cameraRequest(data);
      } else if(data.type==='tool_status'){notice(()=>uiT(data.name==='web_search'?'网页搜索':'读取网页')+' · '+uiT(data.outcome==='started'?'正在进行…':data.outcome==='failed'?'未完成':'已完成'));
      } else if(data.type==='memory_saved'){showMemorySaved(data.entry);
      } else if(data.type==='thinking'||data.type==='monologue'){
        const turn=state.turns.find(item=>item.id===id);if(!turn)return;
        const key=data.type==='monologue'?'monologue_json':'thinking_json',snapshot=JSON.parse(turn[key]||JSON.stringify({revision:turn.revision,blocks:[]}));let last=snapshot.blocks.at(-1);
        if(last?.round===data.round)last.text+=data.text;else {last={round:data.round,text:data.text};snapshot.blocks.push(last);}if(data.type==='monologue'&&data.complete!==undefined)last.complete=data.complete;turn[key]=JSON.stringify(snapshot);
        const article=[...messages.querySelectorAll('.turn')].find(n=>n.dataset.id===id);if(article&&!article.querySelector('.thinking-trigger'))attachThinking(article,turn);updateThinking(turn);
      } else if (data.type === 'delta') {
        const turn = state.turns.find(item => item.id === id); if (!turn) return;
        turn.assistant_text += data.text;
        if (data.text) unreadReplies.add(id);
        const bubble = messages.querySelector(`[data-reply="${id}"]`); if (turn.naturalChat){const root=messages.querySelector('[data-natural-reply="'+id+'"]')||bubble?.parentElement;if(root)paintNatural(root,turn,{name:profile.companionName,avatar:state.mode?.modeAvatar||profile.companionAvatar});}else if (bubble) renderMarkdown(bubble,plainReply(turn.assistant_text,turn.status==='pending'));
      } else if (data.type === 'done' || data.type === 'failed') {
        const previous = state.turns.find(item => item.id === id);
        if (data.turn.assistant_text && data.turn.assistant_text !== previous?.assistant_text) unreadReplies.add(id);
        finished = true; if(data.type==='done')notice();else if(data.turn.error)notice(data.turn.error);upsert(data.turn); render();
      }
      if (follow) bottom();
      else updateUnreadButton();
    }
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let end; while ((end = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); if (line) event(JSON.parse(line)); }
    }
    if (!finished) throw new Error('连接已中断，正在核对消息状态。');
  } catch (error) {
    notice(error.message === 'Failed to fetch' ? '暂时无法连接，请确认 Roche Limit 仍在运行。' : error.message);
    // Reconcile ambiguous network failures with the server before offering retries.
    try { await refresh(); if (!continuation && !locationMessage && !accepted && state.turns.some(turn => turn.id === id) && input.value.trim() === text) { input.value = ''; saveDraft(state.conversation,''); resizeInput(); } } catch {}
  } finally { state.busy = false;state.sendingId=null; controls(); render(); }
}
$('#composer').addEventListener('submit',async event=>{event.preventDefault();
  if(state.busy||state.activeId){
    if(!state.mode?.naturalChat||!composerRun||interrupting)return;
    interrupting=true;controls();const current=state.conversation;
    try{await request('/api/chat/stop',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':state.csrf},body:JSON.stringify({id:state.sendingId||state.activeId,conversation:current})});await composerRun;await refresh();}
    catch(e){notice(()=>uiT('未能打断回复，输入已保留：')+uiT(e.message));return;}
    finally{interrupting=false;controls();}
    if(current!==state.conversation)return;
  }
  composerRun=send();controls();try{await composerRun;}finally{composerRun=null;controls();}
});
refresh().then(async () => { bottom(); await loadConversations(); }).catch(() => { notice('无法连接到 Roche Limit，请确认程序已启动后刷新页面。'); uiTextDyn($('#connection-status'),()=>uiT('连接失败')); });
// Recover in-flight replies after refresh, and update another local browser tab.
setInterval(() => { if (!state.busy && !document.hidden) refresh().catch(() => { uiTextDyn($('#connection-status'),()=>uiT('连接中断')); }); }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !state.busy) refresh().catch(() => {}); });

function mirrorWeather(){let footer=$('#home-weather');if(!footer){footer=el('footer','home-weather');footer.id='home-weather';$('.home-content').append(footer);}footer.replaceChildren(...[...$('.private-label').childNodes].map(n=>n.cloneNode(true)));}
async function refreshWeather(){const label=$('.private-label');if(!label||document.hidden)return;try{const d=await request('/api/weather').then(r=>r.json());if(d.unavailable){uiTextDyn(label,()=>uiT('墨尔本 · 天气暂不可用'));mirrorWeather();return;}const code=d.code,word=code===0?'晴':code<=3?'多云':code<=48?'有雾':code<=67?'有雨':code<=77?'有雪':code<=82?'阵雨':code<=86?'阵雪':'雷雨';label.replaceChildren(uiTextDyn(el('strong',''),()=>uiT('墨尔本 · ')+uiT(word)+' '+Math.round(d.temperature)+'°'),el('span','',Math.round(d.low)+'° / '+Math.round(d.high)+'°'),uiTextDyn(el('small',''),()=>(d.stale?uiT('更新暂不可用 · '):'')+new Date(d.fetchedAt).toLocaleTimeString(uiLocale(),{hour:'2-digit',minute:'2-digit'})+uiT(' 更新')));const link=el('a','','Open-Meteo');link.href='https://open-meteo.com/';link.target='_blank';link.rel='noopener noreferrer';label.append(link);}catch{uiTextDyn(label,()=>uiT('墨尔本 · 天气暂不可用'));}finally{mirrorWeather();}}
onLanguageChange(mirrorWeather);refreshWeather();setInterval(refreshWeather,1800000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshWeather();});

$('#continue-button').onclick=()=>send(undefined,undefined,undefined,true);
// Keep one button and one handler as the viewport changes.
const continueMobile=matchMedia('(max-width: 680px)');
// LOOK: on phones too, 继续写 stays a small pill just above the composer.
function placeContinue(){const button=$('#continue-button');button.classList.remove('icon-button');$('.composer-footnote').prepend(button);}
continueMobile.addEventListener('change',placeContinue);placeContinue();
const conversationTitle=async()=>{const {conversations}=await request('/api/conversations').then(r=>r.json());return conversations.find(c=>c.id===state.conversation)?.title;};
initLookChat({openFeature:feature=>navigate(feature),conversationTitle});
initLookCall({companionName:()=>profile.companionName,conversationTitle});
