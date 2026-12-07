import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {edgeFrame,edgeVelocity,edgeCommit,edgeSettleMs,initEdgeBack} from '../public/chat-interaction.js';
import {createReplyPlayer,silentWav} from '../public/phone.js';
import {replyControl} from '../public/look-call.js';

// iPhone review fixes (journal look-behavior-fixes-20261024). No real data: synthetic views and players only.
const source = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');

test('swipe back frames: page follows the finger, parent parallax from -30% to 0, dim fades by opacity', () => {
 assert.deepEqual(edgeFrame(0, 400), {page: 0, parent: -120, shade: .18});
 assert.deepEqual(edgeFrame(200, 400), {page: 200, parent: -60, shade: .09});
 assert.deepEqual(edgeFrame(400, 400), {page: 400, parent: -0, shade: 0});
 assert.deepEqual(edgeFrame(-30, 400), edgeFrame(0, 400));
 assert.equal(edgeFrame(100, 400, {parallax: false}).parent, 0);
});

test('swipe back commits on distance or a quick flick, and settles in 250-320 ms', () => {
 const samples = [{x: 5, t: 0}, {x: 25, t: 20}, {x: 45, t: 40}, {x: 65, t: 60}];
 assert.equal(edgeVelocity(samples, 60), 1);
 assert.equal(edgeVelocity(samples, 300), 0, 'a finger held still has no velocity');
 assert.equal(edgeVelocity([{x: 5, t: 0}, {x: 60, t: 4}], 4), 0, 'bursts shorter than a frame count as still');
 assert.equal(edgeCommit(60, 0, 390), false);
 assert.equal(edgeCommit(118, 0, 390), true);
 assert.equal(edgeCommit(60, .8, 390), true, 'a fast flick commits under the distance threshold');
 assert.equal(edgeCommit(250, -.6, 390), false, 'flicking back cancels past the threshold');
 assert.equal(edgeCommit(0, 2, 390), false);
 assert.equal(edgeSettleMs(390, 390, 390), 250);
 assert.equal(edgeSettleMs(0, 390, 390), 320);
 assert.ok(edgeSettleMs(100, 390, 390) > edgeSettleMs(300, 390, 390));
});

