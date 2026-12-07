import './i18n-space.js';
// LOOK: the named colour schemes and the thin line icon set from User's design canvas.
// Importing this module never touches the DOM, so tests can read the tables directly.

// Token order of every scheme row: accent, text on accent, accent text, soft background,
// soft text, my bubble, my bubble text, icon accent, my bubble edge ('-' = no edge).
export const SCHEME_TOKENS = ['acc','onAcc','accText','soft','softText','me','meText','ico','meEdge'];
export const SCHEMES = [
 {id:'terracotta',name:'陶土',en:'Terracotta',key:'#D97757',check:'#FFFFFF',desc:'默认。Clawd 的橙，像烧过的陶土。',light:'B5532F FFFFFF A94F2B F8E7DE 9C4A27 B5532F FFFFFF D97757 -',dark:'E58A69 1A1210 F0A88D 3A2A26 F0A88D E58A69 1A1210 E58A69 -'},
 {id:'blossom',name:'樱雾',en:'Blossom Mist',key:'#FFD4E7',check:'#4A1730',desc:'隔着一层薄雾看樱花。',light:'A84873 FFFFFF A2436E FFD4E7 8A3460 FFD4E7 4A1730 C2588A F2B8D0',dark:'FFD4E7 3A1328 FFC4DD 3D2733 FFD4E7 5A3346 FFEAF3 F2A7C8 -'},
 {id:'glacier',name:'冰川',en:'Glacier',key:'#DBF4FF',check:'#133A4D',desc:'冰面底下透出来的那点蓝。',light:'2D7598 FFFFFF 2A7093 DBF4FF 1F5672 DBF4FF 133A4D 3E8DB5 B7DCEE',dark:'DBF4FF 12303F A9DDF5 1F3340 CBEEFF 24445A E8F7FF 8CCDEB -'},
 {id:'celadon',name:'青瓷',en:'Celadon',key:'#B4E0C9',check:'#143A2A',desc:'宋瓷釉面的青绿。',light:'2E7556 FFFFFF 2B7052 B4E0C9 1F5640 B4E0C9 143A2A 3F9470 93C9AE',dark:'B4E0C9 123024 A6D9BE 1F3229 B4E0C9 2A4A3A E6F6ED 8FCBAB -'},
 {id:'lagoon',name:'潟湖',en:'Lagoon',key:'#22A8A5',check:'#FFFFFF',desc:'被沙洲围住的一湾绿松石色浅海。',light:'22A8A5 0B2B2A 177672 D3EFEE 125E5C 22A8A5 0B2B2A 1E9A97 -',dark:'22A8A5 06201F 5CCFCB 143533 7FDAD6 22A8A5 06201F 4CC4C0 -'},
 {id:'azalea',name:'杜鹃',en:'Azalea',key:'#E6407B',check:'#FFFFFF',desc:'春天山坡上开得最盛的那一丛。',light:'D6336D FFFFFF C42A63 FCE0EA A0204F D6336D FFFFFF E6407B -',dark:'F27AA3 2A0614 F58AAE 3E1C29 F7A3C0 B8305F FFFFFF F27AA3 -'},
 {id:'vanilla',name:'香草',en:'Vanilla',key:'#FFFEDB',check:'#3B3428',desc:'奶油香草，配一杯深色浓缩。',light:'3B3428 FFFEDB 806A12 FFF8C9 5E4E0E FFFEDB 3B3428 B38A12 E3D99A',dark:'FFFEDB 2E2A1C FFF3A8 34311F FFF6BF 3C3826 FFFBE0 F2D676 -'},
 {id:'pine',name:'松林',en:'Pine',key:'#294738',check:'#FFFFFF',desc:'雨后松林的深绿。',light:'294738 FFFFFF 294738 E1EBE5 294738 294738 F1F6F2 2F5A44 -',dark:'8FC2A6 102419 9CCCB1 1E2D25 A9D5BC 294738 E8F2EC 8FC2A6 -'},
 {id:'wisteria',name:'紫藤',en:'Wisteria',key:'#EBBEFA',check:'#3A1650',desc:'廊下垂下来的紫藤花。',light:'8447A6 FFFFFF 7F42A0 EBBEFA 5E2C7A EBBEFA 3A1650 9D5CC2 D9A3EE',dark:'EBBEFA 2E1440 E3B1F5 33243D EBBEFA 4A3357 F7EAFE D69BEF -'},
 {id:'sprout',name:'新芽',en:'Sprout',key:'#E7F7DF',check:'#1F3A18',desc:'早春刚冒头的嫩芽。',light:'3F7D32 FFFFFF 3D7A30 E7F7DF 2E5E24 E7F7DF 1F3A18 5A9A48 C9E3BC',dark:'E7F7DF 1C3316 C3E6B2 22301D D7F0CB 33482B F0FBEA A5D68E -'},
 {id:'seasalt',name:'海盐',en:'Sea Salt',key:'#71AAC3',check:'#0F2A36',desc:'阴天里灰蓝色的海。',light:'71AAC3 0F2A36 2F6F8A DCEBF2 245A71 71AAC3 0F2A36 4F8FAD -',dark:'71AAC3 0B2029 9CC8DB 1B2C34 A8D0E1 71AAC3 0B2029 8CC0D6 -'}
];
export const DEFAULT_SCHEME = 'terracotta';
export const schemeById = id => SCHEMES.find(s => s.id === id) || SCHEMES[0];
export function schemeTokens(id, dark) {
 const row = schemeById(id)[dark ? 'dark' : 'light'].split(' '), tokens = {};
 SCHEME_TOKENS.forEach((key, i) => { tokens[key] = row[i] === '-' ? 'transparent' : '#' + row[i]; });
 return tokens;
}

