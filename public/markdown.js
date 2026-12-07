import {uiAttr} from './i18n.js';
import './i18n-chat.js';
import {Marked} from './vendor/marked.js';
import DOMPurify from './vendor/purify.js';

const escape=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const parser=new Marked({gfm:true,breaks:true,renderer:{
 html:token=>escape(token.text),
 // A model-written image URL must not silently load a remote resource.
 image:token=>escape(token.text?`[图片：${token.text}]`:'[图片]'),
}});
export function renderMarkdown(target,source){
 target.classList.add('markdown-body');
 try{
  const fragment=DOMPurify.sanitize(parser.parse(String(source)),{
   RETURN_DOM_FRAGMENT:true,
   ALLOWED_TAGS:['p','br','strong','em','del','s','h1','h2','h3','h4','h5','h6','ul','ol','li','blockquote','pre','code','hr','a','table','thead','tbody','tr','th','td','input'],
   ALLOWED_ATTR:['href','title','start','align','type','checked','disabled'],
   ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false,
  });
  for(const link of fragment.querySelectorAll('a')){
   if(!/^(https?:\/\/|mailto:)/i.test(link.getAttribute('href')||'')){link.replaceWith(...link.childNodes);continue;}
   link.target='_blank';link.rel='noopener noreferrer';
  }
  for(const checkbox of fragment.querySelectorAll('input')){checkbox.type='checkbox';checkbox.disabled=true;checkbox.tabIndex=-1;}
  for(const table of fragment.querySelectorAll('table')){
   const wrap=document.createElement('div');wrap.className='markdown-table';wrap.tabIndex=0;wrap.setAttribute('role','region');uiAttr(wrap,'aria-label','表格，可左右滚动');table.replaceWith(wrap);wrap.append(table);
  }
  for(const pre of fragment.querySelectorAll('pre')){pre.tabIndex=0;uiAttr(pre,'aria-label','代码，可左右滚动');}
  target.replaceChildren(fragment);
 }catch{target.textContent=source;}
}
