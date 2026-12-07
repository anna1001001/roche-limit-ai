import {t,uiText,uiAttr,uiLocale} from './i18n.js';
import {sys,liveNode,spaceText,spaceAttr} from './i18n-space.js';
import {lineIcon} from './look.js?v=look-1';
const labels={kiss:'接吻',hug:'拥抱',argument:'争吵',breakup:'分手',reconcile:'和好',cry:'哭泣',promise:'承诺',apology:'道歉'};
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
export async function openStatistics({root,toolbar,api,isActive,initialConversation}){
 const style='/statistics.css';if(!document.querySelector('link[href="'+style+'"]')){const link=el('link');link.rel='stylesheet';link.href=style;document.head.append(link);}
 root.className='story-statistics';root.replaceChildren();toolbar.replaceChildren();toolbar.className='';
 const conversations=(await api('/api/conversations')).conversations;if(!isActive())return;
 let conversation=conversations.some(c=>c.id===initialConversation)?initialConversation:conversations[0]?.id,snapshot,generation=0,detailGeneration=0,category=null,pendingFirst=false;
 if(!conversation){root.append(sys('p','empty-copy','开始一段故事后，这里会留下属于它的次数。'));return;}
 const controls=el('div','statistics-controls'),picker=el('select'),notice=el('p','statistics-notice'),grid=el('div','statistics-grid'),details=el('section','statistics-detail'),error=el('p','statistics-error');error.setAttribute('role','status');notice.setAttribute('role','status');
 uiAttr(picker,'aria-label','选择统计的故事');for(const c of conversations){const o=el('option','',c.title);o.value=c.id;picker.append(o);}picker.value=conversation;
 function button(label,fn,parent){const b=sys('button','text-button',label);b.type='button';b.onclick=async()=>{b.disabled=true;error.textContent='';try{await fn();}catch(e){uiText(error,e.message);}finally{b.disabled=false;}};if(parent)parent.append(b);return b;}
 controls.append(picker);button('刷新',()=>load(),controls);
 const options=el('details','statistics-options'),optionControls=el('div','statistics-controls');options.append(sys('summary','','整理与计数规则'),sys('p','','仅统计当前故事里两人的实际经历。连续场景计一次；计划、回忆重述、否定不计。模糊含义待确认，不假定做饭就是道歉、红眼眶就是哭泣。统计由模型整理，可以核对和修正。'),optionControls);
 const toggle=el('input');toggle.type='checkbox';const toggleLabel=el('label');toggleLabel.append(toggle,sys('span','',' 自动整理'));optionControls.append(toggleLabel);
 const post=data=>api('/api/story-statistics',{conversation,...data});
 toggle.onchange=async()=>{try{await post({action:'enable',enabled:toggle.checked});await load();}catch(e){uiText(error,e.message);toggle.checked=!toggle.checked;}};
 const pendingButton=button('未处理',async()=>{pendingFirst=!pendingFirst;paint();await showCategory(category||'all');details.scrollIntoView({block:'start',behavior:'smooth'});},optionControls);pendingButton.setAttribute('aria-pressed','false');
 button('继续扫描 / 重试',async()=>{await post({action:'run'});uiText(error,'已请求继续扫描；会使用当前记忆整理连接的额度，页面将自动更新。');},optionControls);
 root.append(controls,notice,grid,error,details,options);
 picker.onchange=()=>{conversation=picker.value;category=null;detailGeneration++;details.replaceChildren();load();};
 async function load(){const token=++generation,c=conversation;try{const data=await api('/api/story-statistics?conversation='+encodeURIComponent(c));if(!isActive()||token!==generation)return;snapshot=data;toggle.checked=data.enabled;paint();if(category)await showCategory(category);}catch(e){if(isActive()&&token===generation)uiText(error,e.message);}}
 function paint(){
  const pending=Object.values(snapshot.counts).reduce((n,v)=>n+v.pending,0);if(!pending)pendingFirst=false;pendingButton.setAttribute('aria-pressed',String(pendingFirst));uiText(pendingButton,'未处理 · {count}',{count:pending});
  const c=snapshot.coverage;
  spaceText(notice,()=>{
   let text=c.total?t('已扫描 {processed} / {total} 段有效原文',{processed:c.processed.toLocaleString(uiLocale()),total:c.total.toLocaleString(uiLocale())})+' · '+t(c.pending?'以下为已扫描范围的次数':'已覆盖当前有效历史')+(!snapshot.enabled?' · '+t('自动整理已暂停'):'')+(snapshot.updatedAt?' · '+t('更新于 {date}',{date:new Date(snapshot.updatedAt).toLocaleString(uiLocale())}):''):t('尚无可统计的有效对话。');
   if(snapshot.error)text+=' · '+t(snapshot.failures>=3?'统计已暂停重试：{error}':'统计待重试：{error}',{error:snapshot.error});return text;
  });
  grid.replaceChildren();for(const [key,label] of Object.entries(labels)){const value=snapshot.counts[key],tile=el('button','statistics-tile');tile.type='button';spaceAttr(tile,'aria-label',()=>t('{label} {count} 次',{label:t(label),count:value.count})+(value.pending?' · '+t('{count} 项待确认',{count:value.pending}):''));const icon=el('span','statistics-icon');icon.innerHTML=lineIcon(key);tile.append(icon,sys('span','statistics-label',label),liveNode('strong','statistics-number',()=>value.count.toLocaleString(uiLocale())),sys('small','',value.pending?'{count} 项待确认':'次',{count:value.pending}));tile.onclick=()=>showCategory(key).catch(e=>uiText(error,e.message));grid.append(tile);}

 }
 async function showCategory(kind,before){
  category=kind;const detailToken=++detailGeneration,c=conversation,data=await api('/api/story-statistics?'+new URLSearchParams({conversation:c,kind,order:pendingFirst?'pending':'time',...(before?{before}: {})}));if(!isActive()||c!==conversation||category!==kind||detailToken!==detailGeneration)return;
  if(!before){details.replaceChildren();const header=el('div','statistics-controls');header.append(liveNode('h2','',()=>t('{label} · 核对与修正',{label:t(kind==='all'?'全部行为':labels[kind])})));button('收起',()=>{category=null;detailGeneration++;details.replaceChildren();},header);details.append(header,sys('p','','已忽略的记录保留核对痕迹，不计入次数或待确认。未处理优先时，待确认排在最前；其余按原文时间排序。'));
   if(kind!=='all'){const form=el('form','statistics-controls'),label=sys('label','','修正总次数 '),input=el('input');input.type='number';input.min=0;input.max=1000000;input.step=1;input.required=true;input.value=snapshot.counts[kind].count;label.append(input);const save=sys('button','text-button','保存修正');save.type='submit';form.append(label,save);form.onsubmit=async e=>{e.preventDefault();save.disabled=true;try{await post({action:'correct',kind,total:Number(input.value),revision:snapshot.revision});await load();}catch(e){uiText(error,e.message);}finally{save.disabled=false;}};details.append(form);}
  }
  details.querySelector('.statistics-more')?.remove();if(!data.entries.length&&!before)details.append(sys('p','empty-copy','这个分类还没有识别记录。'));
  for(const entry of data.entries){const row=el('article','statistics-evidence'),state={pending:'待确认',accepted:'已计入',ignored:'已忽略'}[entry.status];row.append(liveNode('span','statistics-state',()=>(kind==='all'?t(labels[entry.kind])+' · ':'')+t(state)),entry.reason?el('p','',entry.reason):sys('p','','依据原文识别的连续事件'));const actions=el('div','statistics-controls');button('看原文',async()=>{const source=await api('/api/story-statistics?'+new URLSearchParams({conversation:c,source:entry.id}));if(!isActive()||category!==kind||conversation!==c)return;row.querySelector('blockquote')?.remove();row.append(el('blockquote','',source.text));},actions);
   if(entry.status!=='accepted')button('计入',async()=>{await post({action:'decide',id:entry.id,status:'accepted',revision:snapshot.revision});await load();},actions);
   if(entry.status!=='ignored')button('忽略',async()=>{await post({action:'decide',id:entry.id,status:'ignored',revision:snapshot.revision});await load();uiText(error,'已忽略，不再计入次数或待确认。');},actions);
   row.append(actions);details.append(row);
  }
  if(data.hasMore){const more=button('更早记录',()=>showCategory(kind,data.entries.at(-1).seq),details);more.classList.add('statistics-more');}
 }
 await load();const timer=setInterval(()=>{if(!isActive()){clearInterval(timer);return;}if(!category)load();},15000);
}
