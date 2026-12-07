import {t as mt,uiLocale} from './i18n.js';
import {memoryText,memoryAppend,memoryAttr,memorySpan} from './i18n-memory.js';
import {renderMarkdown} from './markdown.js';

const make=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined){if(typeof text==='function')memoryText(node,text);else node.textContent=text;}return node;};
const categories={plan:'安排',promise:'约定',agreement:'约定',relationship:'关系',programme:'计划',other:'后续',detail:'细节',mystery:'悬念',event:'后续'};
let viewer;
document.addEventListener('visibilitychange',()=>{if(!document.hidden)viewer?.refresh();});
window.addEventListener('focus',()=>viewer?.refresh());
export function closePlotThreads(){viewer?.close();viewer=null;}

export async function openPlotThreads({root,toolbar,initialConversation,getToken,isActive}){
 closePlotThreads();
 const generation=Symbol('plot-threads');root.plotThreadsGeneration=generation;
 const active=()=>isActive()&&root.plotThreadsGeneration===generation;
 root.className='plot-reader';toolbar.className='plot-toolbar';root.replaceChildren();toolbar.replaceChildren();
 let conversation='',items=[],tab='pending',query='',visibleCount=20,version=null,loadSerial=0,loading=false,closed=false;
 let controller,timer;const saving=new Set();
 const controls=make('div','plot-controls'),storyField=make('label','plot-story-field'),picker=make('select','plot-story-picker');
 memoryAttr(picker,'aria-label',()=>mt("选择待填坑所属故事"));storyField.append(make('span','',()=>mt("这段故事")),picker);
 const refresh=make('button','plot-refresh',()=>mt("刷新清单"));refresh.type='button';
 controls.append(storyField,refresh);
 const tools=make('div','plot-tools'),tabs=make('div','plot-tabs'),searchLabel=make('label','plot-search');
 tabs.setAttribute('role','tablist');memoryAttr(tabs,'aria-label',()=>mt("清单状态"));
 const tabButtons=new Map();
 for(const [value,title] of [['pending','待回收'],['checked','已勾选']]){
  const button=make('button','plot-tab');button.type='button';button.id='plot-tab-'+value;button.setAttribute('role','tab');button.setAttribute('aria-controls','plot-list');button.append(make('span','',()=>mt(title)),make('span','plot-count','0'));tabs.append(button);tabButtons.set(value,button);
  button.onclick=()=>chooseTab(value);
  button.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?'pending':event.key==='End'?'checked':value==='pending'?'checked':'pending';chooseTab(next);tabButtons.get(next).focus();};
 }
 const search=make('input');search.type='search';memoryAttr(search,'placeholder',()=>mt("找一个人、一件事…"));memoryAttr(search,'aria-label',()=>mt("搜索待填坑"));
 searchLabel.append(make('span','sr-only',()=>mt("搜索待填坑")),search);tools.append(tabs,searchLabel);
 const note=make('p','plot-note',''),order=make('div','plot-order'),orderLabel=make('span','',()=>mt("从早到近，按剧情顺序")),latest=make('button','plot-jump',()=>mt("到最近 ↓"));latest.type='button';order.append(orderLabel,latest);
 note.setAttribute('role','status');note.setAttribute('aria-live','polite');
 toolbar.append(controls,tools,note,order);
 const list=make('div','plot-list'),footer=make('div','plot-footer');list.id='plot-list';list.setAttribute('role','tabpanel');list.setAttribute('aria-labelledby','plot-tab-pending');root.append(list,footer);

 async function api(url,options={}){
  let response;
  try{response=await fetch(url,options);}catch(error){if(error.name==='AbortError')throw error;throw Error('暂时连不上电脑，请稍后再试。');}
  let data;try{data=await response.json();}catch{throw Error('清单暂时没有响应，请稍后再试。');}
  if(!response.ok){const error=Error(data.error||(response.status===401?'请重新登录后再打开清单。':'暂时无法保存，请重试。'));error.status=response.status;throw error;}
  return data;
 }
 const address=()=>'/api/plot-threads?conversation='+encodeURIComponent(conversation);
 const sorted=rows=>[...rows].sort((a,b)=>{
  const position=item=>(item.sort_position??item.source_position)==null?Number.POSITIVE_INFINITY:Number(item.sort_position??item.source_position);
  return position(a)-position(b)||String(a.created_at||'').localeCompare(String(b.created_at||''))||String(a.id).localeCompare(String(b.id));
 });
 const filtered=()=>items.filter(item=>(tab==='checked')===Boolean(item.checked)&&(!query||[item.title,item.body,item.category].join('\n').normalize('NFKC').toLocaleLowerCase().includes(query)));
 function chooseTab(value){tab=value;visibleCount=20;paint();}
 function counts(){for(const [value,button] of tabButtons){const selected=tab===value;button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;memoryText(button.querySelector('.plot-count'),()=>items.filter(item=>(value==='checked')===Boolean(item.checked)).length);}list.setAttribute('aria-labelledby','plot-tab-'+tab);}
 function empty(title,body,retry=false){const box=make('section','plot-empty');box.append(make('span','plot-empty-mark',tab==='checked'?'✓':'○'),make('h2','',()=>mt(title)),make('p','',()=>mt(body)));if(retry){const b=make('button','plot-retry',()=>mt("重新打开"));b.type='button';b.onclick=typeof retry==='function'?retry:()=>load(true);box.append(b);}list.replaceChildren(box);footer.replaceChildren();latest.hidden=true;}
 function paint({focusId}={}){
  if(!active())return;
  counts();list.replaceChildren();footer.replaceChildren();
  const rows=filtered();latest.hidden=rows.length<2;memoryText(orderLabel,()=>mt("{p0}从早到近，按剧情顺序",{p0:query?mt("找到 {p0} 条 · ",{p0:rows.length}):''}));
  if(!rows.length){empty(query?'没有找到这条线索':tab==='checked'?'还没有勾选过的条目':'这一段，暂时没有待填的坑',query?'换一个关键词，或清空搜索再看看。':tab==='checked'?'你勾选的线索会留在这里，可以随时取消。':'后续整理故事时，新发现的线索会收在这里。');return;}
  for(const item of rows.slice(0,visibleCount)){
   const index=items.findIndex(value=>value.id===item.id)+1,card=make('article','plot-card'),heading=make('div','plot-card-heading'),label=make('label','plot-check'),check=make('input');
   card.dataset.id=item.id;card.classList.toggle('is-checked',Boolean(item.checked));check.type='checkbox';check.checked=Boolean(item.checked);check.disabled=saving.has(item.id);memoryAttr(check,'aria-label',()=>(item.checked?mt("取消勾选："):mt("勾选完成："))+item.title);label.append(check);
   const titleWrap=make('div','plot-title-wrap'),meta=make('p','plot-meta'),category=categories[item.category]||(/[\u3400-\u9fff]/u.test(item.category||'')?item.category:'');
   meta.append(make('span','plot-number',String(index).padStart(2,'0')));if(category)meta.append(make('span','',categories[item.category]?()=>mt(category):category));if(item.placement==='mention')meta.append(make('span','plot-mention-label',()=>mt("回忆补述 · 发生位置未确认")));if(item.checked)meta.append(make('span','plot-checked-label',()=>mt("已勾选")));
   const title=item.title?make('h2','',item.title):make('h2','',()=>mt("未命名线索"));titleWrap.append(meta,title);heading.append(label,titleWrap);card.append(heading);
   const body=make('div','plot-body');
   const bodyText=(item.body||'').replace(/(^|\n)(已铺陈|仍未了结|可回收方向|写作边界)\n/gu,'$1**$2**\n\n');
   renderMarkdown(body,bodyText);card.append(body);
   const evidence=Array.isArray(item.evidence)?item.evidence:[];
   if(evidence.length){
    const details=make('details','plot-evidence'),summary=make('summary','',()=>mt("原文线索 · {p0}",{p0:evidence.length}));details.append(summary);
    for(const source of evidence){
     const row=make('div','plot-source');if(source.quote)row.append(make('blockquote','',source.quote));
     if(source.turn_id&&source.valid!==false){const link=make('button','plot-source-link',()=>mt("查看原文上下文 ↗"));link.type='button';link.onclick=()=>document.dispatchEvent(new CustomEvent('roche-plot-source',{detail:{conversation,turnId:source.turn_id,role:source.role==='user'?'user':'assistant'}}));row.append(link);}
     else row.append(make('small','',()=>source.valid===false?mt("原文已删除或失效，保留当时摘录。"):mt("这条线索没有可定位的对话原文。")));
     details.append(row);
    }
    card.append(details);
   }
   check.onchange=()=>setChecked(item,check.checked,check,card);
   list.append(card);
  }
  if(rows.length>visibleCount){const more=make('button','plot-more',()=>mt("再展开 {p0} 条",{p0:Math.min(20,rows.length-visibleCount)}));more.type='button';more.onclick=()=>{const index=visibleCount;visibleCount+=20;paint();const card=list.children[index];card?.querySelector('input')?.focus({preventScroll:true});card?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});};footer.append(more);}
  footer.append(make('span','plot-progress',()=>mt("{p0} / {p1} 条",{p0:Math.min(visibleCount,rows.length),p1:rows.length})));
  if(focusId){const card=[...list.children].find(value=>value.dataset.id===focusId);card?.querySelector('input')?.focus({preventScroll:true});}
 }
 async function setChecked(item,checked,check,card){
  const targetConversation=conversation,serial=loadSerial,old=Boolean(item.checked);if(saving.has(item.id))return;
  saving.add(item.id);picker.disabled=true;refresh.disabled=true;check.disabled=true;card.setAttribute('aria-busy','true');memoryText(note,()=>mt("正在保存…"));note.classList.remove('has-error');
  try{
   const result=await api('/api/plot-threads/'+encodeURIComponent(item.id)+'?conversation='+encodeURIComponent(targetConversation),{method:'PATCH',headers:{'content-type':'application/json','x-csrf-token':getToken()},body:JSON.stringify({checked,revision:item.revision})});
   if(!active()||targetConversation!==conversation||serial!==loadSerial)return;
   const rows=filtered(),index=rows.findIndex(value=>value.id===item.id),next=rows[index+1]||rows[index-1];
   items=sorted(items.map(value=>value.id===item.id?result.item:value));version=result.version??null;
   memoryText(note,()=>checked?mt("已勾选，收在“已勾选”里。"):mt("已放回“待回收”。"));paint({focusId:next?.id});
  }catch(error){
   if(!active()||targetConversation!==conversation)return;check.checked=old;memoryText(note,()=>mt(error.message));note.classList.add('has-error');if(error.status===409){saving.delete(item.id);await load(false,{preserveNote:true});}
  }finally{
   saving.delete(item.id);if(active()){picker.disabled=Boolean(saving.size);refresh.disabled=Boolean(saving.size)||loading;const current=[...list.children].find(value=>value.dataset.id===item.id);const currentCheck=current?.querySelector('input');if(currentCheck)currentCheck.disabled=false;current?.removeAttribute('aria-busy');}if(check.isConnected){check.disabled=false;card.removeAttribute('aria-busy');}
  }
 }
 async function load(showLoading=false,{preserveNote=false}={}){
  if(!conversation||!active()||closed||loading||saving.size)return;
  loading=true;const serial=++loadSerial,targetConversation=conversation;controller?.abort();controller=new AbortController();refresh.disabled=true;
  if(showLoading){list.setAttribute('aria-busy','true');if(!items.length)empty('正在翻开这段故事…','从最早的线索开始。');}
  if(!preserveNote){memoryText(note,()=>'');note.classList.remove('has-error');}
  try{
   const data=await api(address(),{signal:controller.signal});if(!active()||serial!==loadSerial||targetConversation!==conversation)return;
   if(data.version==null||data.version!==version||showLoading){items=sorted(data.items||[]);version=data.version??null;paint();}
  }catch(error){if(error.name==='AbortError'||!active()||serial!==loadSerial)return;memoryText(note,()=>mt(error.message));note.classList.add('has-error');if(!items.length)empty('这段清单暂时没打开','你的勾选记录仍在，连上电脑后再试一次。',true);}
  finally{if(serial===loadSerial){loading=false;refresh.disabled=false;list.removeAttribute('aria-busy');}}
 }
 picker.onchange=()=>{loadSerial++;controller?.abort();loading=false;conversation=picker.value;items=[];version=null;query='';search.value='';tab='pending';visibleCount=20;counts();load(true);};
 refresh.onclick=()=>load(true);search.oninput=()=>{query=search.value.trim().normalize('NFKC').toLocaleLowerCase();visibleCount=20;paint();};
 latest.onclick=()=>{visibleCount=filtered().length;paint();list.lastElementChild?.scrollIntoView({block:'end',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});};
 viewer={refresh:()=>{if(active()&&!document.hidden)load();},close:()=>{closed=true;loadSerial++;controller?.abort();clearInterval(timer);}};
 empty('正在翻开这段故事…','从最早的线索开始。');
 try{
  const {conversations=[]}=await api('/api/conversations');if(!active())return;
  if(!conversations.length){empty('先开始一段故事','开始聊天后，这段故事的线索会收在这里。');picker.disabled=true;refresh.disabled=true;return;}
  for(const story of conversations){const option=make('option','',story.title);option.value=story.id;picker.append(option);}
  conversation=conversations.some(story=>story.id===initialConversation)?initialConversation:conversations[0].id;picker.value=conversation;await load(true);
  timer=setInterval(()=>{if(!active()){clearInterval(timer);return;}if(!document.hidden)load();},60000);
 }catch(error){if(!active())return;memoryText(note,()=>mt(error.message));note.classList.add('has-error');empty('这段清单暂时没打开','连上电脑后再打开。',()=>openPlotThreads({root,toolbar,initialConversation,getToken,isActive}));}
}
