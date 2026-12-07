import './i18n-settings.js';
import {t,uiText,uiAttr,uiTextDyn,getLanguage,setLanguage,onLanguageChange} from './i18n.js';
// Settings → 外观 from the final LOOK design: dark-mode switches and the 11 named schemes.
// The original light/dark/system radios stay in the page (hidden) and keep driving app.js.
import {SCHEMES,schemeById,currentScheme,chooseScheme,lineIconNode} from './look.js?v=look-1';
import {followsLive,setFollowLive} from './home.js?v=look-2';
const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) uiText(n,text); return n; };

export function switchRow(label, onToggle) {
 const row = make('div', 'look-switch-row'), name = make('span', 'look-switch-label', label), sw = make('button', 'look-switch');
 sw.type = 'button'; sw.setAttribute('role', 'switch'); uiAttr(sw,'aria-label',label); sw.append(make('span', 'look-knob'));
 sw.onclick = () => onToggle(sw.getAttribute('aria-checked') !== 'true');
 row.append(name, sw);
 return {row, set(on, disabled = false) { sw.setAttribute('aria-checked', String(on)); sw.disabled = disabled; row.classList.toggle('disabled', disabled); }};
}

export function initLookSettings() {
 const panel = document.querySelector('#appearance-panel'); if (!panel || panel.querySelector('.look-appearance')) return;
 const themeSection = panel.querySelector('.theme-picker')?.closest('.settings-section');
 const radios = [...panel.querySelectorAll('input[name=theme]')];
 const pick = value => { const radio = radios.find(r => r.value === value); if (radio && !radio.checked) { radio.checked = true; radio.dispatchEvent(new Event('change')); } };
 const resolved = () => document.documentElement.dataset.theme === 'dark';
 const box = make('div', 'look-appearance');
 const languageCard=make('section','look-card look-language'),languageLabel=make('label','name-field'),language=make('select');language.id='ui-language-select';languageLabel.htmlFor=language.id;languageLabel.append(make('span','','界面语言'));uiAttr(language,'aria-label','界面语言');language.append(new Option('中文','zh'),new Option('English','en'));language.value=getLanguage();language.onchange=()=>setLanguage(language.value);onLanguageChange(()=>{language.value=getLanguage();});languageLabel.append(language);languageCard.append(languageLabel);
 const languageHelp=make('p','look-help','语言只影响此设备的界面，不会翻译聊天、故事或 Persona。');
 const modes = make('section', 'look-card look-list');
 const dark = switchRow('深色模式', on => pick(on ? 'dark' : 'light'));
 const follow = switchRow('跟随系统', on => pick(on ? 'system' : (resolved() ? 'dark' : 'light')));
 modes.append(dark.row, follow.row);
 const paintModes = () => { const value = radios.find(r => r.checked)?.value || 'system'; follow.set(value === 'system'); dark.set(resolved(), value === 'system'); };
 radios.forEach(r => r.addEventListener('change', () => queueMicrotask(paintModes)));
 new MutationObserver(paintModes).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
 const modeHelp = make('p', 'look-help', '开启「跟随系统」后，Roche 会随手机或电脑的外观自动切换深浅。');

 const caption = make('div', 'look-caption');
 const schemes = make('section', 'look-card look-schemes');
 const preview = make('div', 'look-scheme-preview'), theirs = make('div', 'look-preview-bubble theirs', '今天想吃点什么？'), mineRow = make('div', 'look-preview-row');
 mineRow.append(make('span', 'look-preview-chip', '已读'), make('span', 'look-preview-bubble mine', '都可以，你来定。'));
 preview.append(theirs, mineRow);
 const grid = make('div', 'look-scheme-grid'); grid.setAttribute('role', 'group'); uiAttr(grid,'aria-label','配色方案');
 const buttons = SCHEMES.map(scheme => {
  const button = make('button', 'look-scheme'); button.type = 'button'; button.dataset.scheme = scheme.id; uiAttr(button,'title',scheme.desc);
  const dot = make('span', 'look-scheme-dot'); dot.style.setProperty('--dot', scheme.key); dot.style.setProperty('--check', scheme.check);
  dot.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 12.5 4 4 8-9"/></svg>';
  button.append(dot, make('span', 'look-scheme-name', scheme.name));
  button.onclick = () => chooseScheme(scheme.id);
  grid.append(button); return button;
 });
 schemes.append(preview, grid);
 const schemeHelp = make('p', 'look-help', '按钮、开关、你的气泡和图标里的彩色点缀会一起换色。气泡里的字是深是浅，按气泡颜色的明度自动决定。');
 const paintSchemes = () => {
  const id = currentScheme(); uiTextDyn(caption,()=>t('配色 · {name}',{name:t(schemeById(id).name)}));
  for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.scheme === id));
 };
 document.addEventListener('roche-scheme', paintSchemes);
 const scene = make('section', 'look-card look-list'), follow2 = switchRow('首页插画跟随时间与天气', on => { setFollowLive(on); follow2.set(on); });
 scene.append(follow2.row); follow2.set(followsLive());
 const sceneHelp = make('p', 'look-help', '按墨尔本当天的日出日落划分清晨、中午、傍晚、夜晚，再按天气选晴天或雨天。关闭后，首页停在你最后用「预览下一个时刻」选中的那一幕。');
 box.append(languageCard,languageHelp,modes, modeHelp, caption, schemes, schemeHelp, scene, sceneHelp);
 if (themeSection) { themeSection.hidden = true; themeSection.before(box); } else panel.prepend(box);
 paintModes(); paintSchemes();
}

