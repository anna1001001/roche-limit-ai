import test from 'node:test';
import assert from 'node:assert/strict';
import {setLanguage,t} from '../public/i18n.js';
import {callTitle,callDayLabel} from '../public/call-history.js';
import {replyControl} from '../public/look-call.js';
import {createReplyPlayer} from '../public/phone.js';
import {prepareImage} from '../public/images.js';
import {initSpeech,openSpeech,openPhonograph} from '../public/speech.js';
import {frameDecodeError} from '../public/i18n-media.js';

function speechDom(){
 const nodes=new Map(),all=[];
 const doc={documentElement:{lang:''},querySelector:s=>nodes.get(s),querySelectorAll:()=>[],dispatchEvent(){},addEventListener(){},createTextNode:data=>({nodeType:3,data:String(data),parentNode:null}),createElement:tag=>new Element(tag)};
 class Element{
  constructor(tag){this.tagName=tag;this.children=[];this.attrs=new Map();this.ownerDocument=doc;this.isConnected=true;this.value='';this.dataset={};this.style={};this.hidden=false;this.pauses=0;this.plays=0;all.push(this);}
  get options(){return this.children.filter(n=>n.tagName==='option');}
  get firstChild(){return this.children[0]||null;}
  get textContent(){return this.children.map(n=>n.nodeType===3?n.data:n.textContent).join('');}
  set textContent(s){this.replaceChildren();if(String(s)!=='')this.append(doc.createTextNode(s));}
  replaceChildren(...children){for(const c of this.children)c.parentNode=null;this.children=[];this.append(...children);}
  append(...children){for(const c of children){c.parentNode=this;this.children.push(c);}}
  prepend(...children){for(const c of children)c.parentNode=this;this.children.unshift(...children);}
  insertBefore(child,before){child.parentNode=this;this.children.splice(this.children.indexOf(before),0,child);}
  after(){}
  setAttribute(k,v){this.attrs.set(k,String(v));}
  getAttribute(k){return this.attrs.get(k)??null;}
  hasAttribute(k){return this.attrs.has(k);}
  removeAttribute(k){this.attrs.delete(k);}
  querySelectorAll(){return [];}
  addEventListener(){}
  showModal(){this.open=true;}
  pause(){this.pauses++;}
  play(){this.plays++;return Promise.resolve();}
 }
 doc.body=new Element('body');
 for(const selector of ['.settings-tabs','#model-panel','#speech-settings-form','#speech-dialog .dialog-heading','#speech-player','#speech-balance-refresh','#speech-close','#speech-count','#speech-text','#speech-generate','#speech-result','#speech-cost','#speech-balance','#speech-balance-note','#speech-editor','#speech-selection-preview','#speech-title','#speech-recordings'])nodes.set(selector,new Element(selector));
 const originalCreate=doc.createElement;
 doc.createElement=tag=>{const node=originalCreate(tag);Object.defineProperty(node,'id',{set(id){nodes.set('#'+id,node);},get(){return [...nodes.entries()].find(([,n])=>n===node)?.[0]?.slice(1);}});return node;};
 return {doc,nodes,all};
}

test('call time labels and reply controls follow the UI language',()=>{
 setLanguage('en');
 assert.equal(callTitle(new Date(2026,11,3,6)),'Early-morning call');
 assert.equal(callDayLabel(new Date(2026,11,3),new Date(2026,11,3)),'Today');
 assert.equal(replyControl('playing').label,'Speaking');
 setLanguage('zh');
 assert.equal(callTitle(new Date(2026,11,3,6)),'清晨的电话');
 assert.equal(replyControl('playing').label,'正在说话');
});

test('switching language never restarts, pauses or seeks active reply audio',async()=>{
 let starts=0,pauses=0;const reports=[];
 const audio={dataset:{},src:'',currentTime:0,paused:false,play(){starts++;return Promise.resolve();},pause(){pauses++;this.paused=true;}};
 const player=createReplyPlayer(audio,{report:(...args)=>reports.push(args)});
 await player.play('line','/api/phone/audio/line');audio.currentTime=17;
 const before={src:audio.src,time:audio.currentTime,state:audio.dataset.state,reports:JSON.stringify(reports)};
 setLanguage('en');setLanguage('zh');
 assert.deepEqual({src:audio.src,time:audio.currentTime,state:audio.dataset.state,reports:JSON.stringify(reports)},before);
 assert.equal(starts,1);assert.equal(pauses,0);
});

