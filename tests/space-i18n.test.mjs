import test from 'node:test';
import assert from 'node:assert/strict';
import {setLanguage,t,uiText,localize} from '../public/i18n.js';
import {spaceText,spaceAttr,spaceContent,refreshSpaceLabels,sys,spaceCatalog} from '../public/i18n-space.js';
import {anniversaryLabel,dateRange} from '../public/date-utils.js';
import {weatherWord} from '../public/home.js';
import {CLAWD_SCENES} from '../public/clawd-scenes.js?v=look-3';
import {journalMarkdown} from '../public/journal.js';

class Text {
  constructor(value){this.nodeType=3;this.data=String(value);this.parentNode=null;}
  get textContent(){return this.data;}
}
class Element {
  constructor(tag='div'){this.tagName=tag.toUpperCase();this.nodeType=1;this.attrs={};this.dataset={};this.childNodes=[];this.value='';}
  get ownerDocument(){return globalThis.document;}
  get children(){return this.childNodes.filter(n=>n.nodeType===1);}
  set textContent(value){for(const child of this.childNodes)child.parentNode=null;this.childNodes=[];if(value!=='')this.append(new Text(value));}
  get textContent(){return this.childNodes.map(n=>n.textContent).join('');}
  append(...nodes){for(const node of nodes){node.parentNode=this;this.childNodes.push(node);}}
  setAttribute(name,value){this.attrs[name]=String(value);}
  getAttribute(name){return this.attrs[name]??null;}
  hasAttribute(name){return Object.hasOwn(this.attrs,name);}
  removeAttribute(name){delete this.attrs[name];}
  matches(selector){return selector.split(',').some(part=>this.hasAttribute(part.trim().slice(1,-1)));}
  querySelectorAll(selector){return this.children.flatMap(n=>[...(n.matches(selector)?[n]:[]),...n.querySelectorAll(selector)]);}
}
function withDocument(run){
  const previous=globalThis.document,root=new Element();
  globalThis.document={documentElement:root,createElement:tag=>new Element(tag),createTextNode:value=>new Text(value),querySelectorAll:selector=>root.querySelectorAll(selector),dispatchEvent(){}};
  try{return run(root);}finally{globalThis.document=previous;setLanguage('zh');}
}

test('date and weather system labels follow the language while source dates stay unchanged',()=>{
  const entry={date:'2026-12-05',annual:false},before=JSON.stringify(entry);
  setLanguage('en');
  assert.equal(anniversaryLabel(entry,'2026-12-03'),'2 days to go');
  assert.equal(anniversaryLabel({date:'2026-12-03',annual:true},'2026-12-03'),'Today is the anniversary 💗');
  assert.throws(()=>dateRange('invalid','2026-12-03'),/Choose valid start and end dates/);
  assert.equal(t(weatherWord(0)),'Clear');assert.equal(t(weatherWord(95)),'Thunderstorms');
  for(const scene of CLAWD_SCENES)assert.notEqual(t(scene.label),scene.label);
  setLanguage('zh');assert.equal(anniversaryLabel(entry,'2026-12-03'),'还有 2 天');
  assert.equal(JSON.stringify(entry),before);
});

test('existing labels switch without changing draft values, selections or original text',()=>withDocument(root=>{
  const label=sys('label','','对话名称'),input=new Element('input'),original=new Element('p'),title=new Element('h2'),quote=new Element('blockquote'),status=new Element('small');
  input.value='保存\n设置\n关闭';input.selectionStart=2;input.selectionEnd=5;
  original.textContent='保存';title.textContent='设置';quote.textContent='关闭';label.append(input);
  spaceAttr(input,'placeholder',()=>t('找一句话…'));
  spaceText(status,()=>t('来源：{source}',{source:'保存'}));
  root.append(label,original,title,quote,status);
  const children=[...label.children];setLanguage('en');
  assert.equal(label.children[0].textContent,'Chat name');assert.equal(status.textContent,'Source: 保存');
  assert.equal(input.getAttribute('placeholder'),'Find a phrase…');assert.deepEqual(label.children,children);
  assert.deepEqual([original.textContent,title.textContent,quote.textContent,input.value,input.selectionStart,input.selectionEnd],['保存','设置','关闭','保存\n设置\n关闭',2,5]);
  setLanguage('zh');assert.equal(label.children[0].textContent,'对话名称');assert.equal(status.textContent,'来源：保存');
}));

test('a system node reused for raw content or a different status drops its old dynamic binding',()=>withDocument(root=>{
  const node=new Element(),attr=new Element('button');root.append(node,attr);
  spaceText(node,()=>t('正在读取…'));spaceAttr(attr,'title',()=>t('保存'));
  node.textContent='用户原文：保存';attr.setAttribute('title','原始标题：设置');
  setLanguage('en');refreshSpaceLabels(root);
  assert.equal(node.textContent,'用户原文：保存');assert.equal(attr.getAttribute('title'),'原始标题：设置');
  spaceText(node,()=>t('正在读取…'));uiText(node,'读取失败');
  setLanguage('zh');localize(root);refreshSpaceLabels(root);assert.equal(node.textContent,'读取失败');
}));

test('translated options keep enum values and catalog placeholders preserve all parameters',()=>withDocument(root=>{
  const option=sys('option','','每年纪念');option.value='true';root.append(option);
  setLanguage('en');assert.equal(option.textContent,'Every year');assert.equal(option.value,'true');
  const params=value=>[...new Set(value.match(/\{\w+\}/g)||[])].sort();
  for(const [source,translated]of Object.entries(spaceCatalog))assert.deepEqual(params(translated),params(source),source);
}));

test('a content title identical to its former system label remains literal',()=>withDocument(root=>{
  const title=new Element();root.append(title);uiText(title,'保存');
  spaceContent(title,'保存');setLanguage('en');assert.equal(title.textContent,'保存');
}));

test('journal export keeps historical titles, prose and evidence literal in English mode',()=>{
  setLanguage('en');
  const data={exportedAt:'2026-12-03T00:00:00Z',revisions:[],entries:[{id:'fixture',date:null,title:'保存',kind:'fix',status:'implemented',area:'设置',version:'test',revision:1,summary:'关闭',why:'原文保存',changes:['用户原文'],validation:'历史验证原文',evidence:['历史依据原文'],recordedAt:'2026-12-03T00:00:00Z'}]};
  const before=JSON.stringify(data),output=journalMarkdown(data);
  for(const content of ['保存','设置','关闭','原文保存','用户原文','历史验证原文','历史依据原文'])assert.ok(output.includes(content));
  assert.equal(JSON.stringify(data),before);setLanguage('zh');
});
