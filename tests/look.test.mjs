import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SCHEMES,SCHEME_TOKENS,DEFAULT_SCHEME,schemeTokens,contrastRatio,bubbleText,ICONS,lineIcon} from '../public/look.js';

const hex = /^#[0-9A-F]{6}$/;
test('LOOK offers the 11 named schemes from the final canvas, terracotta first and default', () => {
 assert.deepEqual(SCHEMES.map(s => s.name), ['陶土','樱雾','冰川','青瓷','潟湖','杜鹃','香草','松林','紫藤','新芽','海盐']);
 assert.equal(DEFAULT_SCHEME, 'terracotta'); assert.equal(SCHEMES[0].id, DEFAULT_SCHEME);
 assert.equal(new Set(SCHEMES.map(s => s.id)).size, 11);
 for (const scheme of SCHEMES) {
  assert.match(scheme.key, hex); assert.match(scheme.check, hex); assert.ok(scheme.desc);
  for (const dark of [false, true]) {
   const tokens = schemeTokens(scheme.id, dark);
   assert.deepEqual(Object.keys(tokens), SCHEME_TOKENS);
   for (const [key, value] of Object.entries(tokens)) assert.ok(hex.test(value) || (key === 'meEdge' && value === 'transparent'), `${scheme.name} ${key}`);
  }
 }
 assert.deepEqual(schemeTokens('retired-graphite', false), schemeTokens(DEFAULT_SCHEME, false));
});
test('my bubble text stays readable on every scheme in light and dark mode', () => {
 for (const scheme of SCHEMES) for (const dark of [false, true]) {
  const {me, meText, acc, onAcc, soft, softText} = schemeTokens(scheme.id, dark);
  assert.ok(contrastRatio(me, bubbleText(me, meText)) >= 4.5, `${scheme.name} ${dark ? 'dark' : 'light'}`);
  assert.equal(bubbleText(me, meText), meText, 'the designed bubble text already passes');
  assert.ok(contrastRatio(acc, onAcc) >= 4.5); assert.ok(contrastRatio(soft, softText) >= 4.5);
 }
 // Light bubbles fall back to dark ink and dark bubbles to white when a preferred colour fails.
 assert.equal(bubbleText('#FFF4C2', '#FFFFFF'), '#1E1D1B');
 assert.equal(bubbleText('#294738', '#3B3530'), '#FFFFFF');
});
test('line icons cover every entry, settings section, calendar kind and statistic, without inline styles', () => {
 const required = ['chat','diary','album','anniversaries','plot-threads','calls','memory','notes','phonograph','calendar','activity','tools','statistics',
  'appearance','profiles','model','persona','behavior','usage','mobile','speech','export',
  'todo','period','sick','sad','special',
  'kiss','hug','argument','breakup','reconcile','cry','promise','apology'];
 for (const name of required) {
  assert.ok(ICONS[name], name);
  const markup = lineIcon(name);
  assert.match(markup, /^<svg class="line-icon"/); assert.doesNotMatch(markup, /style=/);
  assert.ok(markup.includes('li-k') && (markup.includes('li-o') || markup.includes('li-a')), `${name} has one accent part`);
 }
 assert.equal(lineIcon('missing'), '');
});
test('LOOK assets are served and the retired six palettes are gone', () => {
 const app = readFileSync(new URL('../server/app.mjs', import.meta.url), 'utf8');
 for (const file of ['look.js','look.css','look-settings.js','home.js','look-chat.js','look-phono.js','look-call.js','clawd-scenes.js','clawd-scene.css','vendor/cormorant-garamond-italic.woff2']) assert.ok(app.includes(`['/${file}', ['${file}'`), file);
 const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
 assert.match(html, /href="\/look\.css[^"]*">\r?\n\s*<script/); // last stylesheet before the app module (CRLF on Windows checkouts)
 assert.doesNotMatch(html, /name="palette"/);
 assert.match(html, /href="\/clawd-scene\.css/);
 const css = readFileSync(new URL('../public/customize.css', import.meta.url), 'utf8');
 assert.doesNotMatch(css, /data-palette/);
});
test('chat status dot reads the existing connection text', async () => {
 const {statusState} = await import('../public/look-chat.js');
 assert.equal(statusState('已连接'), 'online'); assert.equal(statusState('正在回复…'), 'busy'); assert.equal(statusState('正在连接'), 'busy');
 assert.equal(statusState('连接中断'), 'error'); assert.equal(statusState('订阅需重新登录'), 'error'); assert.equal(statusState('未配置'), 'offline');
});
test('the redesigned login page keeps every control the login script uses', () => {
 const html = readFileSync(new URL('../public/login.html', import.meta.url), 'utf8');
 for (const id of ['login-form','pair-code','pair-code-visibility','login-error','login-submit','login-submit-label','login-code-help']) assert.match(html, new RegExp(`id="${id}"`), id);
 assert.match(html, /href="\/look\.css/); assert.match(html, /src="\/mobile\.js/); assert.doesNotMatch(html, /\sstyle=/);
});
test('calendar kinds use line icons and the renamed 特殊 label; statistics draw the canvas icons', () => {
 const space = readFileSync(new URL('../public/space.js', import.meta.url), 'utf8');
 assert.match(space, /\['special','特殊'\]/); assert.doesNotMatch(space, /特殊的日子|🧸|🌷|🍒|🩹|☁️/);
 const statistics = readFileSync(new URL('../public/statistics.js', import.meta.url), 'utf8');
 assert.match(statistics, /lineIcon\(key\)/); assert.doesNotMatch(statistics, /icon-wash/);
});
test('call timer formats minutes and seconds for the call screen', async () => {
 const {callClock} = await import('../public/look-call.js');
 assert.equal(callClock(0), '00:00'); assert.equal(callClock(402000), '06:42'); assert.equal(callClock(-5), '00:00'); assert.equal(callClock(3600000), '60:00');
});
test('Memory: 4 main tabs plus 更多, and every earlier view is still reachable (User 2026-10-25)', () => {
 const ui = readFileSync(new URL('../public/memory-ui.js', import.meta.url), 'utf8');
 const groups = ui.slice(ui.indexOf('const groups=['), ui.indexOf('// Only things waiting for User'));
 for (const name of ['记忆', '约定与计划', '人物', '待处理', '更多']) assert.ok(groups.includes(`['${name}',`), name);
 for (const key of ['active', 'recent', 'pinned', 'cold', 'agreements', 'plans', 'characters', 'aliases', 'knowledge', 'review', 'forgot', 'history', 'trash', 'imports', 'legacy']) assert.ok(groups.includes(`['${key}',`), key);
 const css = readFileSync(new URL('../public/look.css', import.meta.url), 'utf8');
 assert.match(css, /\.memory-maintabs\{display:grid;grid-template-columns:repeat\(5,/);
 assert.match(css, /\.memory-maintabs\{display:flex\}/, 'main tabs share the row by their text, so none is cut on a phone');
 const actions = readFileSync(new URL('../public/message-actions.js', import.meta.url), 'utf8');
 assert.match(actions, /他忘了：记下这条回复没想起来的事/);
});
