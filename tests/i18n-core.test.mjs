import test from 'node:test';
import assert from 'node:assert/strict';

let serial=0;
async function isolated(storage,run){
 const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage'),doc=globalThis.document;
 delete globalThis.document;
 Object.defineProperty(globalThis,'localStorage',{configurable:true,...storage});
 try{const core=await import('../public/i18n.js?isolated='+ ++serial);await run(core);}
 finally{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else delete globalThis.localStorage;if(doc===undefined)delete globalThis.document;else globalThis.document=doc;}
}

function dom(){
 const all=[],document={documentElement:{lang:''},dispatchEvent(){},createTextNode:data=>({nodeType:3,data:String(data),parentNode:null}),querySelectorAll:()=>all.filter(n=>n.matches())};
 class Element{
  constructor(){this.nodeType=1;this.ownerDocument=document;this.attrs=new Map();this.children=[];this.isConnected=false;all.push(this);}
  append(...children){for(const child of children){child.parentNode=this;this.children.push(child);}}
  replaceChildren(...children){for(const child of this.children)child.parentNode=null;this.children=[];this.append(...children);}
  get textContent(){return this.children.map(n=>n.nodeType===3?n.data:n.textContent).join('');}
  set textContent(value){this.replaceChildren();if(String(value)!=='')this.append(document.createTextNode(value));}
  setAttribute(k,v){this.attrs.set(k,String(v));}
  getAttribute(k){return this.attrs.get(k)??null;}
  hasAttribute(k){return this.attrs.has(k);}
  removeAttribute(k){this.attrs.delete(k);}
  matches(){return [...this.attrs.keys()].some(k=>k==='data-i18n'||['title','placeholder','aria-label','alt'].some(a=>k==='data-i18n-'+a));}
  querySelectorAll(){return this.children.filter(n=>n.nodeType===1&&n.matches());}
 }
 return {document,Element};
}

test('language defaults to Chinese for missing, invalid or blocked storage',async()=>{
 for(const stored of [null,'invalid','zh'])await isolated({value:{getItem:()=>stored}},async core=>assert.equal(core.getLanguage(),'zh'));
 await isolated({get(){throw new DOMException('blocked','SecurityError');}},async core=>{assert.equal(core.getLanguage(),'zh');assert.doesNotThrow(()=>core.setLanguage('en'));assert.equal(core.getLanguage(),'en');});
});

test('saved language is read on the next module load and blocked writes do not prevent switching',async()=>{
 const data=new Map(),storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
 await isolated({value:storage},async core=>{core.setLanguage('en');assert.equal(data.get(core.languageKey),'en');});
 await isolated({value:storage},async core=>{assert.equal(core.getLanguage(),'en');core.setLanguage('zh');assert.equal(data.get(core.languageKey),'zh');});
 await isolated({value:{getItem:()=> 'en',setItem(){throw new DOMException('blocked','QuotaExceededError');}}},async core=>{assert.equal(core.getLanguage(),'en');assert.doesNotThrow(()=>core.setLanguage('zh'));assert.equal(core.getLanguage(),'zh');});
});

test('off-DOM dynamic bindings survive language changes without replacing appended controls or reused content',async()=>{
 await isolated({value:{getItem:()=>null,setItem(){}}},async core=>{
  core.registerCatalog({'保存':'Save','关闭':'Close','标签 {name}':'Label {name}'});
  const {document,Element}=dom();globalThis.document=document;
  const label=core.uiTextDyn(new Element(),()=>core.t('保存')),input=new Element();input.value='保存 设置 关闭';label.append(input);
  core.setLanguage('en');assert.equal(label.children[0].data,'Save');assert.equal(label.children[1],input);assert.equal(input.value,'保存 设置 关闭');
  label.isConnected=true;core.setLanguage('zh');assert.equal(label.children[0].data,'保存');assert.equal(label.children[1],input);
  label.replaceChildren(document.createTextNode('保存'));core.setLanguage('en');assert.equal(label.textContent,'保存');
  const separate=core.uiText(new Element(),'标签 {name}',{name:'保存'});core.uiAttr(separate,'title','标签 {name}',{name:'关闭'});
  assert.equal(separate.textContent,'Label 保存');assert.equal(separate.getAttribute('title'),'Label 关闭');
  core.setLanguage('zh');assert.equal(separate.textContent,'标签 保存');assert.equal(separate.getAttribute('title'),'标签 关闭');
 });
});