// Settings directory as in F-Settings: four groups of rows with line icons, plus two rows
// that jump to existing places (费用与后台 lives in 行为与通知, 导出备份 is the export button).
const GROUPS = [['个性化', ['appearance', 'profiles', 'persona']], ['Claude', ['model', 'behavior', 'speech']], ['连接', ['mobile']], ['数据', ['usage', 'costs', 'export']]];
const SUBTITLES = {appearance: '深浅、配色、首页插画与侧栏标题', profiles: '称呼与头像', persona: '五个相处栏位', model: '连接方式与模型', behavior: '时间戳与主动消息', speech: 'ElevenLabs 声音', mobile: '配对码与局域网访问', usage: '额度、费用与缓存', costs: '预算、缓存与后台任务', export: '把本机数据存一份'};
export function initLookDirectory({lineIconNode, openTab}) {
 const directory = document.querySelector('.settings-directory'); if (!directory || directory.dataset.look) return;
 directory.dataset.look = 'grouped';
 const rows = new Map();
 for (const button of directory.querySelectorAll(':scope > button')) {
  const tab = document.querySelector(`[data-settings-tab="${button.dataset.settingsKey}"]`);
  if (tab) rows.set(tab.dataset.settingsTab, button);
 }
 const extra = (key, title, action) => { const b = make('button'); b.type = 'button';b.dataset.settingsKey=key; b.append(make('strong', '', title), make('small', '', SUBTITLES[key]), make('span', '', '›')); b.lastChild.setAttribute('aria-hidden', 'true'); b.onclick = action; rows.set(key, b); };
 extra('costs', '费用与后台', () => openTab('behavior', '#task-settings'));
 extra('export', '导出备份', () => document.querySelector('#settings-dialog .export-backup')?.click());
 const placed = new Set();
 for (const [name, keys] of GROUPS) {
  const group = make('section', 'look-directory-group'), caption = make('h3', 'look-caption', name);
  for (const key of keys) {
   const row = rows.get(key); if (!row) continue;
   const icon = make('span', 'look-directory-icon'); icon.append(lineIconNode(key)); row.prepend(icon);
   if (SUBTITLES[key]) uiText(row.querySelector('small'),SUBTITLES[key]);
   group.append(row); placed.add(key);
  }
  if (group.children.length) directory.append(caption, group);
 }
 // Anything not in the canvas groups stays reachable at the end.
 const rest = [...rows].filter(([key]) => !placed.has(key));
 if (rest.length) { const group = make('section', 'look-directory-group'); for (const [, row] of rest) group.append(row); directory.append(group); }
}

// 相处设定: each slot shows its avatar in the row, with the slot number as a small badge.
export function initPersonaFaces() {
 const library = document.querySelector('#persona-panel .mode-library'); if (!library || library.dataset.lookFaces) return;
 library.dataset.lookFaces = 'on';
 const decorate = () => {
  for (const card of library.querySelectorAll('.mode-editor')) {
   const summary = card.querySelector('summary'), preview = card.querySelector('.mode-avatar-preview'), number = summary?.querySelector('.mode-number');
   if (!summary || !preview || summary.querySelector('.look-slot-face')) continue;
   const face = make('span', 'look-slot-face'), picture = make('span', 'look-slot-avatar');
   face.append(picture); if (number) face.append(number); summary.prepend(face);
   const sync = () => picture.replaceChildren(...[...preview.childNodes].map(n => n.cloneNode(true)));
   sync(); new MutationObserver(sync).observe(preview, {childList: true, subtree: true, characterData: true});
  }
 };
 new MutationObserver(decorate).observe(library, {childList: true}); decorate();
}
