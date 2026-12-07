import {Marked} from '../public/vendor/marked.js';
const escape=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const parser=new Marked({gfm:true,breaks:true,renderer:{html:t=>escape(t.text),image:t=>escape(t.text?`[图片：${t.text}]`:'[图片]')}});
const decode=text=>text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(all,key)=>{
 if(key[0]==='#'){const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));return n>0&&n<=0x10ffff?String.fromCodePoint(n):all;}
 return {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0'}[key.toLowerCase()]??all;
});
export function renderedSelectionForms(source){
 const html=parser.parse(String(source));
 return [false,true].map(lines=>decode(html.replace(/<[^>]*>/g,tag=>lines&&/^<(?:br\b|\/(?:p|h[1-6]|li|tr|td|th|pre|blockquote)\b)/i.test(tag)?'\n':'').replace(/\n+/g,lines?'\n':'')));
}
