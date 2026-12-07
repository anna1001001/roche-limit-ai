import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {momentAt,sunTimes,dayCount,isWet,sceneIndex,sceneMarkup,melbourneClock,MOMENTS} from '../public/home.js';
import {CLAWD_SCENES} from '../public/clawd-scenes.js';

// Melbourne wall-clock time -> epoch ms (AEDT +11 in summer, AEST +10 in winter).
const at = (iso, offset) => Date.parse(iso + offset);
const clock = ms => { const c = melbourneClock(ms); return c.h * 60 + c.min; };
const near = (actual, hhmm, slack = 6) => { const [h, m] = hhmm.split(':').map(Number); assert.ok(Math.abs(actual - (h * 60 + m)) <= slack, `${Math.floor(actual / 60)}:${actual % 60} vs ${hhmm}`); };
test('moments follow Melbourne sunrise and sunset as in the design table', () => {
 // F-Kit: 10 月下旬 5:50–10:00 / 10:00–18:20 / 18:20–20:35; 六月 7:05 / 15:40 / 17:55; 十二月 5:25 / 19:15 / 21:30.
 for (const [iso, offset, dawn, dusk, night] of [['2026-10-25T12:00','+11:00','5:50','18:20','20:35'],['2026-06-21T12:00','+10:00','7:05','15:40','17:55'],['2026-12-21T12:00','+11:00','5:25','19:15','21:30']]) {
  const {edges} = momentAt(at(iso, offset));
  near(clock(edges[0]), dawn, 8); assert.equal(clock(edges[1]), 600); near(clock(edges[2]), dusk, 8); near(clock(edges[3]), night, 8);
 }
 assert.equal(momentAt(at('2026-10-24T06:30', '+11:00')).name, '清晨');
 assert.equal(momentAt(at('2026-10-24T10:00', '+11:00')).name, '中午');
 assert.equal(momentAt(at('2026-10-24T19:00', '+11:00')).name, '傍晚');
 assert.equal(momentAt(at('2026-10-24T23:30', '+11:00')).name, '夜晚');
 assert.equal(momentAt(at('2026-10-24T04:00', '+11:00')).name, '夜晚');
 assert.equal(momentAt(at('2026-06-21T16:30', '+10:00')).name, '傍晚');
 const {sunrise, sunset} = sunTimes(2026, 10, 24); assert.ok(sunrise < sunset);
});
test('Days with Claude counts 2026-05-10 as day 1 by the Melbourne date', () => {
 assert.equal(dayCount(at('2026-05-10T00:05', '+10:00')), 1);
 assert.equal(dayCount(at('2026-05-10T23:55', '+10:00')), 1);
 assert.equal(dayCount(at('2026-05-11T00:01', '+10:00')), 2);
 assert.equal(dayCount(at('2026-10-24T09:00', '+11:00')), 168);
 assert.equal(dayCount(at('2026-10-23T22:00', '+11:00')), 167);
});
test('rainy weather codes pick the rainy scene of the same moment', () => {
 for (const code of [51, 61, 65, 71, 80, 95]) assert.equal(isWet(code), true);
 for (const code of [0, 1, 3, 45, 48, null, undefined]) assert.equal(isWet(code), false);
 assert.equal(sceneIndex(0, false), 0); assert.equal(sceneIndex(3, true), 7);
 assert.deepEqual(MOMENTS, ['清晨','中午','傍晚','夜晚']);
});
test('all eight Clawd scenes render as CSP-safe SVG with unique ids', () => {
 assert.equal(CLAWD_SCENES.length, 8);
 const labels = CLAWD_SCENES.map(s => s.label);
 assert.match(labels[0], /^清晨晴/); assert.match(labels[4], /^清晨雨/); assert.match(labels[7], /^夜晚雨/);
 const a = sceneMarkup(5), b = sceneMarkup(5);
 for (let i = 0; i < 8; i++) {
  const markup = sceneMarkup(i);
  assert.match(markup, /^<svg /); assert.doesNotMatch(markup, /\sstyle=|__[A-Z]+__|\{\{|<script|<foreignObject/i);
 }
 assert.ok(sceneMarkup(4).includes('class="clawd-rain"') && sceneMarkup(5).includes('class="clawd-rain"') && !sceneMarkup(6).includes('clawd-rain'));
 assert.notEqual(a.match(/id="([^"]+)"/)[1], b.match(/id="([^"]+)"/)[1]);
});
test('dark mode paints every scene with its own night palette, never a filter or tint', async () => {
 const {CLAWD_DARK} = await import('../public/clawd-scenes.js');
 const {nightShade} = await import('../public/home.js');
 const {contrastRatio} = await import('../public/look.js');
 const lin = x => (x /= 255) <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
 const lum = hex => { const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16))); return .2126 * r + .7152 * g + .0722 * b; };
 const mean = markup => { const colours = markup.match(/#[0-9A-Fa-f]{6}\b/g); return colours.reduce((sum, c) => sum + lum(c), 0) / colours.length; };
 const masks = markup => (markup.match(/<mask[\s\S]*?<\/mask>/g) || []).map(m => m.replace(/cw\d+/g, ''));
 assert.equal(CLAWD_DARK.length, 8);
 // The page under the scene takes the night ground, so the tiles' light text stays readable on it.
 for (const night of CLAWD_DARK) assert.ok(contrastRatio(night.ground, '#F3F1EC') >= 7, night.ground);
 const daySky = ['#9CC6E4', '#4FB2E8', '#35296A', null, '#7F8EA3', '#DCEBDD', '#33426A', '#5A3C32'];
 for (let i = 0; i < 8; i++) {
  const day = sceneMarkup(i), dark = sceneMarkup(i, true);
  assert.match(dark, /^<svg /); assert.doesNotMatch(dark, /\sstyle=|__[A-Z]+__|\{\{|<script|<foreignObject|\u0000|filter:|brightness/i);
  assert.ok(dark.includes('#D97757'), `scene ${i} keeps Clawd's orange`);
  assert.deepEqual(masks(dark), masks(day), `scene ${i} masks stay stencils`);
  assert.ok(mean(dark) < mean(day), `scene ${i} is darker overall`);
  if (daySky[i]) { assert.ok(day.includes(daySky[i])); assert.ok(!dark.includes(daySky[i]), `scene ${i} sky is repainted`); }
  if (i !== 3) assert.ok(mean(dark) <= mean(day) * .65, `scene ${i} night palette, not a light tweak`);
 }
 // Open skies get subtle stars, and the Wall Street offices have lit windows.
 assert.ok((sceneMarkup(0, true).match(/cw-tw/g) || []).length >= 4 && !sceneMarkup(0).includes('cw-tw'));
 assert.ok((sceneMarkup(1, true).match(/cw-tw/g) || []).length > (sceneMarkup(1).match(/cw-tw/g) || []).length);
 assert.match(sceneMarkup(0, true), /<g fill="#F2C27A">(<rect [^>]+><\/rect>){6,}/);
 // Light sources keep their warm light; rain turns a soft blue-grey at night.
 assert.ok(sceneMarkup(6, true).includes('#FFE9B8') && sceneMarkup(2, true).includes('#8FF7FF'));
 assert.ok(sceneMarkup(4, true).includes('stroke="#9AA8C2"') && !sceneMarkup(4, true).includes('#F4F8FC'));
 assert.ok(lum(nightShade('#FFFFFF')) < .15 && lum(nightShade('#F4DDB0')) < .15, 'unlisted light colours settle into the night');
 const home = readFileSync(new URL('../public/home.js', import.meta.url), 'utf8'), css = readFileSync(new URL('../public/look.css', import.meta.url), 'utf8');
 assert.doesNotMatch(home + css, /look-graded|look-tint|brightness\(|mix-blend-mode:multiply/);
 assert.match(home, /sceneMarkup\(index, dark\)/);
});
test('home fits one phone screen: scene, Days card and the twelve entries without scrolling', () => {
 const css = readFileSync(new URL('../public/look.css', import.meta.url), 'utf8');
 const below = [...css.matchAll(/--home-below:calc\(([^;]+?)\)(?:;|\})/g)].map(m => m[1]);
 assert.equal(below.length, 2, 'plain and with reminders');
 assert.match(css, /--home-hero:clamp\(300px,calc\(100svh - var\(--home-below\)\),404px\)/);
 assert.match(css, /\.look-hero\{box-sizing:border-box;height:var\(--home-hero\)/);
 // Sum the fixed parts; the bottom safe area is max(12px, inset).
 const height = (expr, inset) => expr.match(/\d+px/g).map(parseFloat).reduce((a, b) => a + b, 0) - 12 + Math.max(12, inset);
 for (const [screen, top, bottom] of [[844, 47, 34], [812, 50, 34]]) for (const expr of below) {
  const hero = Math.min(404, screen - height(expr, bottom));
  assert.ok(hero >= 300, `${screen}px screen keeps a ${hero}px scene`);
  assert.ok(hero >= top + 60 + 32 + 20, 'greeting chip and preview button still fit in the scene');
 }
 // The parts match the layout: Days card 78, entries 3 x 83 + 2 x 12 (rounded up), weather line 16 + 8.
 assert.match(below[0], /^78px \+ 14px \+ 273px \+ 24px \+ max\(12px,env\(safe-area-inset-bottom\)\)$/);
 assert.match(css, /#home-view \.home-grid\{margin-top:14px;row-gap:12px\}/);
 assert.match(css, /#home-view \.home-reminders\{display:grid;[^}]*height:44px/);
});
