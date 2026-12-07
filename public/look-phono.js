import {t,uiText,uiAttr,onLanguageChange} from './i18n.js';
import {sys} from './i18n-space.js';
// LOOK 留声机 (F-Page): a vinyl "now playing" card above the recordings. It only drives the
// audio players each recording card already has; the list, transcripts and paging stay as they are.
const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const VINYL = '<svg class="look-vinyl" viewBox="0 0 132 132" aria-hidden="true"><g class="look-vinyl-disc"><circle cx="66" cy="66" r="64" class="vinyl-body"/><g class="vinyl-grooves"><circle cx="66" cy="66" r="58"/><circle cx="66" cy="66" r="52"/><circle cx="66" cy="66" r="46"/><circle cx="66" cy="66" r="40"/><circle cx="66" cy="66" r="34"/></g><path class="vinyl-shine" d="M30 34a50 50 0 0 1 30-18"/><circle cx="66" cy="66" r="22" class="vinyl-label"/><circle cx="66" cy="66" r="3" class="vinyl-body"/></g><g class="look-tonearm"><path d="M114 14 96 70 86 86"/><circle cx="114" cy="14" r="6" class="arm-pivot"/><rect x="80" y="84" width="11" height="7" rx="2" transform="rotate(45 85 88)" class="arm-head"/></g></svg>';
const ICON = {prev: '<path d="M6 5v14M18 6 9 12l9 6Z"/>', next: '<path d="M18 5v14M6 6l9 6-9 6Z"/>', play: '<path d="M8 5v14l11-7Z"/>', pause: '<path d="M7 5h3.5v14H7ZM13.5 5H17v14h-3.5Z"/>'};
const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
const clock = s => Number.isFinite(s) ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '0:00';

const mounted = new WeakMap();
export function decoratePhonograph(root) {
 if (!root) return;
 if (mounted.has(root)) { mounted.get(root)(); return; }
 const card = make('section', 'look-phono'), top = make('div', 'look-phono-top'), disc = make('div', 'look-phono-disc'), copy = make('div', 'look-phono-copy');
 disc.innerHTML = VINYL;
 const state = sys('div','look-phono-state','最新录音'), title = make('div', 'look-phono-title'), meta = make('div', 'look-phono-meta');
 copy.append(state, title, meta); top.append(disc, copy);
 const bar = make('div', 'look-phono-bar'), fill = make('span', 'look-phono-fill'), times = make('div', 'look-phono-times'), now = make('span', '', '0:00'), length = make('span', '', '0:00');
 bar.append(fill); times.append(now, length);
 const controls = make('div', 'look-phono-controls'), prev = make('button', 'look-phono-step'), play = make('button', 'look-phono-play'), next = make('button', 'look-phono-step');
 prev.type = play.type = next.type = 'button'; uiAttr(prev,'aria-label','上一段'); uiAttr(next,'aria-label','下一段'); prev.innerHTML = svg('prev'); next.innerHTML = svg('next');
 controls.append(prev, play, next); card.append(top, bar, times, controls);
 root.prepend(card);
 const cards = () => [...root.querySelectorAll('.phonograph-card')];
 let current = null;
 const audioOf = c => c?.querySelector('audio');
 const paint = () => {
  const list = cards(); card.hidden = !list.length; if (!list.length) return;
  if (!current || !list.includes(current)) current = list[0];
  const audio = audioOf(current), playing = audio && !audio.paused && !audio.ended;
  title.textContent = current.querySelector('h2')?.textContent || '';
  meta.textContent = current.querySelector('.phonograph-card-heading .settings-help')?.textContent || '';
  uiText(state,playing?'正在播放':audio?.currentTime?'已暂停':'最新录音');
  card.classList.toggle('playing', Boolean(playing));
  play.innerHTML = svg(playing ? 'pause' : 'play'); uiAttr(play,'aria-label',playing?'暂停':'播放');
  const index = list.indexOf(current); prev.disabled = index <= 0; next.disabled = index >= list.length - 1;
  const total = audio?.duration, at = audio?.currentTime || 0;
  fill.style.width = total ? Math.min(100, at / total * 100) + '%' : '0%';
  now.textContent = clock(at); length.textContent = clock(total);
 };
 const go = step => { const list = cards(), target = list[list.indexOf(current) + step]; if (!target) return; audioOf(current)?.pause(); current = target; audioOf(target)?.play().catch(() => {}); paint(); };
 prev.onclick = () => go(-1); next.onclick = () => go(1);
 play.onclick = () => { const audio = audioOf(current); if (!audio) return; if (audio.paused) audio.play().catch(() => {}); else audio.pause(); };
 for (const type of ['play', 'pause', 'ended', 'timeupdate', 'loadedmetadata']) root.addEventListener(type, e => {
  if (e.target.tagName !== 'AUDIO') return;
  if (type === 'play') current = e.target.closest('.phonograph-card');
  paint();
 }, true);
 // The library re-renders itself (刷新录音) and the same root hosts other pages: keep the card
 // attached only while the phonograph is showing.
 const attach = () => { if (!root.classList.contains('phonograph-library')) { card.remove(); return; } if (!card.isConnected) root.prepend(card); paint(); };
 new MutationObserver(attach).observe(root, {childList: true, attributes: true, attributeFilter: ['class']});
 mounted.set(root, attach); attach();onLanguageChange(()=>{if(card.isConnected)paint();});
}
