import {lineIconNode} from './look.js?v=look-1';
const NS='http://www.w3.org/2000/svg';
const svgEl=(tag,attrs={})=>{const e=document.createElementNS(NS,tag);for(const[k,v]of Object.entries(attrs))e.setAttribute(k,v);return e;};
const settingsGlyph='<path d="M3.5 7h2.5M11 7h9.5M3.5 17h9.5M18 17h2.5"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>';
// Feature entries use the LOOK line icons (one scheme-coloured accent per icon).
export function paintIcons(){
 for (const button of document.querySelectorAll('.home-tile[data-feature]:not(.look-days), .nav-button[data-feature]')) {
  const svg = lineIconNode(button.dataset.feature);
  if (!svg) continue;
  const tile = button.querySelector('.tile-icon'), existing = button.querySelector('svg');
  if (tile) tile.replaceChildren(svg);
  else if (existing) existing.replaceWith(svg);
  else button.prepend(svg);
 }
 for(const b of document.querySelectorAll('.settings-trigger:not(.chat-toolbar .settings-trigger)')){const target=b.querySelector('.tile-icon')||b.querySelector('svg');if(!target)continue;const svg=svgEl('svg',{viewBox:'0 0 24 24','aria-hidden':'true',class:'settings-glyph'});svg.innerHTML=settingsGlyph;if(target.classList.contains('tile-icon'))target.replaceChildren(svg);else target.replaceWith(svg);}
}