// WCAG relative luminance; used to keep the bubble text readable on its bubble colour.
function luminance(hex) {
 const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
 return .2126 * r + .7152 * g + .0722 * b;
}
export function contrastRatio(a, b) { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); }
// Light bubbles get the scheme's own deep shade, dark bubbles a light one; fall back to plain ink.
export function bubbleText(bubble, preferred) {
 if (preferred && contrastRatio(bubble, preferred) >= 4.5) return preferred;
 return contrastRatio(bubble, '#1E1D1B') >= contrastRatio(bubble, '#FFFFFF') ? '#1E1D1B' : '#FFFFFF';
}

// Each icon is [key strokes, accent strokes, accent fill] on a 24px grid. Key strokes use the
// neutral ink; the accent parts follow the selected scheme, one small coloured touch per icon.
export const ICONS = {
 wechat:['M15.8 8.2C15.1 5.6 12.6 4 9.5 4 5.7 4 2.8 6.6 2.8 9.8c0 1.9 1 3.4 2.7 4.5l-.7 2.6 3-1.5h1.4 M7.2 8.5h.12 M11.1 8.5h.12','M21.3 14.6c0-2.7-2.6-4.9-5.8-4.9s-5.8 2.2-5.8 4.9 2.6 4.9 5.8 4.9c.8 0 1.5-.1 2.2-.4l2.9 1.4-.7-2.5c.9-.9 1.4-2.1 1.4-3.4Z M13.8 14h.12 M17.3 14h.12',''],
 chat:['M5.5 5h13A1.5 1.5 0 0 1 20 6.5v8a1.5 1.5 0 0 1-1.5 1.5H10l-4 3.5V16h-.5A1.5 1.5 0 0 1 4 14.5v-8A1.5 1.5 0 0 1 5.5 5Z','','M8.2 10.7a1 1 0 1 0 2 0a1 1 0 1 0-2 0Z M11 10.7a1 1 0 1 0 2 0a1 1 0 1 0-2 0Z M13.8 10.7a1 1 0 1 0 2 0a1 1 0 1 0-2 0Z'],
 diary:['M6.5 3.5h11A1.5 1.5 0 0 1 19 5v14a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5Z M8.5 3.5v17 M11.5 13h4.5 M11.5 16.5h3','','M13.5 3.5h3.5v6.5l-1.75-1.4-1.75 1.4Z'],
 album:['M5.5 5h13A1.5 1.5 0 0 1 20 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-11A1.5 1.5 0 0 1 5.5 5Z M4 15.5l4.5-4.5 4 4 2.5-2.5 5 5','','M14.4 9.5a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0Z'],
 anniversaries:['M5.5 5.5h13A1.5 1.5 0 0 1 20 7v11.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5V7a1.5 1.5 0 0 1 1.5-1.5Z M4 9.5h16 M8.5 3.5v4 M15.5 3.5v4','','M12 11.2c.35 1.95 1.3 2.9 3.25 3.25-1.95.35-2.9 1.3-3.25 3.25-.35-1.95-1.3-2.9-3.25-3.25 1.95-.35 2.9-1.3 3.25-3.25Z'],
 'plot-threads':['M15.6 2.6l3.8 3.8 M17.5 4.5l-5.6 5.6 M3.5 20h5.5 M15 20h5.5 M9 20c.8 1.5 5.2 1.5 6 0','','M10.1 8.3L13.7 11.9L10.87 14.73A2.55 2.55 0 0 1 7.27 11.13Z'],
 calls:['M5.5 3.5h3l1.5 4-2 1.5a10 10 0 0 0 7 7l1.5-2 4 1.5v3a1.5 1.5 0 0 1-1.6 1.5A15.5 15.5 0 0 1 4 5.1a1.5 1.5 0 0 1 1.5-1.6Z','M14.5 3.5a6 6 0 0 1 6 6 M14.5 7a2.5 2.5 0 0 1 2.5 2.5',''],
 memory:['M7.5 6h9l3.5 4.5L12 20.5 4 10.5Z M4 10.5h16 M10 6l-1.8 4.5L12 20.5l3.8-10L14 6','','M8.2 10.5h7.6L12 20.5Z M19.5 1.8c.2 1 .6 1.4 1.6 1.6-1 .2-1.4.6-1.6 1.6-.2-1-.6-1.4-1.6-1.6 1-.2 1.4-.6 1.6-1.6Z'],
 notes:['M5 5.5A1.5 1.5 0 0 1 6.5 4h11A1.5 1.5 0 0 1 19 5.5V14l-6 6H6.5A1.5 1.5 0 0 1 5 18.5Z M19 14h-4.5a1.5 1.5 0 0 0-1.5 1.5V20 M8.5 9.5h7 M8.5 13h4','','M9.2 2.5l5.6.5-.25 3-5.6-.5Z'],
 phonograph:['M11 5.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15Z M20.5 4.7v6.3l-4.5 3.5 M6.6 11a4.8 4.8 0 0 1 2.2-2.6','','M8.4 13a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0Z M19.3 3.5a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0Z'],
 calendar:['M5.5 5.5h13A1.5 1.5 0 0 1 20 7v11.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5V7a1.5 1.5 0 0 1 1.5-1.5Z M4 9.5h16 M8.5 3.5v4 M15.5 3.5v4 M8 13.5h.01 M12 13.5h.01 M16 13.5h.01 M8 17h.01 M12 17h.01','','M14.6 15.6h2.8v2.8h-2.8Z'],
 activity:['M12 6.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11Z','M3.07 15.25A9.5 3.2 -20 0 0 20.93 8.75','M18.2 4.3a1.4 1.4 0 1 0 2.8 0a1.4 1.4 0 1 0-2.8 0Z'],
 tools:['M4 9.5h16v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5Z M9 9.5V7a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 7v2.5 M4 13.5h6 M14 13.5h6','','M10.25 12h3.5v3.5h-3.5Z'],
 statistics:['M3.5 20h17 M5.5 13h2.6v7H5.5Z M15.9 9.5h2.6V20h-2.6Z','','M10.7 5h2.6v15h-2.6Z'],
 // Settings sections.
 appearance:['M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16Z','','M12 4a8 8 0 0 1 0 16Z'],
 profiles:['M6 8.5a3 3 0 1 0 6 0a3 3 0 1 0-6 0Z M3.5 19.5c.4-3.1 2.5-5 5.5-5s5.1 1.9 5.5 5','M15 5.7a2.8 2.8 0 1 1 0 5.6 M16.5 14.6c2.2.4 3.6 2.1 4 4.9',''],
 model:['M7.5 7.5h9v9h-9Z M10 4v3.5 M14 4v3.5 M10 16.5V20 M14 16.5V20 M4 10h3.5 M4 14h3.5 M16.5 10H20 M16.5 14H20','','M10.3 10.3h3.4v3.4h-3.4Z'],
 persona:['M8.5 4.5H18A1.5 1.5 0 0 1 19.5 6v9.5 M6 7.5h9A1.5 1.5 0 0 1 16.5 9v9.5A1.5 1.5 0 0 1 15 20H6a1.5 1.5 0 0 1-1.5-1.5V9A1.5 1.5 0 0 1 6 7.5Z','','M10.5 16.4s-2.9-1.7-2.9-3.7a1.45 1.45 0 0 1 2.9-.4 1.45 1.45 0 0 1 2.9.4c0 2-2.9 3.7-2.9 3.7Z'],
 behavior:['M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2H5Z','M10 21h4','M16.5 4.5a2 2 0 1 0 4 0a2 2 0 1 0-4 0Z'],
 usage:['M4.5 17.5a8 8 0 1 1 15 0','M12 15l3.6-4.6','M10.5 15a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0Z'],
 costs:['M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16Z','M14.5 9.2c-.5-.8-1.4-1.2-2.5-1.2-1.4 0-2.5.8-2.5 2s1.1 1.6 2.5 2 2.5.9 2.5 2-1.1 2-2.5 2c-1.1 0-2.1-.5-2.6-1.3 M12 6.5v1.5 M12 16v1.5',''],
 mobile:['M8 3.5h8A1.5 1.5 0 0 1 17.5 5v14a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 19V5A1.5 1.5 0 0 1 8 3.5Z M10.5 6h3','M10.5 17.5h3',''],
 speech:['M4 10.5v3 M8 8v8 M16 8v8 M20 10.5v3','M12 4.5v15',''],
 export:['M4.5 14.5V18A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-3.5','M12 4.5v10 M8 11l4 4 4-4',''],
 // Calendar record kinds.
 todo:['M5.5 4.5h13A1.5 1.5 0 0 1 20 6v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18V6a1.5 1.5 0 0 1 1.5-1.5Z','M8 12.5l3 3 5.5-6.5',''],
 period:['M12 3.5C9 7.5 6.5 10.6 6.5 14a5.5 5.5 0 0 0 11 0c0-3.4-2.5-6.5-5.5-10.5Z','','M8 14.5h8a4 4 0 0 1-8 0Z'],
 sick:['M10 14.5V5.5a2 2 0 0 1 4 0v9a3.5 3.5 0 1 1-4 0Z','M12 16V9','M10.6 17.4a1.4 1.4 0 1 0 2.8 0a1.4 1.4 0 1 0-2.8 0Z'],
 sad:['M7 16.5a4 4 0 0 1-.4-8 5.5 5.5 0 0 1 10.6 1.5 3.3 3.3 0 0 1 .3 6.5Z','M9 19.5l-.6 1.6 M13 19.5l-.6 1.6 M17 19.5l-.6 1.6',''],
 special:['M17.5 14.5v5 M15 17h5','','M11 4c.6 3.4 2.2 5 5.6 5.6-3.4.6-5 2.2-5.6 5.6-.6-3.4-2.2-5-5.6-5.6C8.8 9 10.4 7.4 11 4Z'],
 // Story statistics behaviours.
 kiss:['M3.5 12c2.5-3.5 5-4.5 6.5-3.5.8.5 1.4.5 2 0s1.2-.5 2 0c1.5-1 4 0 6.5 3.5-2.5 3.5-5.5 5-8.5 5s-6-1.5-8.5-5Z','M3.5 12c3 1 5.8 1.3 8.5 1.3s5.5-.3 8.5-1.3',''],
 hug:['M6 7.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0Z M3 20c0-4 2.4-7 5.5-7','M15.5 5a2.5 2.5 0 1 1 0 5 M20.5 20c0-3.6-1.9-6.4-5-7 M6.5 15.5c2.8 2.2 8.2 2.2 11 0',''],
 argument:['M4.5 5.5h9A1.5 1.5 0 0 1 15 7v5a1.5 1.5 0 0 1-1.5 1.5H8l-3 2.5v-2.5h-.5A1.5 1.5 0 0 1 3 12V7a1.5 1.5 0 0 1 1.5-1.5Z','','M17.5 9l-3 5.5h3l-1.5 5.5 4.5-7h-3l1.5-4Z'],
 breakup:['M12 20s-8-4.8-8-10.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.5C20 15.2 12 20 12 20Z','M12 7l-1.5 4 3 2.5-2 3.5',''],
 reconcile:['M3.5 12a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0Z','M11.5 12a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0Z',''],
 cry:['M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16Z M8.5 10.5h1.5 M14 10.5h1.5 M9.5 16.2c1.5-1.3 3.5-1.3 5 0','','M8.8 12.3c-.8 1.2-1.2 2-1.2 2.6a1.2 1.2 0 0 0 2.4 0c0-.6-.4-1.4-1.2-2.6Z'],
 promise:['M12 9.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11Z','','M9.5 4h5l1.5 2-4 3.5L8 6Z'],
 apology:['M12 13v7.5 M12 18c-2-.3-3.5-1.5-4-3.5 2 .2 3.5 1.3 4 3.5Z','','M12 3.8a2.1 2.1 0 0 1 2.1 2.1 2.1 2.1 0 0 1 1.3 3.6 2.1 2.1 0 0 1-2.1 2.6 2.1 2.1 0 0 1-1.3-.5 2.1 2.1 0 0 1-1.3.5 2.1 2.1 0 0 1-2.1-2.6 2.1 2.1 0 0 1 1.3-3.6A2.1 2.1 0 0 1 12 3.8Z']
};
// Markup for one icon; colours come from look.css (.line-icon .li-k/.li-o/.li-a).
export function lineIcon(name, className = '') {
 const icon = ICONS[name]; if (!icon) return '';
 const [k, o, a] = icon, part = (cls, d) => d ? `<path class="${cls}" d="${d}"/>` : '';
 return `<svg class="line-icon${className ? ' ' + className : ''}" viewBox="0 0 24 24" aria-hidden="true">${part('li-a', a)}${part('li-k', k)}${part('li-o', o)}</svg>`;
}
export function lineIconNode(name, className) {
 const holder = document.createElement('span'); holder.innerHTML = lineIcon(name, className); return holder.firstElementChild;
}

// --- Applying the scheme (browser only) ---
const STORAGE = 'roche-scheme';
let current = DEFAULT_SCHEME;
export const tokenProperty = name => '--' + name.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
export function savedScheme() {
 let id = DEFAULT_SCHEME; try { id = localStorage.getItem(STORAGE) || id; } catch {}
 return SCHEMES.some(s => s.id === id) ? id : DEFAULT_SCHEME;
}
export function currentScheme() { return current; }
export function applyScheme(id = current) {
 current = schemeById(id).id;
 const root = document.documentElement, dark = root.dataset.theme === 'dark', tokens = schemeTokens(current, dark);
 tokens.meText = bubbleText(tokens.me, tokens.meText);
 root.dataset.scheme = current;
 for (const [key, value] of Object.entries(tokens)) root.style.setProperty(tokenProperty(key), value);
 document.dispatchEvent(new CustomEvent('roche-scheme', {detail: current}));
}
export function chooseScheme(id) { try { localStorage.setItem(STORAGE, schemeById(id).id); } catch {} applyScheme(id); }
export function initLook() {
 applyScheme(savedScheme());
 // Dark mode swaps every scheme to its night row, so follow data-theme changes from app.js.
 new MutationObserver(() => applyScheme()).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
}
