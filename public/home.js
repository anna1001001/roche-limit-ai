import {t,uiText,uiAttr,onLanguageChange} from './i18n.js';
import {sys} from './i18n-space.js';
// LOOK home: Clawd's scene follows Melbourne's sunrise/sunset and the weather,
// plus the "Days with Claude" card. Pure helpers are exported for tests.
import {CLAWD_SCENES,CLAWD_DARK,RAIN_OVERLAY,RAIN_SPLASH} from './clawd-scenes.js?v=look-3';
import {schemeTokens,currentScheme,tokenProperty} from './look.js?v=look-1';

export const MELBOURNE = {lat:-37.8136, lon:144.9631, zone:'Australia/Melbourne'};
export const MOMENTS = ['清晨','中午','傍晚','夜晚'];
export const DAY_ONE = '2026-05-10';
const DAY = 86400000, rad = Math.PI / 180;
const clockParts = new Intl.DateTimeFormat('en-CA', {timeZone: MELBOURNE.zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'});
export function melbourneClock(ms) {
 const p = Object.fromEntries(clockParts.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
 return {y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: +p.minute, s: +p.second};
}
// Minutes Melbourne is ahead of UTC at this instant (600 or 660 with daylight saving).
function offsetMinutes(ms) { const c = melbourneClock(ms); return Math.round((Date.UTC(c.y, c.m - 1, c.d, c.h, c.min, c.s) - Math.floor(ms / 1000) * 1000) / 60000); }
const localTime = (y, m, d, h, min, near) => Date.UTC(y, m - 1, d, h, min) - offsetMinutes(near) * 60000;

// Sunrise equation (NOAA/Wikipedia form), accurate to a couple of minutes; no network needed.
export function sunTimes(y, m, d, {lat, lon} = MELBOURNE) {
 const jd = Date.UTC(y, m - 1, d) / DAY + 2440587.5, n = Math.ceil(jd - 2451545 + .0008), j = n - lon / 360;
 const M = (357.5291 + .98560028 * j) % 360, C = 1.9148 * Math.sin(M * rad) + .02 * Math.sin(2 * M * rad) + .0003 * Math.sin(3 * M * rad);
 const L = (M + C + 180 + 102.9372) % 360, transit = 2451545 + j + .0053 * Math.sin(M * rad) - .0069 * Math.sin(2 * L * rad);
 const dec = Math.asin(Math.sin(L * rad) * Math.sin(23.4397 * rad));
 const w = Math.acos((Math.sin(-.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec))) / rad;
 const toMs = jdn => Math.round((jdn - 2440587.5) * DAY);
 return {sunrise: toMs(transit - w / 360), sunset: toMs(transit + w / 360)};
}
// 清晨：日出前 30 分 – 10:00 · 中午：10:00 – 日落前 90 分 · 傍晚：日落前 90 分 – 日落后 45 分 · 夜晚：其余时间
export function momentAt(ms) {
 const c = melbourneClock(ms), {sunrise, sunset} = sunTimes(c.y, c.m, c.d), ten = localTime(c.y, c.m, c.d, 10, 0, ms);
 const edges = [sunrise - 30 * 60000, ten, sunset - 90 * 60000, sunset + 45 * 60000];
 const index = ms >= edges[0] && ms < edges[1] ? 0 : ms >= edges[1] && ms < edges[2] ? 1 : ms >= edges[2] && ms < edges[3] ? 2 : 3;
 return {index, name: MOMENTS[index], sunrise, sunset, edges};
}
// Open-Meteo weather codes: drizzle, rain, snow, showers and storms use the rainy scenes.
export const isWet = code => Number.isFinite(code) && ((code >= 51 && code <= 67) || (code >= 71 && code <= 77) || (code >= 80 && code <= 86) || code >= 95);
export const weatherWord = code => code === 0 ? '晴' : code <= 3 ? '多云' : code <= 48 ? '有雾' : code <= 57 ? '小雨' : code <= 67 ? '有雨' : code <= 77 ? '有雪' : code <= 82 ? '阵雨' : code <= 86 ? '阵雪' : '雷雨';
export const sceneIndex = (moment, wet) => moment + (wet ? 4 : 0);
export function dayCount(ms) {
 const c = melbourneClock(ms), [y, m, d] = DAY_ONE.split('-').map(Number);
 return Math.round((Date.UTC(c.y, c.m - 1, c.d) - Date.UTC(y, m - 1, d)) / DAY) + 1;
}
export const GREETINGS = ['早安','午安','傍晚好','晚安'];
// Night scenes and the rainy noon/dusk/night grounds are dark; the top chips follow the sky.
// In dark mode every scene uses its night palette, so the ground and the chips are always dark.
const DARK_GROUND = [false,false,false,true,false,true,true,true], DARK_TOP = [false,false,true,true,false,true,false,true];
const RAIN = {4: {color: '#F4F8FC', far: .6, mid: .75, near: .85, fog: 300, splashes: [[40,372],[78,392],[120,380],[160,418],[214,388],[256,450],[300,400],[342,376],[372,436],[96,456],[190,466],[20,430]]},
 5: {color: '#EAF4EC', far: .5, mid: .65, near: .75, fog: 290, splashes: [[30,366],[70,388],[120,372],[150,430],[186,380],[230,400],[262,452],[300,372],[350,410],[98,460],[210,468],[372,382]]}};

let uid = 0;
function applyDataStyles(root) { for (const node of root.querySelectorAll('[data-style]')) { node.style.cssText = node.dataset.style; node.removeAttribute('data-style'); } }

// Dark mode paints every scene with its own night palette (CLAWD_DARK): hand-picked fills for
// the sky, water, ground and light sources, and nightShade() for the remaining colours. Shading
// works in OKLab: lighter colours drop further, chroma softens, and everything leans to the ink.
const lin = c => (c /= 255) <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
const gam = c => Math.round(255 * Math.min(1, Math.max(0, c <= .0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - .055)));
function oklab(hex) {
 const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
 const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b), s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
 return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s];
}
function fromOklab([L, A, B]) {
 const l = (L + .3963377774 * A + .2158037573 * B) ** 3, m = (L - .1055613458 * A - .0638541728 * B) ** 3, s = (L - .0894841775 * A - 1.291485548 * B) ** 3;
 return '#' + [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s].map(c => gam(c).toString(16).padStart(2, '0')).join('').toUpperCase();
}
export function nightShade(hex, ink = '#1B1E3A', depth = .5, lean = .3) {
 const [L, A, B] = oklab(hex), [iL, iA, iB] = oklab(ink), keep = 1 - lean;
 return fromOklab([(.06 + L * depth) * keep + iL * lean, A * .62 * keep + iA * lean, B * .62 * keep + iB * lean]);
}
// Clawd keeps his orange and his eyes in every palette.
const ALWAYS = {'#D97757': '#D97757', '#1A1A1A': '#1A1A1A'};
export function nightArt(svg, night) {
 const extras = [], hold = markup => '\u0000' + (extras.push(markup) - 1) + '\u0000';
 // Anchors are written against the day art, so mark inserts and swaps before recolouring;
 // their own colours are final and are put back afterwards.
 for (const [anchor, markup] of night.add || []) if (svg.includes(anchor)) svg = svg.replace(anchor, anchor + hold(markup));
 for (const [from, to] of night.swap || []) if (svg.includes(from)) svg = svg.replaceAll(from, hold(to));
 const map = {...ALWAYS, ...night.map}, cache = {};
 const paint = part => part.replace(/#[0-9A-Fa-f]{6}\b/g, c => { const k = c.toUpperCase(); return map[k] || (cache[k] ??= nightShade(k, night.ink, night.depth, night.lean)); });
 // Masks are luminance stencils, not colours: their black and white stay as they are.
 svg = svg.split(/(<mask[\s\S]*?<\/mask>)/).map(part => part.startsWith('<mask') ? part : paint(part)).join('');
 return svg.replace(/\u0000(\d+)\u0000/g, (_, i) => extras[i]);
}
export function sceneMarkup(index, dark = false) {
 const id = 'cw' + (++uid), scene = CLAWD_SCENES[index], night = dark && CLAWD_DARK[index];
 let markup = (night ? nightArt(scene.svg, night) : scene.svg).replaceAll('__UID__', id);
 const rain = RAIN[index];
 if (rain) {
  const splashes = rain.splashes.map(([x, y], i) => RAIN_SPLASH.replaceAll('__X__', x).replaceAll('__Y__', y).replaceAll('__D__', ((i * .37) % 1.1).toFixed(2) + 's')).join('');
  let overlay = RAIN_OVERLAY.replace('__SPLASHES__', splashes).replaceAll('__UID__', id).replaceAll('__FOGY__', rain.fog).replaceAll('__FAR__', rain.far).replaceAll('__MID__', rain.mid).replaceAll('__NEAR__', rain.near);
  if (night) overlay = overlay.replaceAll('#FFFFFF', night.fog || '#8E9BB8');
  markup += overlay;
 }
 return markup.replaceAll('__RAIN__', (night ? night.rain : rain?.color) || '');
}

const FOLLOW = 'roche-home-scene-follow', FIXED = 'roche-home-scene-fixed';
const read = (key, fallback) => { try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
export const followsLive = () => read(FOLLOW, 'on') !== 'off';
export function setFollowLive(on) { write(FOLLOW, on ? 'on' : 'off'); document.dispatchEvent(new CustomEvent('roche-home-scene')); }

const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const CLAWD_MARK = '<svg class="clawd-mark" viewBox="-3 -1 16 11" shape-rendering="crispEdges" aria-hidden="true"><g fill="#D97757"><rect x="0" y="0" width="8" height="6"/><rect x="-2" y="2" width="2" height="2"/><rect x="8" y="2" width="2" height="2"/><rect x="0" y="6" width="1" height="2"/><rect x="2" y="6" width="1" height="2"/><rect x="5" y="6" width="1" height="2"/><rect x="7" y="6" width="1" height="2"/></g><g fill="#1A1A1A"><rect x="1.33" y="1.2" width="0.67" height="1.33"/><rect x="6" y="1.2" width="0.67" height="1.33"/></g></svg>';

export function initHome() {
 const view = document.querySelector('#home-view'), content = view?.querySelector('.home-content');
 if (!content || content.querySelector('.look-world')) return;
 // The old title row and avatars were already hidden; the scene takes their place.
 content.querySelectorAll('.together,h1,.home-names').forEach(n => n.remove());
 view.classList.add('look-home');
 const world = make('div', 'look-world'), art = make('div', 'clawd-scene');
 art.setAttribute('role', 'img');
 world.append(art);
 const hero = make('section', 'look-hero'); uiAttr(hero,'aria-label','今天的 Clawd');
 const chip = make('div', 'look-greeting look-glass'), hello = make('strong', '', ''), weather = sys('span','','墨尔本');
 chip.append(hello, weather);
 const next = make('button', 'look-next look-glass'); next.type = 'button';
 next.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-3-6.2M20 4v5h-5"/></svg>';
 next.append(sys('span','','预览下一个时刻'));
 hero.append(chip, next);
 content.prepend(world, hero);

 // The chat entry becomes the "Days with Claude" card; it keeps its button and handlers.
 const chat = content.querySelector('.home-tile.primary-tile[data-feature="chat"]');
 const days = make('strong', 'look-days-count');
 if (chat) {
  chat.classList.add('look-days');
  const mark = make('span', 'look-days-mark'); mark.innerHTML = CLAWD_MARK;
  const copy = make('span', 'look-days-copy'), title = make('span', 'look-days-title', 'Days with Claude'), line = make('span', 'look-days-line');
  line.append(days, sys('span','',' 天')); copy.append(title, line);
  const go = make('span', 'look-days-go'); go.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
  chat.replaceChildren(mark, copy, go);
  (content.querySelector('#home-reminders') || content.querySelector('.home-grid')).before(chat);
 }

 let wet = false, code = null, temp = null, step = 0, shown = '';
 const phone = matchMedia('(max-width:680px)');
 const fittedArt = matchMedia('(max-width:680px) and (max-height:780px), (min-width:681px) and (pointer:coarse), (orientation:landscape) and (pointer:coarse)');
 const live = () => sceneIndex(momentAt(Date.now()).index, wet);
 const fixed = () => { const v = Number(read(FIXED, '1')); return Number.isInteger(v) && v >= 0 && v < 8 ? v : 1; };
 function paint() {
  const now = Date.now(), base = followsLive() ? live() : fixed(), index = (base + step) % 8, moment = index % 4;
  const dark = document.documentElement.dataset.theme === 'dark', key = index + (dark ? 'd' : 'l');
  const changed = key !== shown;
  if (changed) { art.innerHTML = sceneMarkup(index, dark); applyDataStyles(art); shown = key; }
  for(const svg of art.querySelectorAll(':scope > svg'))svg.setAttribute('preserveAspectRatio',fittedArt.matches?'xMidYMid meet':'xMidYMin slice');
  uiAttr(art,'aria-label',CLAWD_SCENES[index].label); for(const svg of art.querySelectorAll(':scope > svg'))svg.setAttribute('aria-hidden','true');
  view.style.setProperty('--scene-ground', (dark ? CLAWD_DARK : CLAWD_SCENES)[index].ground);
  view.classList.toggle('look-ground-dark', dark || DARK_GROUND[index]);
  view.classList.toggle('look-top-dark', dark || DARK_TOP[index]);
  // On a phone the page takes the scene's ground; dark grounds use the scheme's night colours.
  const night = phone.matches && !dark && DARK_GROUND[index];
  for (const [key, value] of Object.entries(schemeTokens(currentScheme(), true))) {
   if (night) view.style.setProperty(tokenProperty(key), value); else view.style.removeProperty(tokenProperty(key));
  }
  uiText(hello,GREETINGS[moment]);
  uiText(weather,code===null?'墨尔本':'墨尔本 · {weather} {temperature}°',{weather:t(weatherWord(code)),temperature:Math.round(temp)});
  const count = dayCount(now); days.textContent = count;
  if(chat)uiAttr(chat,'aria-label','Days with Claude，第 {count} 天。打开聊天',{count});
  requestAnimationFrame(paintStatusBar);
  if (changed) refreshGlass();
 }
 // iOS Safari keeps a glass layer's blurred backdrop cached until something else repaints
 // it, so after a scene change the frosted buttons kept showing the old scene for several
 // seconds. Changing their blur by a hair for two frames makes every glass layer redraw now.
 function refreshGlass() {
  const glass = [...view.querySelectorAll('*')].filter(n => { const s = getComputedStyle(n); return (s.backdropFilter || s.webkitBackdropFilter || 'none') !== 'none'; });
  // Each layer's own blur, a tenth of a pixel less; set as important so it wins over the stylesheet.
  for (const n of glass) { const s = getComputedStyle(n), now = s.backdropFilter && s.backdropFilter !== 'none' ? s.backdropFilter : s.webkitBackdropFilter;
   const nudged = now.replace(/blur\(([\d.]+)px\)/, (m, v) => 'blur(' + Math.max(0, +v - .1) + 'px)');
   n.style.setProperty('backdrop-filter', nudged, 'important'); n.style.setProperty('-webkit-backdrop-filter', nudged, 'important'); }
  // Two frames later, or after a short timer where frames are paused (a background tab).
  const restore = () => { for (const n of glass) { n.style.removeProperty('backdrop-filter'); n.style.removeProperty('-webkit-backdrop-filter'); } };
  requestAnimationFrame(() => requestAnimationFrame(restore)); setTimeout(restore, 120);
 }
 // The phone's status-bar strip takes the colour at the top of the scene while home is
 // shown, so the scene reads as filling the screen; other pages get the page colour back.
 const themeMeta = document.querySelector('meta[name=theme-color]');
 // The first opaque shape under the top-left pixel; glows and other see-through layers are skipped.
 function sceneTop() {
  for (const el of document.elementsFromPoint(2, 1)) {
   if (!art.contains(el) || el === art || el.tagName === 'svg') continue;
   const style = getComputedStyle(el);
   if (Number(style.opacity) < .95 || Number(style.fillOpacity) < .95) continue;
   let fill = style.fill;
   const ref = /url\("?#([^")]+)"?\)/.exec(fill || '');
   if (ref) { const stop = art.querySelector('#' + CSS.escape(ref[1]) + ' stop'); fill = stop ? getComputedStyle(stop).stopColor : null; }
   if (fill && fill !== 'none' && !/rgba\([^)]*,\s*0(\.\d+)?\)$/.test(fill)) return fill;
  }
  return null;
 }
 setTimeout(paintStatusBar, 600);
 function paintStatusBar() {
  if (!themeMeta) return;
  const page = document.documentElement.dataset.theme === 'dark' ? '#121117' : '#F5F3EF';
  themeMeta.content = !view.hidden && phone.matches ? sceneTop() || page : page;
 }
 new MutationObserver(() => requestAnimationFrame(paintStatusBar)).observe(view, {attributes: true, attributeFilter: ['hidden']});
 next.onclick = () => {
  step++;
  // With the live scene switched off, the last previewed moment stays as the home scene.
  if (!followsLive()) { write(FIXED, String((fixed() + step) % 8)); step = 0; }
  paint();
 };
 async function refreshWeather() {
  if (document.hidden) return;
  try { const d = await fetch('/api/weather').then(r => r.json()); if (!d.unavailable) { code = d.code; temp = d.temperature; wet = isWet(d.code); } }
  catch {}
  paint();
 }
 // Previews are temporary: coming back home shows the real moment again.
 new MutationObserver(() => { if (!view.hidden) { step = 0; paint(); } }).observe(view, {attributes: true, attributeFilter: ['hidden']});
 new MutationObserver(paint).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
 document.addEventListener('roche-home-scene', () => { step = 0; paint(); });
 document.addEventListener('roche-scheme', paint);
 phone.addEventListener('change', paint);
 fittedArt.addEventListener('change', paint);
 document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshWeather(); });
 setInterval(() => { if (!view.hidden && !document.hidden) paint(); }, 60000);
 setInterval(refreshWeather, 1800000);
 onLanguageChange(paint);
 paint(); refreshWeather();
}