// A tiny stand-in for the DOM, enough for initEdgeBack's real code path.
const kebab = k => k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
function makeStyle() {
 const values = new Map();
 const api = {setProperty: (n, v, p = '') => values.set(n, [String(v), p]), getPropertyValue: n => values.get(n)?.[0] ?? '', getPropertyPriority: n => values.get(n)?.[1] ?? '', removeProperty: n => { values.delete(n); }, entries: () => Object.fromEntries([...values].map(([k, [v]]) => [k, v]))};
 return new Proxy(api, {get: (t, k) => k in t ? t[k] : values.get(kebab(k))?.[0] ?? '', set: (t, k, v) => { if (v === '' || v == null) values.delete(kebab(k)); else values.set(kebab(k), [String(v), '']); return true; }});
}
class El {
 constructor(id, hidden = false) { this.id = id; this.hidden = hidden; this.inert = false; this.style = makeStyle(); this.attrs = new Map(); this.classes = new Set(); this.animations = []; this.removed = false; this.open = false; this.listeners = {}; }
 get classList() { return {add: c => this.classes.add(c), remove: c => this.classes.delete(c), contains: c => this.classes.has(c)}; }
 getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
 setAttribute(n, v) { this.attrs.set(n, String(v)); }
 removeAttribute(n) { this.attrs.delete(n); }
 getBoundingClientRect() { return {left: 0, top: 0, width: 390, height: 844}; }
 after(node) { this.next = node; }
 remove() { this.removed = true; }
 animate(keyframes, timing) { const a = {keyframes, timing, cancelled: false, finished: Promise.resolve(), cancel() { this.cancelled = true; }}; this.animations.push(a); return a; }
 addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
 dispatchEvent(event) { for (const fn of this.listeners[event.type] || []) fn(event); return !event.defaultPrevented; }
 close() { this.open = false; }
}
function harness({reduced = false, dialog = null} = {}) {
 const views = {home: new El('home-view', true), chat: new El('chat-view', true), list: new El('chat-list-view', true), space: new El('space-view', true)};
 views.home.style.setProperty('--scene-ground', '#123456');
 const handlers = {}, frames = [], made = [], gone = [];
 let clock = 0;
 const restore = Object.fromEntries(['document', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'innerWidth', 'performance'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
 const define = (k, value) => Object.defineProperty(globalThis, k, {value, configurable: true, writable: true});
 define('document', {
  addEventListener: (type, fn) => { handlers[type] = fn; },
  querySelectorAll: s => s === 'dialog[open]' ? (dialog?.open ? [dialog] : []) : [views.chat, views.list, views.space],
  querySelector: s => ({'#home-view': views.home, '#chat-list-view': views.list})[s],
  createElement: () => { const n = new El(''); made.push(n); return n; }
 });
 define('matchMedia', () => ({matches: reduced}));
 define('requestAnimationFrame', fn => { frames.push(fn); return frames.length; });
 define('cancelAnimationFrame', () => {});
 define('innerWidth', 390);
 define('performance', {now: () => clock});
 const touch = (type, x, at) => {
  if (at !== undefined) clock = at;
  const t = {clientX: x, clientY: 400}, event = {touches: type === 'touchend' ? [] : [t], changedTouches: [t], target: {closest: () => null}, cancelable: true, prevented: false, preventDefault() { this.prevented = true; }};
  handlers[type](event); return event;
 };
 const flush = () => { for (const fn of frames.splice(0)) fn(); };
 const cleanup = () => { for (const [k, d] of Object.entries(restore)) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k]; };
 return {views, touch, flush, made, gone, cleanup, settle: () => new Promise(r => setTimeout(r, 0))};
}

test('swipe back reveals the real parent view (inert, LOOK ids kept) and restores it on cancel', async t => {
 const h = harness(); t.after(h.cleanup);
 const {home, space} = h.views; space.hidden = false; const navigated = [];
 initEdgeBack(feature => navigated.push(feature));
 h.touch('touchstart', 5); const move = h.touch('touchmove', 70);
 assert.equal(move.prevented, true);
 assert.equal(home.hidden, false); assert.equal(home.inert, true); assert.equal(home.getAttribute('aria-hidden'), 'true');
 assert.equal(home.id, 'home-view', 'the real view keeps its id, so #home-view LOOK styles still apply');
 assert.ok(home.classes.has('edge-parent')); assert.equal(home.style.position, 'absolute'); assert.equal(home.style.width, '390px');
 const shade = h.made[0]; assert.equal(home.next, shade); assert.equal(shade.className, 'edge-shade');
 h.flush();
 assert.equal(space.style.transform, 'translate3d(65px,0,0)');
 assert.equal(home.style.transform, 'translate3d(-97.5px,0,0)');
 assert.equal(Number(shade.style.opacity), .15);
 h.touch('touchend', 70);
 const [page] = space.animations;
 assert.equal(page.timing.easing, 'cubic-bezier(.2,.8,.2,1)'); assert.ok(page.timing.duration >= 250 && page.timing.duration <= 320);
 assert.equal(home.animations.length, 1); assert.equal(shade.animations.length, 1, 'parent, dim layer and page settle together');
 await h.settle();
 assert.deepEqual(navigated, []);
 assert.equal(home.hidden, true); assert.equal(home.inert, false); assert.equal(home.getAttribute('aria-hidden'), null); assert.ok(!home.classes.has('edge-parent'));
 assert.deepEqual(home.style.entries(), {'--scene-ground': '#123456'}, 'only the gesture styles are cleared');
 assert.equal(shade.removed, true); assert.equal(space.style.transform, ''); assert.ok(!space.classes.has('edge-moving'));
});

test('a quick flick commits below the distance threshold; the revealed page stays and is cleaned', async t => {
 const h = harness(); t.after(h.cleanup);
 const {home, space} = h.views; space.hidden = false; const navigated = [];
 initEdgeBack(feature => { navigated.push(feature); space.hidden = true; home.hidden = false; });
 h.touch('touchstart', 5, 0); h.touch('touchmove', 25, 20); h.touch('touchmove', 45, 40); h.touch('touchmove', 65, 60); h.touch('touchend', 65, 70);
 await h.settle();
 assert.deepEqual(navigated, ['home']);
 assert.equal(home.hidden, false); assert.equal(home.inert, false); assert.equal(home.style.position, ''); assert.equal(home.style.transform, '');
});

test('the chat page reveals the chat list; reduced motion skips parallax and the settle animation', async t => {
 const h = harness({reduced: true}); t.after(h.cleanup);
 const {list, chat} = h.views; chat.hidden = false; const navigated = [];
 initEdgeBack(feature => navigated.push(feature));
 h.touch('touchstart', 5); h.touch('touchmove', 200); h.flush();
 assert.equal(list.hidden, false); assert.equal(list.style.transform, 'translate3d(0px,0,0)');
 h.touch('touchend', 200); await h.settle();
 assert.deepEqual(navigated, ['chat']); assert.equal(chat.animations.length, 0);
});

test('dialog swipe-to-close still asks the dialog first (settings subpage goes back to its directory)', async t => {
 const dialog = new El('settings'); dialog.open = true;
 const h = harness({dialog}); t.after(h.cleanup);
 let directory = false; dialog.addEventListener('roche-back', e => { if (!directory) { e.preventDefault(); directory = true; } });
 initEdgeBack(() => assert.fail('pages must not navigate under an open dialog'));
 const swipe = async () => { h.touch('touchstart', 5); h.touch('touchmove', 200); h.touch('touchend', 200); await h.settle(); };
 await swipe(); assert.equal(directory, true); assert.equal(dialog.open, true); assert.equal(h.made.length, 0, 'no dim layer for dialogs');
 await swipe(); assert.equal(dialog.open, false);
});

function fakePlayer(allow = () => true) {
 const player = {dataset: {}, src: '', paused: true, ended: false, plays: 0,
  play() { player.plays++; if (!allow()) return Promise.reject(Object.assign(Error('not allowed'), {name: 'NotAllowedError'})); player.paused = false; return Promise.resolve(); },
  pause() { player.paused = true; }};
 return player;
}

test('call reply that plays is reported playing then heard', async () => {
 const player = fakePlayer(), reports = [], reply = createReplyPlayer(player, {report: (id, value) => reports.push([id, value])});
 assert.equal(player.dataset.state, 'idle');
 const started = reply.play('line-1', '/api/phone/audio/line-1');
 assert.equal(player.dataset.state, 'loading'); assert.equal(player.src, '/api/phone/audio/line-1');
 assert.equal(await started, 'playing'); assert.equal(player.dataset.state, 'playing');
 assert.equal(reply.ended(), true); assert.equal(player.dataset.state, 'idle');
 assert.deepEqual(reports, [['line-1', 'playing'], ['line-1', 'heard']]);
});

test('a rejected reply waits for a tap and is never reported as interrupted', async () => {
 let tap = false; const player = fakePlayer(() => tap), reports = [], reply = createReplyPlayer(player, {report: (id, value) => reports.push([id, value])});
 assert.equal(await reply.play('line-1', '/a'), 'blocked');
 assert.equal(player.dataset.state, 'blocked'); assert.equal(reply.playingId, null); assert.equal(reply.blockedId, 'line-1');
 assert.equal(reply.stop(), false, 'hanging up while blocked');
 assert.deepEqual(reports, []); assert.equal(player.dataset.state, 'idle'); assert.equal(reply.blockedId, null);
 // Blocked again, then the 轻点播放 tap plays it; pause and resume; hanging up now counts as interrupted.
 await reply.play('line-2', '/b'); tap = true;
 assert.equal(await reply.toggle(), 'playing'); assert.equal(player.dataset.state, 'playing');
 assert.equal(await reply.toggle(), 'paused'); assert.equal(player.paused, true); assert.equal(player.dataset.state, 'paused');
 assert.equal(await reply.toggle(), 'playing');
 assert.equal(reply.stop(), true);
 assert.deepEqual(reports, [['line-2', 'playing'], ['line-2', 'interrupted']]);
});

test('reply playback: failures, stale starts and system pauses', async () => {
 const failing = fakePlayer(); failing.play = () => Promise.reject(Object.assign(Error('no audio'), {name: 'NotSupportedError'}));
 const reports = [], broken = createReplyPlayer(failing, {report: (id, value) => reports.push(value)});
 assert.equal(await broken.play('x', '/x'), 'failed'); assert.equal(failing.dataset.state, 'idle'); assert.equal(broken.blockedId, null);
 // Hanging up while the stream is still starting reports nothing, even if play() resolves afterwards.
 let resolve; const slow = fakePlayer(); slow.play = () => new Promise(r => { resolve = r; });
 const late = createReplyPlayer(slow, {report: (id, value) => reports.push(value)});
 const pending = late.play('y', '/y'); assert.equal(late.stop(), false); resolve();
 assert.equal(await pending, 'stale'); assert.equal(slow.dataset.state, 'idle');
 // The system pausing a playing reply shows 已暂停.
 const player = fakePlayer(), reply = createReplyPlayer(player, {report: (id, value) => reports.push(value)});
 await reply.play('z', '/z'); player.paused = true; reply.paused(); assert.equal(player.dataset.state, 'paused');
 assert.deepEqual(reports, ['playing']);
});

test('the unlock clip is a valid short silent WAV', () => {
 const view = new DataView(silentWav()), text = (at, n) => String.fromCharCode(...new Uint8Array(view.buffer, at, n));
 assert.equal(text(0, 4), 'RIFF'); assert.equal(text(8, 4), 'WAVE'); assert.equal(text(36, 4), 'data');
 assert.equal(view.getUint32(24, true), 8000); assert.equal(view.getUint16(34, true), 16); assert.equal(view.getUint32(40, true), 1600);
 assert.equal(view.byteLength, 44 + 1600); assert.ok(new Uint8Array(view.buffer, 44).every(b => b === 0));
});

test('call screen: native audio bar hidden, LOOK reply control states', () => {
 const phone = source('phone.js');
 assert.match(phone, /<audio id="phone-player" hidden><\/audio>/); assert.doesNotMatch(phone, /player\.hidden = false/);
 // The unlock and the audio context start before the first await of the 拨打电话 tap.
 const tap = phone.slice(phone.indexOf("$('#phone-start').onclick"));
 const firstAwait = tap.search(/\bawait [\w(]/);
 assert.ok(tap.indexOf('unlockPlayback()') > 0 && tap.indexOf('unlockPlayback()') < firstAwait, 'unlock before any await');
 assert.ok(tap.indexOf('new AudioContext()') > 0 && tap.indexOf('new AudioContext()') < firstAwait, 'audio context before any await');
 assert.equal(replyControl('idle'), null); assert.equal(replyControl(undefined), null);
 assert.deepEqual([replyControl('playing').label, replyControl('playing').action], ['正在说话', '暂停']);
 assert.deepEqual([replyControl('paused').label, replyControl('paused').action], ['已暂停', '继续播放']);
 assert.deepEqual([replyControl('blocked').label, replyControl('blocked').disabled], ['轻点播放', false]);
 assert.equal(replyControl('loading').disabled, true);
 assert.match(source('chat-interaction.css'), /#phone-dialog \.look-call-player\[hidden\]\{display:none\}/);
});

test('chat header has no 待填坑 / 记忆 shortcuts; 待填坑 controls scroll with the page; swipe back uses the LOOK ground', () => {
 const chat = source('look-chat.js');
 assert.doesNotMatch(chat, /SHORTCUTS|look-shortcut|openFeature/);
 const plot = source('plot-threads.css');
 assert.match(plot, /\.plot-toolbar\{position:static;/); assert.doesNotMatch(plot, /position:\s*(sticky|fixed)/);
 const css = source('chat-interaction.css');
 assert.doesNotMatch(css, /edge-backdrop|galaxy-backdrop/);
 assert.match(css, /\.edge-moving:not\(dialog\):not\(\.edge-overlay\),\.edge-parent\{background-color:var\(--lk-bg\)/);
 assert.doesNotMatch(source('chat-interaction.js'), /cloneNode\(true\)/);
});
