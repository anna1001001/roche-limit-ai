import test from 'node:test';
import assert from 'node:assert/strict';
import {setLanguage} from '../public/i18n.js';
import {claimSummary,learnedSummary} from '../public/memory-knowledge.js';
import {paintKnowledge} from '../public/memory-knowledge.js';
import {memoryText,memoryAttr,refreshMemoryLabels,memoryAnchorLabel,memoryPlanLabel} from '../public/i18n-memory.js';
import {t} from '../public/i18n.js';

class Node{
 constructor(tag,cls,text){this.tag=tag;this.className=cls||'';this.children=[];this.dataset={};this.textContent=text??'';this.value='';this.disabled=false;this.attrs={};}
 append(...nodes){this.children.push(...nodes);if(this.tag==='select'&&this.value==='')this.value=nodes.find(n=>n.tag==='option')?.value??'';}
 replaceChildren(...nodes){this.children=nodes;}
 setAttribute(k,v){this.attrs[k]=String(v);}
 getAttribute(k){return this.attrs[k]??null;}
 hasAttribute(k){return Object.hasOwn(this.attrs,k);}
 querySelectorAll(selector){return this.children.flatMap(n=>[...(selector==='[data-memory-i18n]'&&n.hasAttribute('data-memory-i18n')?[n]:[]),...n.querySelectorAll(selector)]);}
}
const el=(tag,cls,text)=>new Node(tag,cls,text);
const flat=n=>[n,...n.children.flatMap(flat)];
const find=(n,label)=>flat(n).find(x=>x.tag==='button'&&x.textContent===label);

test('English knowledge labels preserve literal Chinese names and content',()=>{
  setLanguage('en');
  assert.equal(claimSummary(null),'Not recorded');
  const text=claimSummary({type:'knowledge',value:'misbelieves',detail:'保存',via:'heard',counterpartName:'设置'});
  assert.match(text,/Misbelieves/);
  assert.match(text,/保存/);
  assert.match(text,/设置/);
  assert.ok(!text.includes('Settings'));
  assert.match(learnedSummary({type:'knowledge',learned:{mode:'before'},learnedScene:'关闭'}),/关闭/);
  setLanguage('zh');
  assert.equal(claimSummary(null),'未记录');
});

test('switching existing system bindings leaves identical creative text and input values untouched',()=>{
 const root=el('div'),system=el('button'),body=el('p','','保存'),title=el('h3','','设置'),quote=el('blockquote','','关闭'),input=el('input');input.value='保存\n设置\n关闭';
 root.append(system,body,title,quote,input);memoryText(system,()=>t('保存'));memoryAttr(input,'placeholder',()=>t('找一段记忆…'));
 assert.equal(system.textContent,'保存');setLanguage('en');refreshMemoryLabels(root);
 assert.equal(system.textContent,'Save');assert.equal(input.getAttribute('placeholder'),'Find a memory…');
 assert.deepEqual([body.textContent,title.textContent,quote.textContent,input.value],['保存','设置','关闭','保存\n设置\n关闭']);
 setLanguage('zh');refreshMemoryLabels(root);assert.equal(system.textContent,'保存');assert.equal(input.value,'保存\n设置\n关闭');
 // Reusing a former system node for content cancels its old binding.
 system.textContent='用户写的保存';setLanguage('en');refreshMemoryLabels(root);assert.equal(system.textContent,'用户写的保存');setLanguage('zh');
});

test('English knowledge actions preserve names, raw options, evidence and submitted enum values',async()=>{
 setLanguage('zh');const root=el('div'),dialogs=[],sent=[];
 const snapshot={cards:[{id:'card',status:'active',fact_key:'fact',title:'设置',body:'保存'}],timeline:{groups:[{anchor_source:'source',title:'关闭'}]},knowledge:{people:[{id:'person',name:'保存'}],queue:[],participants:[],secrets:[{id:'secret',cardId:'card',cardTitle:'设置',state:'confirmed',effective:true,people:[]}]}};
 const original=JSON.stringify(snapshot);
 paintKnowledge({root,snapshot,post:async data=>{sent.push(data);return {result:{id:'proposal',revision:1,state:'candidate'}};},reload:async()=>{},
 button:(label,fn,parent)=>{const b=el('button','',label);b.onclick=fn;parent.append(b);return b;},
 dialog:label=>{const d={close(){}},content=el('div'),actions=el('div');dialogs.push({d,content,actions});return {d,content,actions};},
 field:(parent,label,value)=>{const n=el('input');n.value=value||'';parent.append(n);return n;},el,focusCard:()=>{}});
 setLanguage('en');refreshMemoryLabels(root);
 assert.ok(find(root,'Record for a character'));assert.ok(flat(root).some(n=>n.tag==='h3'&&n.textContent==='设置'));
 await find(root,'Record for a character').onclick();const {content,actions}=dialogs.at(-1),selects=flat(content).filter(n=>n.tag==='select');
 const [kind,who,value,via,other,mode,scene,change]=selects;
 assert.equal(kind.value,'knowledge');assert.equal(who.value,'person');assert.equal(flat(who).find(n=>n.tag==='option').textContent,'保存');
 assert.equal(flat(scene).find(n=>n.value==='source').textContent,'1 · 关闭');
 value.value='suspects';via.value='inferred';mode.value='unknown';
 const detail=flat(content).find(n=>n.tag==='input');detail.value='保存';
 await find(actions,'Save and confirm').onclick();
 assert.deepEqual(sent[0],{action:'knowledge-claim-propose',secretId:'secret',type:'knowledge',entityId:'person',value:'suspects',detail:'保存',via:'inferred',counterpart:undefined,confidence:'author',change:'story',base:null,learned:{mode:'unknown'}});
 assert.equal(sent[1].decision,'confirm');assert.equal(JSON.stringify(snapshot),original);setLanguage('zh');
});

test('system metadata is translated without treating arbitrary content as a metadata pattern',()=>{
 setLanguage('en');assert.equal(memoryAnchorLabel({anchor_label:'原文第 17 轮回复'}),'Original turn 17 · Reply');
 assert.equal(memoryPlanLabel({plan_status:'pending'}),'Pending');
 assert.equal(memoryAnchorLabel({anchor_label:'保存是人物写下的内容'}),'保存是人物写下的内容');setLanguage('zh');
});

test('memory labels preserve appended controls and abandon replaced text nodes even with identical content',()=>{
 const children=[],attrs=new Map(),node={ownerDocument:{createTextNode:data=>({nodeType:3,data,parentNode:null})},setAttribute:(k,v)=>attrs.set(k,v),hasAttribute:k=>attrs.has(k),querySelectorAll:()=>[],get firstChild(){return children[0]||null;},get textContent(){return children.map(c=>c.nodeType===3?c.data:'').join('');},set textContent(value){for(const c of children)c.parentNode=null;children.length=0;if(value)this.append(this.ownerDocument.createTextNode(value));},append(child){child.parentNode=this;children.push(child);}};
 setLanguage('zh');memoryText(node,()=>t('保存'));const input={value:'保存',nodeType:1};node.append(input);setLanguage('en');refreshMemoryLabels(node);
 assert.equal(node.textContent,'Save');assert.equal(children.at(-1),input);assert.equal(input.value,'保存');
 setLanguage('zh');refreshMemoryLabels(node);node.textContent='保存';setLanguage('en');refreshMemoryLabels(node);assert.equal(node.textContent,'保存');
 // Empty initial system text must also use a dedicated Text node.
 memoryText(node,()=>t(''));node.append(input);setLanguage('zh');refreshMemoryLabels(node);assert.equal(children.at(-1),input);
});

