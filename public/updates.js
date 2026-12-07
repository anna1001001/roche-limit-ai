import {uiAttr} from './i18n.js';
import './i18n-space.js';
const features=['notes','diary','memory','anniversaries','tools'];let tokens={};
const key=n=>'roche-seen-feature-v1:'+n;
function seen(n){try{return localStorage.getItem(key(n))||'';}catch{return seenFallback[n]||'';}}
const seenFallback={};
export function unreadMemory(group){return Boolean(tokens.memoryGroups?.[group]&&tokens.memoryGroups[group]!==seen('memory:'+group));}
export function setMemoryUpdates(groups){tokens.memoryGroups=groups;paint();}
export function markMemorySeen(group){const token=tokens.memoryGroups?.[group];if(token===undefined)return;seenFallback['memory:'+group]=token;try{localStorage.setItem(key('memory:'+group),token);}catch{}paint();}
function paint(){for(const n of features){const tile=document.querySelector(`.home-tile[data-feature="${n}"]`);if(!tile)continue;const unread=n==='memory'&&tokens.memoryGroups?Object.keys(tokens.memoryGroups).some(unreadMemory):Boolean(tokens[n]&&tokens[n]!==seen(n));let star=tile.querySelector('.feature-update-star');if(unread&&!star){star=document.createElement('span');star.className='feature-update-star';star.setAttribute('role','img');uiAttr(star,'aria-label','有新内容');tile.insertBefore(star,tile.querySelector('strong'));}if(!unread)star?.remove();}}
export function markFeatureSeen(name,token){if(!features.includes(name)||token===undefined)return;seenFallback[name]=token;try{localStorage.setItem(key(name),token);}catch{}tokens[name]=token;paint();}
export async function refreshIndicators(){try{const r=await fetch('/api/updates');if(!r.ok)return;tokens=await r.json();paint();}catch{}}
window.addEventListener('storage',paint);
