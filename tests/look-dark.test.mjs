import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SCHEMES,schemeTokens,contrastRatio} from '../public/look.js';
import {callTitle,callDayLabel,callDuration,callTime,groupCallsByDay} from '../public/call-history.js';

// Second LOOK pass (User's iPhone review): dark mode is the primary design. Synthetic data only.
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../public/look.css');
const block = selector => { const at = css.indexOf(selector + '{'); assert.ok(at >= 0, selector); return css.slice(at, css.indexOf('}', at)); };
const blend = (hex, alpha, under) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * alpha + parseInt(under.slice(i, i + 2), 16) * (1 - alpha)).toString(16).padStart(2, '0')).join('');

test('dark surfaces use the F-Page dark tokens', () => {
 const dark = block(':root[data-theme=dark]');
 for (const token of ['--lk-bg:#121117', '--lk-card:#1C1B22', '--lk-card2:#26242D', '--lk-text:#F1EEE9', '--lk-body:#D9D5CF', '--lk-sec:#A6A1A9', '--lk-hair:rgba(255,255,255,.06)']) assert.ok(dark.includes(token), token);
 const page = css.slice(css.indexOf('/* ---------- Feature pages'));
 for (const token of ['--seg-bg:rgba(118,118,128,.24)', '--seg-pill:#3E3B46', '--board:#2A2520']) assert.ok(page.includes(token), token);
 // Text on every dark surface stays at 4.5:1 or better.
 for (const ground of ['#121117', '#1C1B22', '#26242D']) for (const ink of ['#F1EEE9', '#D9D5CF', '#A6A1A9']) assert.ok(contrastRatio(ink, ground) >= 4.5, ink + ' on ' + ground);
 assert.doesNotMatch(css, /background:#000(000)?\b|background:black/i, 'no pure black');
 assert.match(css, /input::placeholder,textarea::placeholder\{color:var\(--lk-sec\);opacity:1\}/);
});

test('each of the 11 schemes keeps its dark accents readable on the dark pages', () => {
 for (const scheme of SCHEMES) {
  const t = schemeTokens(scheme.id, true);
  for (const ground of ['#121117', '#1C1B22', '#26242D']) assert.ok(contrastRatio(t.accText, ground) >= 4.5, `${scheme.name} accent text on ${ground}`);
  assert.ok(contrastRatio(t.onAcc, t.acc) >= 4.5, `${scheme.name} button`);
  assert.ok(contrastRatio(t.softText, t.soft) >= 4.5, `${scheme.name} soft`);
 }
});

test('小纸条: dark papers keep each colour, light ink, readable names; the tabs and the search are separate', () => {
 const papers = [...css.matchAll(/:root\[data-theme=dark\] \.sticky\.([a-z]+)\{background:(#[0-9A-F]{6})\}/g)];
 assert.deepEqual(papers.map(m => m[1]).sort(), ['aqua', 'butter', 'coral', 'lavender', 'lilac', 'mint', 'oat', 'peach', 'periwinkle', 'rose', 'sage', 'sky']);
 for (const [, name, paper] of papers) {
  assert.ok(contrastRatio('#F1EEE9', paper) >= 4.5, name);
  assert.ok(contrastRatio(blend('#F1EEE9', .72, paper), paper) >= 4.5, name + ' author line');
 }
 // Light papers (space.css) with the darker author line.
 for (const paper of ['#EEE4B8', '#ECD0D4', '#D0E1D2', '#DED5E9', '#D0E0E9', '#EED6C0', '#F2BFB5', '#C4D2B5', '#E7C5DF', '#BFE3DF', '#E7DCCB', '#CBD1EE']) assert.ok(contrastRatio(blend('#2A2620', .72, paper), paper) >= 4.5, paper);
 assert.match(css, /--note-sec:rgba\(42,38,32,\.72\)/); assert.match(css, /\.note-author,#space-view \.note-wall small\{font-size:10\.5px;color:var\(--note-sec\);opacity:1\}/);
 const space = read('../public/space.js'), notes = space.slice(space.indexOf("if (feature === 'notes')"), space.indexOf("if(notesArchived==='trash')"));
 assert.match(notes, /toolbar\.className = 'notes-toolbar'/);
 assert.match(notes, /make\('div','look-seg'\)/); assert.match(notes, /setAttribute\('role','tablist'\)/); assert.match(notes, /setAttribute\('role','tab'\)/);
 for (const label of ['墙上的纸条', '已收起', '回收站', '找一句话…', '搜索纸条']) assert.ok(notes.includes(label), label);
 assert.match(notes, /make\('label','notes-search'\)/); assert.match(notes, /toolbar\.append\(tabs,find\)/);
 assert.doesNotMatch(notes, /memory-tabs/);
 assert.match(css, /\.look-seg\{position:relative;display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
 assert.match(css, /#space-view \.notes-toolbar\{display:flex;flex-direction:column;gap:10px/);
 assert.match(css, /:root\[data-theme=dark\] #note-full-author\{opacity:1;color:var\(--note-sec\)\}/);
});

test('通话记录: titles, day groups and lengths for the F-Page cards', () => {
 const now = new Date(2026, 9, 24, 23, 59);
 assert.equal(callTitle(new Date(2026, 9, 24, 23, 40)), '深夜的电话');
 assert.equal(callTitle(new Date(2026, 9, 24, 2, 0)), '深夜的电话');
 assert.equal(callTitle(new Date(2026, 9, 24, 12, 15)), '中午的电话');
 assert.equal(callTitle(new Date(2026, 9, 24, 18, 30)), '傍晚的电话');
 assert.equal(callTime(new Date(2026, 9, 24, 7, 5)), '07:05');
 assert.equal(callDayLabel(new Date(2026, 9, 24, 8), now), '今天');
 assert.equal(callDayLabel(new Date(2026, 9, 23, 23), now), '昨天');
 assert.equal(callDayLabel(new Date(2026, 9, 21, 12), now), '10 月 21 日 · 周三');
 assert.equal(callDayLabel(new Date(2025, 11, 31, 12), now), '2025 年 12 月 31 日 · 周三');
 assert.equal(callDuration('2026-10-24T10:00:00Z', '2026-10-24T10:18:24Z'), '18:24');
 assert.equal(callDuration('2026-10-24T10:00:00Z', '2026-10-24T11:02:05Z'), '1:02:05');
 assert.equal(callDuration('2026-10-24T10:00:00Z', null), '');
 const calls = [new Date(2026, 9, 24, 23, 40), new Date(2026, 9, 24, 9), new Date(2026, 9, 21, 12)].map((d, i) => ({id: 'c' + i, started: d.toISOString()}));
 assert.deepEqual(groupCallsByDay(calls, now).map(g => [g.label, g.calls.map(c => c.id)]), [['今天', ['c0', 'c1']], ['10 月 21 日 · 周三', ['c2']]]);
});

test('通话记录 keeps every function and its toolbar stays one row', () => {
 const js = read('../public/call-history.js');
 // Story pill (the real select), 回收站 and 刷新 as compact pills, then the note.
 for (const text of ["'所属故事'", "'通话记录所属故事'", "'刷新记录'", "'回收站'", "'返回通话记录'", "toolbar.append(label,recycle,refresh)", "'最近 '", '重播本地录音不产生生成费用']) assert.ok(js.includes(text), text);
 // Expand, replay (row button and each recording), memory confirmation, favourites, recycle bin.
 for (const text of ["make('details','call-archive-card')", "'/api/phone/audio/'", "'加入留声机'", "action:'favorite'", "action:trash?'restore':'trash'", "'移入回收站'", "'恢复通话'", "'选择片段，确认存入记忆'", "action:'save'", "'整理并保存记忆'", "make('button','call-play')", 'onended=()=>next(i+1)']) assert.ok(js.includes(text), text);
 assert.match(css, /#space-view \.call-archive-toolbar\{display:flex;align-items:center;gap:8px;flex-wrap:nowrap/);
 assert.match(css, /#space-view \.call-pill\{flex:none;[^}]*white-space:nowrap/);
 assert.match(css, /#space-view #space-toolbar \.call-story select\{flex:1;width:100%;min-width:0;[^}]*text-overflow:ellipsis/);
 assert.match(css, /#space-view \.call-play\{[^}]*background:var\(--soft\);color:var\(--soft-text\)/);
});

test('dialogs follow dark mode: call screen tiles and the memory confirmation', () => {
 assert.match(css, /:root\[data-theme=dark\] \.look-call-turn\[aria-pressed=true\]\{background:#3E3B46;color:#F1EEE9/);
 assert.match(css, /:root\[data-theme=dark\]\{--call-bg:linear-gradient\(180deg,#1C1B22,#121117\)/);
 assert.match(css, /dialog\.memory-dialog\{border:0;border-radius:24px;background:var\(--lk-card\);color:var\(--lk-text\)/);
 assert.match(css, /dialog\.memory-dialog \.memory-controls>button:first-child\{color:var\(--lk-text\)\}/);
});