test('media validation keeps canonical errors while the UI displays English',async()=>{
 setLanguage('en');let error;try{await prepareImage({type:'image/gif',size:1});}catch(e){error=e;}
 assert.equal(error.message,'请选择 80 MB 内的 JPG、PNG 或 WebP 图片。');
 assert.equal(t(error.message),'Choose a JPG, PNG or WebP image up to 80 MB.');setLanguage('zh');
 const frameError=frameDecodeError(1.25);assert.equal(frameError.message,'视频 1.25 秒画面解码超时，请转成 H.264 MP4 后重试。');
 setLanguage('en');assert.equal(t(frameError.message),'Decoding the video frame at 1.25 seconds timed out. Convert it to an H.264 MP4 and try again.');setLanguage('zh');assert.equal(t(frameError.message),frameError.message);
});

test('changing language during speech generation preserves the script and resolves pending usage by state',async()=>{
 const originalDocument=globalThis.document,originalFetch=globalThis.fetch,{doc,nodes,all}=speechDom();let rejectGeneration,sent,generating;
 const done=()=>new Promise(r=>setImmediate(r));
 globalThis.document=doc;globalThis.fetch=async(path,options)=>{
  if(path==='/api/speech'){sent=JSON.parse(options.body);return new Promise((resolve,reject)=>{rejectGeneration=reject;});}
  return {ok:true,json:async()=>path.includes('/account')?{available:true,remaining:42}:{clips:[]}};
 };
 try{
  setLanguage('zh');initSpeech(()=> 'fixture');assert.equal(openSpeech({id:'turn',revision:7},'保存\n设置\n关闭','assistant',{selection:true}),true);await done();
  generating=nodes.get('#speech-generate').onclick();assert.ok(rejectGeneration);setLanguage('en');
  assert.equal(nodes.get('#speech-text').value,'保存\n设置\n关闭');assert.equal(nodes.get('#speech-selection-preview').textContent,'保存\n设置\n关闭');
  assert.equal(nodes.get('#speech-cost').textContent,'Waiting for provider usage');
  assert.deepEqual(sent,{turnId:'turn',revision:7,role:'assistant',text:'保存\n设置\n关闭'});
  rejectGeneration(new Error('语音操作失败'));await generating;await done();
  assert.equal(nodes.get('#speech-cost').textContent,'Usage unconfirmed');assert.equal(nodes.get('#speech-result').textContent,'Speech operation failed');
  assert.equal(nodes.get('#speech-player').plays,0);assert.equal(nodes.get('#speech-text').value,'保存\n设置\n关闭');
 }finally{rejectGeneration?.(new Error('fixture cleanup'));if(generating)await generating;for(const n of all)n.isConnected=false;globalThis.document=originalDocument;globalThis.fetch=originalFetch;setLanguage('zh');}
});

test('phonograph titles and transcript text remain literal when they equal interface labels',async()=>{
 const originalDocument=globalThis.document,originalFetch=globalThis.fetch,{doc,all}=speechDom();
 globalThis.document=doc;globalThis.fetch=async path=>({ok:true,json:async()=>path==='/api/conversations'?{conversations:[]}:{clips:[{id:'recording',text:'保存',conversationTitle:'设置',model:'phone',role:'user',createdAt:'2026-12-03T03:00:00Z'}],nextOffset:null}});
 try{
  setLanguage('zh');const root=doc.createElement('div'),toolbar=doc.createElement('div');await openPhonograph({root,toolbar,isActive:()=>true});
  const title=all.find(n=>n.tagName==='h2'),transcript=all.find(n=>n.className==='preserve'),audio=all.find(n=>n.tagName==='audio');
  assert.equal(title.textContent,'保存');assert.equal(transcript.textContent,'保存');setLanguage('en');
  assert.equal(title.textContent,'保存');assert.equal(transcript.textContent,'保存');assert.ok(root.textContent.includes('设置'));assert.equal(audio.plays,0);assert.equal(audio.pauses,0);
 }finally{for(const n of all)n.isConnected=false;globalThis.document=originalDocument;globalThis.fetch=originalFetch;setLanguage('zh');}
});
