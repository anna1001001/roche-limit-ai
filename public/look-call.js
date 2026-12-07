import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange} from './i18n.js';
import './i18n-chat.js';
import './i18n-media.js';
// LOOK 语音电话 (F-ShCall): name, call timer, a beating orange heart, turn-taking chips and the reply control.
// The original select, buttons, status and transcript stay in place and keep their handlers.
const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const HEART = '<svg class="look-call-heart" viewBox="0 0 24 24" aria-hidden="true"><path class="heart-fill" d="M12 20.5s-8.5-5.1-8.5-11.3A4.7 4.7 0 0 1 12 6.4a4.7 4.7 0 0 1 8.5 2.8c0 6.2-8.5 11.3-8.5 11.3Z"/><path class="heart-shine" d="M7.4 8.6a2.6 2.6 0 0 1 2.4-1.4"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10-6.5Z"/></svg>';
const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';
// Reply control states, read from #phone-player data-state (phone.js); idle shows nothing.
const REPLY = {loading: ['准备说话…', '', PAUSE], playing: ['正在说话', '暂停', PAUSE], paused: ['已暂停', '继续播放', PLAY], blocked: ['轻点播放', '播放他的回复', PLAY]};
export const replyControl = state => { const v = REPLY[state]; return v ? {label: uiT(v[0]), action: uiT(v[1]), icon: v[2], disabled: !v[1]} : null; };
export const callClock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };

export function initLookCall({companionName, conversationTitle}) {
 const dialog = document.querySelector('#phone-dialog'); if (!dialog || dialog.querySelector('.look-call-hero')) return;
 dialog.classList.add('look-call');
 const hero = make('section', 'look-call-hero'), line = uiTextDyn(make('div','look-call-line'),()=>uiT('语音电话')), name = make('div', 'look-call-name'), timer = make('div', 'look-call-timer', '00:00');
 const heart = make('div', 'look-call-pulse'); heart.innerHTML = '<span class="ring"></span><span class="ring inner"></span>' + HEART;
 const said = make('div', 'look-call-said');
 // The native <audio> stays hidden (phone.js); this small control shows the reply and sends taps back.
 const player = dialog.querySelector('#phone-player'), reply = make('button', 'look-call-player'), replyIcon = make('span', 'look-call-player-icon'), replyLabel = make('span', 'look-call-player-label');
 reply.type = 'button'; reply.hidden = true; reply.append(replyIcon, replyLabel);
 reply.onclick = () => player?.dispatchEvent(new CustomEvent('roche-phone-toggle'));
 hero.append(line, name, timer, heart, said, reply);
 const paintReply = () => {
  const state = player?.dataset.state, view = replyControl(state); reply.hidden = !view; if (!view) return;
  reply.dataset.state = state; uiTextDyn(replyLabel,()=>replyControl(player?.dataset.state)?.label||''); replyIcon.innerHTML = view.icon; reply.disabled = view.disabled;
  uiAttrDyn(reply,'aria-label',()=>{const current=replyControl(player?.dataset.state);return current?.action?uiT('{action}（{state}）',{action:current.action,state:current.label}):current?.label||'';});
 };
 if (player) new MutationObserver(paintReply).observe(player, {attributes: true, attributeFilter: ['data-state']});
 paintReply();
 dialog.querySelector('.dialog-heading').after(hero);
 // Turn-taking: chips mirror the original select (which still saves the choice on this device).
 const select = dialog.querySelector('#phone-turn-mode'), chips = make('div', 'look-call-turns');
 chips.setAttribute('role', 'group'); uiAttrDyn(chips,"aria-label",()=>uiT('什么时候让他接话'));
 const label = { '3000': '停顿 3 秒 · 紧凑', '5000': '停顿 5 秒 · 从容', '8000': '停顿 8 秒 · 慢慢想', manual: '由我点「说完了」' };
 const buttons = ['3000', '5000', '8000', 'manual'].filter(v => [...select.options].some(o => o.value === v)).map(value => {
  const b = uiTextDyn(make('button', 'look-call-turn'),()=>uiT(label[value])); b.type = 'button'; b.dataset.value = value;
  b.onclick = () => { if (select.value === value) return; select.value = value; select.dispatchEvent(new Event('change')); paintTurns(); };
  return b;
 });
 chips.append(...buttons); select.after(chips); select.classList.add('look-visually-hidden'); select.tabIndex = -1;
 const paintTurns = () => { for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.value === select.value)); };
 paintTurns(); select.addEventListener('change', paintTurns);
 // Status line mirrors the original live status; the timer runs while the call controls are shown.
 const status = dialog.querySelector('#phone-status'), controls = dialog.querySelector('.phone-controls');
 const paintSaid = () => { uiTextDyn(said,()=>status.textContent || uiT('准备好了就拨打，慢慢说。')); };
 new MutationObserver(paintSaid).observe(status, {childList: true, characterData: true, subtree: true}); paintSaid();
 let started = 0, tick;
 const paintLive = () => {
  const live = controls && !controls.hidden; dialog.classList.toggle('look-call-live', live);
  if (live && !started) { started = Date.now(); tick = setInterval(() => { timer.textContent = callClock(Date.now() - started); }, 1000); }
  if (!live && started) { clearInterval(tick); started = 0; }
  if (!live) timer.textContent = '00:00';
 };
 if (controls) new MutationObserver(paintLive).observe(controls, {attributes: true, attributeFilter: ['hidden']});
 paintLive();
 const paintNames = async () => {
  name.textContent = companionName() || 'Claude';
  uiTextDyn(line,()=>dialog.dataset.conversationTitle ? uiT('语音电话 · ') + dialog.dataset.conversationTitle : uiT('语音电话'));
 };
 new MutationObserver(() => { if (dialog.open) paintNames(); }).observe(dialog, {attributes: true, attributeFilter: ['open']});
 document.addEventListener('roche-phone-story',paintNames);
 paintNames();
}
