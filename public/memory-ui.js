import {t as mt,uiLocale} from './i18n.js';
import {memoryText,memoryAppend,memoryAttr,memorySpan,memoryAnchorLabel,memoryPlanLabel} from './i18n-memory.js';
import {uploadLimits} from './upload-limits.js';
import {markFeatureSeen} from './updates.js';
import {paintKnowledge} from './memory-knowledge.js';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined){if(typeof text==='function')memoryText(n,text);else n.textContent=text;}return n;};
const labels={canon:'固定设定',event:'共同经历',state:'当前状态',detail:'细节',plan:'计划',agreement:'约定',feeling:'感受'};
const states={active:'已生效',review:'待确认',archived:'已撤销',invalid:'来源失效',superseded:'已替换',trashed:'回收站'};
const identityPrefix='character.identity.';
import {isIdentityCard as isIdentity,isTaggedIdentity,memorySearchText} from './memory-identity.js';
// A mutation must get a fresh read even if an earlier snapshot is still loading.
// All callers await the same drain, including the trailing refresh they request.
export function memoryReloadQueue(read){
 let task=null,requested=false;
 return function reload(){requested=true;if(!task)task=Promise.resolve().then(async()=>{do{requested=false;await read();}while(requested);}).finally(()=>{task=null;});return task;};
}
export async function openMemory({root,toolbar,api,isActive,initialConversation,initialTab}){
 const generation=Symbol('memory-view'),active=isActive;root.memoryGeneration=generation;isActive=()=>active()&&root.memoryGeneration===generation;
 const memoryStyle='/memory.css?v=calibration-4';
 if(!document.querySelector(`link[href="${memoryStyle}"]`)){const l=el('link');l.rel='stylesheet';l.href=memoryStyle;document.head.append(l);}
 root.className='story-memory';toolbar.className='memory-tabs';toolbar.replaceChildren();root.replaceChildren();
 const conversations=(await api('/api/conversations')).conversations;if(!isActive())return;
 let conversation=conversations.some(c=>c.id===initialConversation)?initialConversation:conversations[0]?.id,tab=initialTab||'active',query='',searchEverywhere=false,visibleCount=60,snapshot,sceneFilter=null,timelineCount=35,pollTimer;
 const load=memoryReloadQueue(readMemory);
 if(!conversation){memoryText(root,()=>mt("先开始一段对话，再为它留下记忆。"));return;}
 const picker=el('select','name-field');memoryAttr(picker,'aria-label',()=>mt("选择故事对话"));for(const c of conversations){const option=el('option','',c.title);option.value=c.id;picker.append(option);}picker.value=conversation;
 const heading=el('div','memory-heading'),controls=el('div','memory-controls'),tabs=el('div','memory-tabs'),notice=el('p','settings-help'),stateBox=el('section','memory-current'),identityIntro=el('section','memory-identity-intro'),cards=el('div','memory-cards'),alert=el('p','memory-alert');alert.setAttribute('role','status');heading.append(picker);root.append(heading,notice,stateBox,controls,tabs,identityIntro,alert,cards);
 const search=el('input','memory-search');search.type='search';memoryAttr(search,'placeholder',()=>mt("找一段记忆…"));memoryAttr(search,'aria-label',()=>mt("查找记忆"));root.insertBefore(search,cards);search.oninput=()=>{query=memorySearchText(search.value);sceneFilter=null;visibleCount=60;paint();};
 const layout=el('div','memory-layout'),main=el('div','memory-main'),rail=el('aside','memory-timeline'),planBox=el('section','memory-plans');memoryAttr(rail,'aria-label',()=>mt("剧情时间线"));root.append(layout);main.append(search,cards);layout.append(main,rail);stateBox.after(planBox);
 function button(label,fn,parent=controls){const b=el('button','text-button',label);b.type='button';b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){memoryText(alert,()=>mt(e.message));}finally{b.disabled=false;}};parent.append(b);return b;}
 const post=data=>api('/api/story-memory',{conversation,...data});
 // Time on the 待处理 views (weekly burden): counted only while this page is visible and
 // User has touched it within the last minute, and sent in pieces of at most two minutes.
 const waitingViews=['review','forgot','duplicates','conflicts','groupSuggestions'];let timedView=null,timedFor=null,timed=0,lastTouch=Date.now();
 for(const type of ['pointerdown','keydown','wheel','touchstart','scroll'])root.addEventListener(type,()=>{lastTouch=Date.now();},{passive:true,capture:true});
 const sendTime=()=>{if(timedView&&timed>=1)api('/api/story-memory',{conversation:timedFor,action:'burden-time',kind:timedView,seconds:Math.min(120,timed)}).catch(()=>{});timed=0;};
 const timeTimer=setInterval(()=>{
  if(!isActive()){sendTime();clearInterval(timeTimer);return;}
  const on=document.visibilityState==='visible'&&waitingViews.includes(tab)&&Date.now()-lastTouch<60000;
  if(on&&(timedView!==tab||timedFor!==conversation)){sendTime();timedView=tab;timedFor=conversation;}
  if(on)timed+=5;if(timed>=30||(!on&&timed))sendTime();
 },5000);
 async function mutate(data){
  const c=conversation,view=tab,reviewing=waitingViews.includes(view),items=[...cards.querySelectorAll(':scope > article')],current=document.activeElement?.closest('.memory-card'),index=items.indexOf(current);
  await post(data);
  if(c!==conversation||!isActive())return;
  // focusCard can enter review with a one-card filter. Once handled, continue
  // through the remaining queue instead of leaving an empty filtered view.
  if(view==='review'&&tab===view&&['approve','archive','delete'].includes(data.action)&&sceneFilter?.has(data.id))sceneFilter=null;
  await load();
  if(reviewing&&tab===view&&c===conversation&&isActive()&&index>=0){const remaining=cards.querySelectorAll(':scope > article');remaining[Math.min(index,remaining.length-1)]?.scrollIntoView({block:'nearest'});}
 }
 function dialog(title){const d=el('dialog','memory-dialog'),h=el('h2','',title),content=el('div','memory-dialog-body'),actions=el('div','memory-controls');d.append(h,content,actions);button(()=>mt("关闭"),()=>d.close(),actions);d.addEventListener('close',()=>d.remove(),{once:true});document.body.append(d);d.showModal();return {d,content,actions};}
 function field(parent,label,value,multi=false){const wrap=el('label','memory-field',label),n=el(multi?'textarea':'input','name-field');n.value=value||'';if(multi)n.rows=8;wrap.append(n);parent.append(wrap);return n;}
 async function editor(card){const {d,content,actions}=dialog(()=>card?mt("编辑记忆"):mt("留下记忆"));const type=el('select','name-field');for(const [k,v] of Object.entries(labels)){const o=el('option','',()=>mt(v));o.value=k;type.append(o);}type.value=card?.kind||'canon';type.disabled=!!card;memoryAttr(type,'aria-label',()=>mt("记忆类型"));content.append(type);const title=field(content,()=>mt("标题"),card?.title),body=field(content,()=>mt("内容"),card?.body,true);title.maxLength=100;body.maxLength=1800;
 button(()=>mt("保存"),async()=>{try{await mutate(card?{action:'edit',id:card.id,revision:card.revision,title:title.value,body:body.value}:{action:'create',kind:type.value,title:title.value,body:body.value});d.close();}catch(e){memoryText(error,()=>mt(e.message));}},actions);const error=el('p','memory-alert');content.append(error);}
 async function identityEditor(card){const {d,content,actions}=dialog(()=>card?mt("编辑人物身份卡"):mt("新建人物身份卡"));content.append(el('p','settings-help',()=>mt("身份卡仍属于当前对话的总 Memory。这里保存的修改会直接成为模型按需检索的人物资料。")));const name=field(content,()=>mt("人物姓名"),card?.title),body=field(content,()=>mt("身份与关系"),card?.body,true);name.maxLength=100;body.maxLength=1800;const error=el('p','memory-alert');content.append(error);
 button(()=>mt("保存"),async()=>{try{await mutate(card?{action:'edit',id:card.id,revision:card.revision,title:name.value,body:body.value}:{action:'create',kind:'detail',key:identityPrefix+crypto.randomUUID(),title:name.value,body:body.value});d.close();}catch(e){memoryText(error,()=>mt(e.message));}},actions);}
 async function stateEditor(){const state=snapshot.currentState;if(!state)return;const {d,content,actions}=dialog(()=>mt("编辑当前剧情"));content.append(el('p','settings-help',()=>mt("这是本故事唯一的当前位置书签。保存后会覆盖当前版本，旧版本仍可恢复。")));const title=field(content,()=>mt("标题"),state.title),body=field(content,()=>mt("内容"),state.body,true),error=el('p','memory-alert');content.append(error);button(()=>mt("保存"),async()=>{try{await mutate({action:'state-edit',revision:state.revision,title:title.value,body:body.value});d.close();}catch(e){memoryText(error,()=>mt(e.message));}},actions);}
 async function stateHistory(){const {d,content}=dialog(()=>mt("当前剧情版本"));if(!snapshot.stateVersions.length)content.append(el('p','settings-help',()=>mt("还没有旧版本。")));for(const v of snapshot.stateVersions){const old=v.snapshot,box=el('article','memory-card');box.append(el('p','settings-help',()=>mt("版本 {p0} · {p1}",{p0:v.revision,p1:new Date(v.saved_at).toLocaleString(uiLocale())})),el('h3','',old.title),el('p','memory-text',old.body));button(()=>mt("恢复这一版"),async()=>{await mutate({action:'state-restore',revision:snapshot.currentState.revision,version:v.revision});d.close();},box);content.append(box);}}
 const lifecyclePost=(card,data)=>mutate({id:card.id,lifecycleRevision:card.lifecycle.revision,...data});
 function calibrationButton(card,parent){if(card?.lifecycle&&['active','review'].includes(card.status))button(()=>mt("校准位置"),()=>timeEditor(card),parent);}
 async function timeEditor(card,visited=new Set()){
  visited.add(card.id);
  const {d,content,actions}=dialog(()=>mt("校准剧情位置"));d.classList.add('memory-time-dialog');
  if(card.lifecycle.placement==='timeless')content.append(el('p','settings-help',()=>mt("这张卡默认另列；选定场景并保存后，会按你指定的剧情位置排列，内容和类型保持不变。")));
  const preview=el('details','memory-calibration-preview');preview.append(el('summary','',card.title),el('p','memory-text',card.body));content.append(preview,el('p','settings-help',()=>mt("选择事件发生附近的场景。编号按剧情先后排列，不是日期；搜索覆盖全部场景。")));
  const mode=el('select','name-field');memoryAttr(mode,'aria-label',()=>mt("剧情定位方式"));for(const [value,label] of [['source_order','事件发生在所选片段附近'],['retrospective','这是对往事的回忆'],['unknown','实际发生位置尚不确定']]){const o=el('option','',()=>mt(label));o.value=value;mode.append(o);}mode.value=card.lifecycle.time.mode;content.append(mode);
  let anchor=card.lifecycle.anchor_source||'',page=0;const size=50,groups=(snapshot.timeline?.groups||[]).map((g,i)=>({...g,sequence:i+1})).filter(g=>g.anchor_source);
  const current=el('p','memory-anchor-selected',()=>mt("现有参照：{p0}",{p0:memoryAnchorLabel(card.lifecycle)})),find=el('input','memory-search'),nav=el('div','memory-anchor-nav'),choices=el('div','memory-anchor-choices'),pager=el('div','memory-anchor-nav'),error=el('p','memory-alert');error.setAttribute('role','status');current.setAttribute('aria-live','polite');find.type='search';memoryAttr(find,'placeholder',()=>mt("搜索全部场景，或输入编号"));memoryAttr(find,'aria-label',()=>mt("搜索剧情片段"));
  content.append(current,find,nav,choices,pager);
  const matches=()=>{const q=find.value.trim().normalize('NFKC').toLowerCase();return groups.filter(g=>!q||String(g.sequence)===q||g.title.normalize('NFKC').toLowerCase().includes(q));};
  function paintChoices(){const rows=matches(),pages=Math.max(1,Math.ceil(rows.length/size));page=Math.min(Math.max(0,page),pages-1);choices.replaceChildren();pager.replaceChildren();
   for(const g of rows.slice(page*size,(page+1)*size)){const b=button(g.sequence+' · '+g.title,()=>{anchor=g.anchor_source;if(mode.value==='unknown')mode.value='source_order';memoryText(current,()=>mt("已选择：{p0} · {p1}",{p0:g.sequence,p1:g.title}));choices.querySelectorAll('button').forEach(n=>{const selected=n===b;n.classList.toggle('selected',selected);n.setAttribute('aria-pressed',String(selected));});},choices);b.classList.add('memory-anchor-choice');b.dataset.source=g.anchor_source;b.classList.toggle('selected',anchor===g.anchor_source);b.setAttribute('aria-pressed',String(anchor===g.anchor_source));}
   if(!rows.length)choices.append(el('p','settings-help',()=>mt("没有匹配片段，试试人物、地点或场景编号。")));
   const prev=button(()=>mt("上一页"),()=>{page--;paintChoices();choices.scrollTop=0;},pager);prev.disabled=page===0;const pagesSelect=el('select','');memoryAttr(pagesSelect,'aria-label',()=>mt("场景页码"));for(let i=0;i<pages;i++){const o=el('option','',(i*size+1)+'–'+Math.min((i+1)*size,rows.length)+' / '+rows.length);o.value=i;pagesSelect.append(o);}pagesSelect.value=page;pagesSelect.onchange=()=>{page=Number(pagesSelect.value);paintChoices();choices.scrollTop=0;};pager.append(pagesSelect);const next=button(()=>mt("下一页"),()=>{page++;paintChoices();choices.scrollTop=0;},pager);next.disabled=page===pages-1;
  }
  function jump(where){find.value='';page=where==='last'?Math.floor(Math.max(0,groups.length-1)/size):where==='selected'?Math.floor(Math.max(0,groups.findIndex(g=>g.anchor_source===anchor))/size):0;paintChoices();choices.scrollTop=where==='last'?choices.scrollHeight:0;if(where==='selected')choices.querySelector('.selected')?.scrollIntoView({block:'nearest'});}
  button(()=>mt("最早"),()=>jump('first'),nav);button(()=>mt("最近"),()=>jump('last'),nav);button(()=>mt("已选位置"),()=>jump('selected'),nav);const original=button(()=>mt("按自身原文定位"),()=>{anchor=card.lifecycle.source_id;mode.value='source_order';memoryText(current,()=>mt("已选择：这张记忆自身的有效原文"));jump('selected');},nav);original.disabled=!card.lifecycle.source_id;
  find.oninput=()=>{page=0;paintChoices();choices.scrollTop=0;};jump(anchor?'selected':'last');
  content.append(error);
  const pending=()=>snapshot.cards.filter(c=>!visited.has(c.id)&&c.status==='active'&&['manual','selection'].includes(c.lifecycle?.origin)&&['unplaced','mention','timeless'].includes(c.lifecycle.placement));
  async function save(next){const buttons=[...actions.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);try{if(mode.value==='source_order'&&!anchor&&card.lifecycle.anchor_position==null)throw Error('请先选择一个剧情片段。');await lifecyclePost(card,{action:'lifecycle-time',mode:mode.value,anchor_source:anchor});const following=next?pending()[0]:null;d.close();if(following)await timeEditor(following,visited);}catch(e){memoryText(error,()=>mt(e.message));}finally{buttons.forEach(b=>b.disabled=false);}}
  button(()=>mt("保存位置"),()=>save(false),actions);if(pending().length)button(()=>mt("保存并校准下一条（{p0}）",{p0:pending().length}),()=>save(true),actions);
 }
 async function planEditor(card){const {d,content,actions}=dialog(()=>mt("更新计划"));const status=el('select','name-field');for(const [value,label] of [['pending','待进行／已改期'],['in_progress','进行中'],['completed','已完成'],['cancelled','已取消'],['needs_review','状态待核实']]){const o=el('option','',()=>mt(label));o.value=value;status.append(o);}status.value=card.lifecycle.plan_status;content.append(status);const summary=field(content,()=>mt("现行安排或状态依据（改期时请保留仍有效的细节）"),card.lifecycle.effective_text||card.body,true);summary.maxLength=1800;const error=el('p','memory-alert');content.append(error);button(()=>mt("保存状态"),async()=>{try{await lifecyclePost(card,{action:'lifecycle-plan',status:status.value,summary:summary.value});d.close();}catch(e){memoryText(error,()=>mt(e.message));}},actions);}
 function focusCard(id){searchEverywhere=false;tab='active';sceneFilter=new Set([id]);query='';search.value='';const card=snapshot.cards.find(c=>c.id===id);if(card?.status==='review')tab='review';else if(card?.status!=='active')tab='history';const index=snapshot.cards.filter(c=>c.status===card?.status).findIndex(c=>c.id===id);visibleCount=Math.max(60,index+1);paint();requestAnimationFrame(()=>{const target=[...cards.children].find(n=>n.dataset.id===id);target?.scrollIntoView({block:'center',behavior:'smooth'});target?.classList.add('memory-focus');});}
 function paintTimeline(){rail.replaceChildren();rail.append(el('h3','',()=>mt("剧情时间线")),el('p','settings-help',()=>mt("按原文与已确认的位置从早到晚排列。往事会标明讲述位置，固定设定另列。")));button(()=>mt("全部记忆"),()=>{sceneFilter=null;paint();},rail);const data=snapshot.timeline||{},groups=data.groups||[];for(const [i,g] of groups.slice(0,timelineCount).entries()){const b=button(g.title,()=>{sceneFilter=new Set(g.card_ids);tab='active';visibleCount=60;paint();},rail);b.className='memory-timeline-node';b.classList.toggle('selected',Boolean(sceneFilter?.has(g.card_ids[0])));b.prepend(el('small','',()=>mt("{p0} · {p1} 张",{p0:String(i+1).padStart(2,'0'),p1:g.card_ids.length})));if(g.mention_ids?.length)b.append(el('small','memory-mention-label',()=>mt("含在此讲述的往事")));}if(groups.length>timelineCount)button(()=>mt("展开更多片段"),()=>{timelineCount+=35;paintTimeline();},rail);const filter=(label,ids)=>{if(ids?.length)button(()=>mt(label)+' · '+ids.length,()=>{sceneFilter=new Set(ids);tab='active';visibleCount=60;paint();},rail);};filter('尚未关联原文',data.unplaced_ids);filter('固定设定与身份',data.timeless_ids);filter('往事 · 已定位讲述位置',data.mentioned_ids);rail.append(el('p','memory-timeline-current',()=>mt("● 当前剧情")));}
 // Aliases User stated in chat (recorded by Claude, effective at once).
 function paintAliases(){cards.append(el('p','settings-help',()=>mt("你在聊天里说过“这个就是那个”时，Claude 会记下这组说法；之后你只说其中一个，也能想起和另一个有关的记忆。撤销后立即停用；记下时引用的那条消息被修改或删除，也会自动停用。")));
  const list=snapshot.aliases||[],tiers={explicit:'明确',strong:'描述',weak:'泛称，不会单独触发'};if(!list.length){cards.append(el('p','memory-empty',()=>mt("还没有别名。")));return;}
  for(const a of list){const box=el('article','memory-card');
   box.append(el('p','memory-tag',()=>a.state==='revoked'?mt("已撤销"):a.effective?mt("生效中"):mt("来源消息已变化，暂停使用")),el('h3','',a.terms.filter(t=>t.tier!=='weak').map(t=>t.term).join(' ＝ ')),
    el('p','settings-help',()=>a.terms.map(t=>t.term+'（'+mt(tiers[t.tier])+(t.supported===false?mt("，来源已变化"):'')+'）').join('、')),el('p','memory-text',()=>mt("来自你说的：{p0}",{p0:a.quotes.map(q=>'“'+q+'”').join(' ')})));
   button(()=>a.state==='revoked'?mt("恢复"):mt("撤销"),()=>mutate({action:a.state==='revoked'?'alias-restore':'alias-revoke',id:a.id,revision:a.revision}),box);cards.append(box);}}
 // "他忘了" cases: to verify by hand; never change memory or evaluation by themselves.
 // Stage three, round three: event groups (User confirms suggestions; she can make her own).
 let groupsCheckedAt=0;
 const memberLine=m=>(m.turn==null?mt('位置不明'):mt('第 {p0} 轮',{p0:m.turn}))+' · '+m.title+(m.status!=='active'?mt('（已不在有效记忆里）'):!m.counts?mt('（不计入）'):'');
 // A small card search for adding a card to a group: active event-like cards by title.
 function cardPicker(onPick,exclude=new Set()){
  const box=el('div','memory-group-picker'),input=el('input','memory-duplicate-title'),results=el('div','memory-dossier-list');memoryAttr(input,'placeholder',()=>mt("搜索记忆卡标题"));memoryAttr(input,'aria-label',()=>mt("搜索要加入的记忆卡"));
  input.oninput=()=>{results.replaceChildren();const q=input.value.trim().toLowerCase();if(q.length<1)return;
   for(const k of snapshot.cards.filter(x=>x.status==='active'&&['event','detail','feeling','state'].includes(x.kind)&&!String(x.fact_key).startsWith('character.identity.')&&!exclude.has(x.id)&&(x.title+' '+x.body).toLowerCase().includes(q)).slice(0,8)){
    const b=button(k.title,()=>onPick(k.id),results);b.classList.add('memory-dossier-row');}};
  box.append(input,results);return box;
 }
 function paintGroups(){
  const data=snapshot.groups||{groups:[]};
  cards.append(el('p','settings-help',()=>mt("事件组把相关记录串在一起，每张卡的内容都不变。确认成组且至少有两张有效卡后，聊天想起其中一张时可以继续查阅同组记录。“移出”只解除分组，不删除记忆卡。")));
  const make=el('article','memory-card'),title=el('input','memory-duplicate-title');memoryAttr(title,'placeholder',()=>mt("新事件组的名字"));title.maxLength=40;memoryAttr(title,'aria-label',()=>mt("新事件组的名字"));
  make.append(el('h3','',()=>mt("新建事件组")),title,el('p','settings-help',()=>mt("起好名字后，选第一张卡就建好了；之后在组里继续添加。")),cardPicker(async id=>{try{await post({action:'group-create',title:title.value,cardIds:[id]});await load();}catch(e){memoryText(alert,()=>mt(e.message));}}));
  cards.append(make);
  if(!data.groups.length)cards.append(el('p','memory-empty',()=>mt("还没有事件组。")));
  for(const g of data.groups){const box=el('article','memory-card'),head=el('div','memory-card-heading');
   head.append(el('span','memory-tag',()=>mt("事件组")),el('span','settings-help',()=>g.effective?mt("{p0} 张有效",{p0:g.members.filter(m=>m.counts).length}):mt("还差有效的卡，暂时不起作用")));
   box.append(head,el('h3','',g.title));
   const list=el('div','memory-dossier-list');
   for(const m of g.members){const row=el('div','memory-group-member');const open=button(()=>memberLine(m),()=>focusCard(m.id),row);open.classList.add('memory-dossier-row');
    button(()=>mt("移出"),()=>mutate({action:'group-update',id:g.id,revision:g.revision,op:'remove',cardId:m.id}),row);list.append(row);}
   box.append(list);
   const acts=el('div','memory-controls');
   button(()=>mt("改名"),async()=>{const answer=prompt(mt("事件组的新名字"),g.title);if(answer!==null)await mutate({action:'group-update',id:g.id,revision:g.revision,op:'rename',title:answer});},acts);
   button(()=>mt("解散"),async()=>{if(confirm(mt("解散这个事件组？卡片本身不受影响。")))await mutate({action:'group-update',id:g.id,revision:g.revision,op:'dissolve'});},acts);
   box.append(acts,el('p','memory-context-label',()=>mt("加入一张卡")),cardPicker(id=>mutate({action:'group-update',id:g.id,revision:g.revision,op:'add',cardId:id}),new Set(g.members.map(m=>m.id))));
   cards.append(box);}
 }
 function paintGroupSuggestions(){
  const data=snapshot.groups||{suggestions:[]};
  cards.append(el('p','settings-help',()=>mt("这些是系统建议的相关记录。可以先改名、移出不合适的条目，再确认成组。“移出”只从这个组里摘出去，记忆卡仍然保留。至少保留两张有效卡才能确认。")));
  const top=el('div','memory-controls');button(()=>mt("重新检查"),async()=>{await post({action:'group-suggest'});groupsCheckedAt=Date.now();await load();},top);cards.append(top);
  if(Date.now()-groupsCheckedAt>10*60000){groupsCheckedAt=Date.now();post({action:'group-suggest'}).then(load).catch(()=>{});}
  if(!data.suggestions.length){cards.append(el('p','memory-empty',()=>mt("现在没有事件组建议。")));return;}
  for(const g of data.suggestions){const box=el('article','memory-card'),title=el('input','memory-duplicate-title');title.value=g.title;title.maxLength=40;memoryAttr(title,'aria-label',()=>mt("事件组的名字"));
   box.append(el('p','memory-context-label',()=>mt("建议的事件组")),title);
   const list=el('div','memory-dossier-list');for(const m of g.members){const row=el('div','memory-group-member'),b=button(()=>memberLine(m),()=>focusCard(m.id),row);b.classList.add('memory-dossier-row');button(()=>mt("移出"),()=>mutate({action:'group-update',id:g.id,revision:g.revision,op:'remove',cardId:m.id,title:title.value}),row);list.append(row);}box.append(list);
   const acts=el('div','memory-controls');
   const confirmGroup=button(()=>mt("确认成组"),()=>mutate({action:'group-decide',id:g.id,revision:g.revision,decision:'confirm',title:title.value}),acts);confirmGroup.disabled=g.members.filter(m=>m.counts).length<2;
   if(confirmGroup.disabled)box.append(el('p','settings-help',()=>mt("有效卡不足两张，暂时不能成组；可以选择“不是一组”结束这条建议。")));
   button(()=>mt("不是一组"),()=>mutate({action:'group-decide',id:g.id,revision:g.revision,decision:'dismiss'}),acts);
   box.append(acts);cards.append(box);}
 }
 // Stage three, round two: a person's dossier (derived, read-only).
 let dossierFor=null,dossier=null;const dossierShown=new Map();
 function paintDossier(){
  const list=snapshot.persons||[];
  cards.append(el('p','settings-help',()=>mt("每个人物在这段故事里的现有记录，按剧情顺序排列。这是从记忆卡整理出来的视图，不能单独编辑；改卡片就会跟着变。名字出现在卡里只算“提到”，不等于在场；同一个名字可能指不止一个人时，单独列在“有歧义”里。")));
  if(!list.length){cards.append(el('p','memory-empty',()=>mt("还没有人物身份卡。")));return;}
  const chips=el('div','memory-subtabs memory-person-chips');
  for(const x of list){const b=button(x.name,async()=>{dossierFor=x.id;dossier=null;dossierShown.clear();paint();try{dossier=(await post({action:'person-dossier',entityId:x.id})).result;}catch(e){memoryText(alert,()=>mt(e.message));}paint();},chips);b.classList.toggle('selected',dossierFor===x.id);}
  cards.append(chips);
  if(!dossierFor){cards.append(el('p','memory-empty',()=>mt("选一个人物。")));return;}
  if(!dossier||dossier.person?.id!==dossierFor){cards.append(el('p','memory-empty',()=>mt("正在整理…")));return;}
  const d=dossier,box=el('article','memory-card memory-dossier');
  box.append(el('h3','',d.person.name),el('p','settings-help',()=>mt("名字：{p0}{p1}",{p0:d.person.names.join('、'),p1:d.person.ambiguousNames.length?mt(" · 有歧义：{p0}",{p0:d.person.ambiguousNames.join('、')}):''})));
  if(d.earliest)box.append(el('p','settings-help',()=>mt("现有记录里最早出现在第 {p0} 轮（不一定是剧情里的第一次）",{p0:d.earliest.turn})));
  const how=x=>x.via==='participant'?mt('参与（{role}）',{role:x.role}):mt(x.via==='quoted'?'引语中提到':x.via==='ambiguous'?'名字有歧义':'提到');
  const section=(title,rows,empty)=>{box.append(el('p','memory-context-label',()=>mt(title)+' · '+rows.length));if(!rows.length){box.append(el('p','memory-empty',()=>mt(empty)));return;}
   // Long timelines are shown 60 at a time.
   const limit=dossierShown.get(title)||60,ul=el('div','memory-dossier-list');for(const x of rows.slice(0,limit)){const b=button(()=>(x.turn==null?mt("位置不明"):mt("第 {p0} 轮",{p0:x.turn}))+' · '+x.title+' · '+how(x)+(x.secret?mt(" · 秘密"):''),()=>focusCard(x.id),ul);b.classList.add('memory-dossier-row');}box.append(ul);if(rows.length>limit)button(()=>mt("再显示 {p0} 条（共 {p1} 条）",{p0:Math.min(60,rows.length-limit),p1:rows.length}),()=>{dossierShown.set(title,limit+60);paint();},box);};
  section('经历',d.experiences,'还没有提到他的经历卡。');
  section('计划与约定',d.commitments,'没有提到他的计划或约定。');
  if(d.ambiguous.length)section('有歧义（可能是他，也可能是别人）',d.ambiguous,'');
  if(d.knowledge.length){box.append(el('p','memory-context-label',()=>mt("秘密与知情")));for(const k of d.knowledge)box.append(el('p','settings-help',()=>'「'+k.cardTitle+'」：'+(k.knowledge?k.knowledge.value+(k.knowledge.needsReview?mt("（待复核）"):''):mt("未记录"))+(k.promise?mt(" · 保密承诺：{p0}",{p0:k.promise.value}):'')));}
  if(d.identity.length){box.append(el('p','memory-context-label',()=>mt("身份卡")));for(const k of d.identity)box.append(el('p','memory-text',k.title+'：'+k.body));}
  cards.append(box);
 }
 // Stage three, round one: possible duplicates (User confirms every merge) and recent merges.
 let detectedAt=0;
 function paintDuplicates(){
  const data=snapshot.merges||{candidates:[],merges:[]};
  cards.append(el('p','settings-help',()=>mt("系统在本地比对后，觉得可能是同一件事的两张卡会出现在这里。合并前请看一眼：能并存的细节都写在一起；有冲突的地方请改好再合并。合并可以撤销；以后某段原文没了，只会带走它自己的那部分。")));
  const top=el('div','memory-controls');button(()=>mt("重新检查"),async()=>{await post({action:'merge-detect'});detectedAt=Date.now();await load();},top);cards.append(top);
  if(Date.now()-detectedAt>10*60000){detectedAt=Date.now();post({action:'merge-detect'}).then(load).catch(()=>{});}
  if(!data.candidates.length)cards.append(el('p','memory-empty',()=>mt("现在没有可能重复的卡。")));
  for(const c of data.candidates){
   const box=el('article','memory-card memory-duplicate'),head=el('div','memory-card-heading');
   head.append(el('span','memory-tag',()=>c.class==='contained'?mt("一张包含另一张"):mt("内容相近")),el('span','settings-help',()=>[c.signals.overlap?mt("引用了同一段原文"):'',c.signals.semantic!=null?mt("相似度 {p0}",{p0:c.signals.semantic}):'',c.state==='later'?mt("以后再说"):''].filter(Boolean).join(' · ')));
   if(c.autoEligible)head.append(el('span','memory-activity-badge',()=>mt("可自动合并（试运行，没有执行）")));
   box.append(head);
   const pair=el('div','memory-duplicate-pair');
   for(const x of c.cards.filter(Boolean)){const side=el('div','memory-duplicate-side');side.append(el('h3','',()=>x.title+(x.id===c.keepId?mt(" · 保留这张"):'')),el('p','memory-text',x.body),el('p','settings-help',()=>x.activity==='cold'?mt("冷存"):x.activity==='pinned'?mt("重点保留"):mt("日常")));pair.append(side);}
   box.append(pair);
   const title=el('input','memory-duplicate-title');title.value=c.draft.title;title.maxLength=100;memoryAttr(title,'aria-label',()=>mt("合并后的标题"));
   const body=el('textarea','memory-duplicate-body');body.value=c.draft.body;body.rows=Math.min(10,Math.max(3,Math.ceil(c.draft.body.length/40)));memoryAttr(body,'aria-label',()=>mt("合并后的文字"));
   const count=el('p','settings-help');const paintCount=()=>{memoryText(count,()=>mt("{p0} / 1800 字{p1}{p2}",{p0:body.value.length,p1:body.value.length>1800?mt("：太长了，不会截断，请改短或保留分卡"):'',p2:c.mixedCold?mt(" · 其中一张是冷存，合并后为日常"):''}));};body.oninput=paintCount;paintCount();
   box.append(el('p','memory-context-label',()=>mt("合并后")),title,body,count);
   const acts=el('div','memory-controls');
   button(()=>mt("合并"),()=>mutate({action:'merge-decide',id:c.id,revision:c.revision,decision:'merge',title:title.value,body:body.value}),acts);
   button(()=>mt("不是重复"),()=>mutate({action:'merge-decide',id:c.id,revision:c.revision,decision:'not_duplicate'}),acts);
   if(c.state!=='later')button(()=>mt("以后再说"),()=>mutate({action:'merge-decide',id:c.id,revision:c.revision,decision:'later'}),acts);
   box.append(acts);cards.append(box);
  }
  if(data.merges.length){cards.append(el('h3','memory-section-title',()=>mt("最近的合并")));
   const states={applied:'已合并',undone:'已撤销',split:'一段原文没了，已拆回'};
   for(const m of data.merges){const box=el('article','memory-card');box.append(el('h3','',m.keepTitle),el('p','settings-help',()=>mt("{p0} · 合并了：{p1} · {p2}",{p0:mt(states[m.state])||m.state,p1:m.members.map(x=>'「'+x.title+'」').join('、'),p2:new Date(m.createdAt).toLocaleString(uiLocale())})));
    const acts=el('div','memory-controls');if(m.undoable)button(()=>mt("撤销这次合并"),async()=>{if(confirm(mt("把这次合并拆回原来的两张卡？")))await mutate({action:'merge-undo',id:m.id,revision:m.revision});},acts);
    else if(m.state==='applied')acts.append(el('span','settings-help',()=>mt("需要手动处理：合并后的卡之后改过，或合并前的状态无法核对")));
    box.append(acts);cards.append(box);}
  }
 }
 // Same fact, different text (stage three, round four): User picks one, or both are right.
 function paintConflicts(){
  cards.append(el('p','settings-help',()=>mt("同一件事（或同一个人的身份卡）有两张以上说法不同的有效卡时，会出现在这里。选“以这张为准”，其他的标为“已替换”，不再提供给 Claude，以后可以在 更多 → 历史版本 里恢复；选“都对”，两张都留着，这组不再提醒（目前只是不再提醒，不会自动整理成前后两个阶段）。卡片之后再改动，会重新问你。")));
  const list=snapshot.conflicts||[];if(!list.length){cards.append(el('p','memory-empty',()=>mt("现在没有冲突。")));return;}
  for(const g of list){
   const box=el('article','memory-card memory-duplicate'),head=el('div','memory-card-heading');
   head.append(el('span','memory-tag',()=>g.identity?mt("同一个人的身份卡"):mt("同一件事，说法不同")),el('span','settings-help',()=>[mt("{p0} 张",{p0:g.cards.length}),g.later?mt("以后再说"):''].filter(Boolean).join(' · ')));box.append(head);
   const seen=g.cards.map(x=>({id:x.id,revision:x.revision})),pair=el('div','memory-duplicate-pair');
   for(const x of g.cards){const side=el('div','memory-duplicate-side');
    side.append(el('h3','',x.title),el('p','memory-text',x.body),el('p','settings-help',()=>x.turn!=null?mt("来自第 {p0} 轮",{p0:x.turn}):mt("没有对话原文（手动保存或导入）")));
    const acts=el('div','memory-controls');button(()=>mt("以这张为准"),async()=>{if(confirm(mt("以「{p0}」为准？其他的会标为“已替换”，不再提供给 Claude。",{p0:x.title})))await mutate({action:'conflict-decide',key:g.key,decision:'keep',keepId:x.id,cards:seen});},acts);side.append(acts);pair.append(side);}
   box.append(pair);
   const acts=el('div','memory-controls');
   button(()=>mt("都对（前后变化）"),()=>mutate({action:'conflict-decide',key:g.key,decision:'both',cards:seen}),acts);
   if(!g.later)button(()=>mt("以后再说"),()=>mutate({action:'conflict-decide',key:g.key,decision:'later',cards:seen}),acts);
   box.append(acts);cards.append(box);
  }
 }
 function paintForgot(){cards.append(el('p','settings-help',()=>mt("在 Claude 的回复上点“他忘了”，这里会留下一条待核实的记录和当时的检索情况。你可以标出是哪一种情况，并补选他本该想起的记忆。这些记录不会自动改动记忆，也不会自动拿去评测。")));
  const list=snapshot.feedback||[];if(!list.length){cards.append(el('p','memory-empty',()=>mt("还没有反馈。")));return;}
  const categories={unclassified:'未分类',not_found:'没找到',found_but_wrong:'找到了但写错',not_mentioned:'只是没提起'};
  const stages={delivered_full:'当时整条送给了 Claude',delivered_line:'当时以承诺行送给了 Claude',delivered_pointer:'当时只给了一个回查提示',retrieved_not_delivered:'当时检索到了，但没放进上下文',not_retrieved:'当时没有检索到',unknown:'无法确定（检索记录对不上这一版回复）',no_trace:'没有当时的检索记录'};
  const replies={changed:'这条回复后来被重新生成或修改过，下面是当时的情况，仅作历史',deleted:'这条回复已被删除，仅作历史'};
  for(const f of list){const box=el('article','memory-card');
   box.append(el('p','memory-tag',()=>(f.state==='resolved'?mt("已处理 · "):'')+mt(categories[f.category])+' · '+new Date(f.createdAt).toLocaleString(uiLocale())));
   if(!f.current)box.append(el('p','memory-alert',()=>mt(replies[f.replyState])));
   box.append(el('p','memory-text',()=>mt("你说：{p0}",{p0:f.turn.saidChanged?mt("（问题已修改）"):f.turn.said})),el('p','memory-text',()=>mt("当时的回复：{p0}",{p0:f.turn.reply})));
   box.append(el('p','settings-help',()=>!f.hasTrace?mt("这条回复没有检索记录（较早的回复，或已超过保留期）。"):mt("当时检索到 {p0} 条，送给 Claude {p1} 条整卡{p2}。",{p0:f.retrieved,p1:f.delivered,p2:f.commitmentLines?mt("，另有 {p0} 条承诺行或回查提示",{p0:f.commitmentLines}):''})+(f.traceVerified?'':mt("这份检索记录无法确认对应这一版回复。"))));
   const row=el('div','memory-controls');box.append(row);
   for(const [k,v] of Object.entries(categories))if(k!=='unclassified'){const b=button(()=>mt(v),()=>mutate({action:'feedback-update',id:f.id,revision:f.revision,category:k}),row);b.classList.toggle('selected',f.category===k);b.setAttribute('aria-pressed',f.category===k);}
   for(const e of f.expected){const card=snapshot.cards.find(c=>c.id===e.id);box.append(el('p','settings-help',()=>mt("应该想起：{p0} — {p1}",{p0:card?.title||mt("（这条记忆已不存在）"),p1:mt(stages[e.stage])})));}
   const pick=el('input','memory-search'),results=el('div','memory-controls');pick.type='search';memoryAttr(pick,'placeholder',()=>mt("补选他本该想起的记忆…"));memoryAttr(pick,'aria-label',()=>mt("补选应该想起的记忆"));box.append(pick,results);
   pick.oninput=()=>{results.replaceChildren();const needle=pick.value.trim();if(!needle)return;
    for(const card of snapshot.cards.filter(c=>c.status==='active'&&!f.expected.some(e=>e.id===c.id)&&(c.title+c.body).includes(needle)).slice(0,6))button('＋ '+card.title,()=>mutate({action:'feedback-update',id:f.id,revision:f.revision,expected:[...f.expected.map(x=>x.id),card.id]}),results);};
   const note=el('textarea','name-field');note.rows=2;memoryAttr(note,'placeholder',()=>mt("补充说明（可选）"));note.value=f.note;box.append(note);
   const actions=el('div','memory-controls');box.append(actions);
   button(()=>mt("保存说明"),()=>mutate({action:'feedback-update',id:f.id,revision:f.revision,note:note.value}),actions);
   button(()=>f.state==='resolved'?mt("重新打开"):mt("标记已处理"),()=>mutate({action:'feedback-update',id:f.id,revision:f.revision,state:f.state==='resolved'?'open':'resolved'}),actions);
   cards.append(box);}}
 function paintRecent(){cards.append(el('p','settings-help',()=>mt("按提交时间排列。补存的往事会同时回到时间线中的原位置。")));const recent=snapshot.recent||{jobs:[],cards:[]},jobCards=new Set(recent.jobs.map(j=>j.card_id));for(const job of recent.jobs){const box=el('article','memory-card'),running=['queued','running'].includes(job.state),seconds=Math.max(0,Math.floor(((job.finished_at?Date.parse(job.finished_at):Date.now())-Date.parse(job.started_at||job.created_at))/1000));box.append(el('p','memory-tag',()=>({queued:mt("排队中"),running:mt("正在整理"),complete:mt("已保存"),failed:mt("保存失败"),interrupted:mt("已中断")})[job.state]+(job.state==='queued'?'':mt(" · {p0} {p1} 秒",{p0:running?mt("已用"):mt("用时"),p1:seconds}))),el('p','settings-help',()=>new Date(job.created_at).toLocaleString(uiLocale())),el('p','memory-text',job.preview));if(job.error)box.append(el('p','memory-alert',()=>mt(job.error)));if(job.card_id){const card=snapshot.cards.find(c=>c.id===job.card_id);box.dataset.id=job.card_id;button(()=>card?.status==='review'?mt("查看待确认记忆"):mt("查看记忆卡"),()=>focusCard(job.card_id),box);calibrationButton(card,box);}if(['failed','interrupted'].includes(job.state))button(()=>mt("重试"),()=>mutate({action:'retry-selection',id:job.id}),box);cards.append(box);}for(const card of recent.cards.filter(c=>!jobCards.has(c.id))){const box=el('article','memory-card');box.append(el('h3','',card.title),el('p','settings-help',()=>new Date(card.created_at).toLocaleString(uiLocale())+' · '+mt(states[card.status])));box.dataset.id=card.id;button(()=>mt("查看记忆卡"),()=>focusCard(card.id),box);calibrationButton(card,box);cards.append(box);}if(!cards.children.length)cards.append(el('p','settings-help',()=>mt("提交保存后，进度会出现在这里。")));}
 async function source(card){const result=await api('/api/story-memory?conversation='+encodeURIComponent(conversation)+'&source='+encodeURIComponent(card.id));const {content,actions,d}=dialog(()=>mt("记忆的来源"));for(const v of result.lifecycleVersions||[]){const h=el('details');h.append(el('summary','',()=>mt("状态修订 · {p0}",{p0:v.reason})),el('p','settings-help',()=>new Date(v.created_at).toLocaleString(uiLocale())));content.append(h);}for(const s of result.sources){content.append(el('p','memory-tag',()=>(s.role==='user'?mt("你的原话"):s.role==='assistant'?mt("模型回复"):mt("导入材料"))+(s.valid?'':mt(" · 来源已失效"))),el('blockquote','',s.quote));const details=el('details'),summary=el('summary','',()=>mt("展开原文"));details.append(summary,el('pre','',s.body));content.append(details);if(s.turn_id&&s.valid)button(()=>mt("定位到原始对话"),()=>{d.close();document.dispatchEvent(new CustomEvent('roche-memory-source',{detail:{conversation,turnId:s.turn_id,role:s.role}}));},content);}if(!result.sources.length)content.append(el('p','',()=>mt("这是你手动写入或归类的记忆。")));
 for(const v of result.versions){const old=JSON.parse(v.snapshot),details=el('details');details.append(el('summary','',()=>mt("版本 {p0} · {p1}",{p0:v.revision,p1:mt(states[old.status])})),el('pre','',old.body));button(()=>mt("使用这版文字"),async()=>{if(!confirm(mt("使用这版文字？当前状态不会改变，来源失效的记忆仍不会提供给模型。")))return;await mutate({action:'edit',id:card.id,revision:card.revision,title:old.title,body:old.body});d.close();},details);content.append(details);}}
 async function importer(){const {d,content,actions}=dialog(()=>mt("把材料放进这个故事"));content.append(el('p','settings-help',()=>mt("先预览，再开始整理。原文会保留，提炼出的内容先进入待确认；不会覆盖现有设定。支持 TXT、Markdown、JSON、DOCX、XLSX。")));
 const name=field(content,()=>mt("材料名称"),'新的材料'),text=field(content,()=>mt("粘贴文字"),'',true),file=el('input');file.type='file';file.accept='.txt,.md,.json,.docx,.xlsx';memoryAttr(file,'aria-label',()=>mt("选择记忆材料"));content.append(file);const resultBox=el('div'),err=el('p','memory-alert');content.append(err,resultBox);let selected=null;
 file.onchange=async()=>{selected=file.files[0];if(!selected)return;name.value=selected.name;if(!/\.(docx|xlsx)$/i.test(selected.name)){if(selected.size>uploadLimits.memoryTextFileBytes){memoryText(err,()=>mt("文字文件最多 16 MB。"));selected=null;return;}text.value=await selected.text();}};
 button(()=>mt("预览材料"),async()=>{try{memoryText(err,()=>mt("正在读取…"));let office;if(selected&&/\.(docx|xlsx)$/i.test(selected.name)){if(selected.size>uploadLimits.binaryFileBytes)throw new Error('Office 文件最多 40 MB。');const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(selected);});office={name:selected.name,data};}
 const preview=await post({action:'preview',name:name.value,text:text.value,office});resultBox.replaceChildren();memoryText(err,()=>'');if(preview.duplicate){resultBox.append(el('p','',()=>mt("这份材料已存在，无需重复上传。")));if(preview.status!=='preview')return;}
 else {resultBox.append(el('p','',()=>mt("{p0} 字 · 预计约 {p1} 批整理（实际用量取决于模型输出）",{p0:preview.characters.toLocaleString(),p1:preview.estimatedBatches})));for(const w of preview.warnings||[])resultBox.append(el('p','settings-help',()=>mt(w)));resultBox.append(el('pre','',preview.preview));}
 button(()=>mt("开始整理"),async()=>{await mutate({action:'commit',id:preview.id});d.close();},resultBox);
 }catch(e){memoryText(err,()=>mt(e.message));}},actions);}
 button(()=>mt("检索诊断"),async()=>{
 const data=await api('/api/memory-diagnostics?conversation='+encodeURIComponent(conversation));const {content,actions}=dialog(()=>mt("记忆为什么没被想起"));
 content.append(el('p','settings-help',()=>mt(data.note)),el('p','',()=>mt("近期窗口之外：{p0} 段待整理，{p1} 段已处理但没有生效证据卡（不代表全部遗漏）。",{p0:data.coverage.pending,p1:data.coverage.processedWithoutEvidence})));
 content.append(el('p','settings-help',()=>data.semantic?.enabled?mt("本地语义混合检索已启用：{p0}/{p1} 张有效卡已建立索引。{p2}",{p0:data.semantic.ready,p1:data.semantic.total,p2:data.semantic.last?.state==='fallback'?mt("最近一次暂时退回关键词检索。"):''}):data.shadow?.configured?mt("语义检索正在旁路比较；正式回复仍使用原检索。"):mt("本地语义模型未启用，当前使用关键词检索。")));
 if(data.recovery.pending)content.append(el('p','memory-alert',()=>mt("{p0} 份生成结果正在等待补存，请勿重复生成。",{p0:data.recovery.pending})));
 if(!data.traces.length)content.append(el('p','',()=>mt("暂无本次服务启动后的聊天检索记录。下一次正常聊天后再查看。")));
 for(const trace of data.traces){const d=el('details');d.append(el('summary','',()=>mt("{p0} · {p1} 项上下文",{p0:new Date(trace.at).toLocaleString(uiLocale()),p1:trace.injected.length})));const skipped=trace.decisions.filter(r=>r.reason!=='included'&&!trace.injected.includes(r.id));d.append(el('p','',()=>mt("检索候选 {p0} 张，因预算未放入 {p1} 张；上下文 {p2}/9000 字符。",{p0:trace.candidates.length,p1:new Set(skipped.map(r=>r.id)).size,p2:trace.characters})));for(const candidate of trace.candidates.slice(0,30)){const card=snapshot?.cards?.find(c=>c.id===candidate.id);d.append(el('p','',()=>`#${candidate.rank} ${card?.title||candidate.id} · ${trace.injected.includes(candidate.id)?mt("已提供给模型"):skipped.some(r=>r.id===candidate.id)?mt("预算未容纳"):mt("未分配到上下文")}`));}if(trace.semantic){d.append(el('p','',()=>mt("语义补充候选 {p0} 张 · {p1} ms",{p0:trace.semantic.candidates.length,p1:trace.semantic.milliseconds})));for(const hit of trace.semantic.candidates){const card=snapshot?.cards?.find(c=>c.id===hit.id);d.append(el('p','',()=>`${card?.title||hit.id} · ${trace.injected.includes(hit.id)?mt("已提供给模型"):mt("预算未容纳")}`));}}content.append(d);}
 button(()=>mt("导出无正文诊断"),()=>{const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download='roche-memory-diagnostics.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},actions);
 });button(()=>mt("＋ 留下记忆"),()=>editor());button(()=>mt("导入材料"),importer);button(()=>mt("刷新"),load);
 const advanced=el('details','memory-options'),advancedControls=el('div','memory-controls');advanced.append(el('summary','',()=>mt("整理选项")),el('p','settings-help',()=>mt("重点保留优先争取上下文位置；普通按本轮相关性检索；冷存保留全文和来源，但不参加日常自动注入，主动回忆仍能查到。手工与自动来源相同；你手工设置的层级不会被自动改回。")),advancedControls);controls.after(advanced);
 const auto=el('label','memory-toggle'),checkbox=el('input');checkbox.type='checkbox';auto.append(checkbox,memorySpan(()=>mt(" 自动整理新对话")));advancedControls.append(auto);checkbox.onchange=async()=>{try{await mutate({action:'enable',enabled:checkbox.checked});}catch(e){memoryText(alert,()=>mt(e.message));checkbox.checked=!checkbox.checked;}};
 button(()=>mt("整理待处理内容"),async()=>{await post({action:'run'});memoryText(alert,()=>mt("已请求整理。结果会保存在这里；稍后点击刷新查看。"));},advancedControls);
 button(()=>mt("补整理旧聊天"),async()=>{if(confirm(mt("将这段对话的历史消息加入整理队列？会使用当前连接和模型的额度；已撤销的相同记忆不会重新生效。")))await mutate({action:'backfill'});},advancedControls);
 picker.onchange=()=>{conversation=picker.value;searchEverywhere=false;query='';search.value='';sceneFilter=null;timelineCount=35;load();};
 function paint(){paintTimeline();planBox.replaceChildren();const pending=(snapshot.plans||[]).filter(c=>c.lifecycle.plan_status!=='needs_review'&&c.lifecycle.activity!=='cold'),unverified=(snapshot.plans||[]).filter(c=>c.lifecycle.plan_status==='needs_review');planBox.append(el('h3','',()=>mt("正在生效的计划")),el('p','settings-help',()=>pending.length?mt("重要安排在上下文中优先提供；完成后退出本区。"):mt("目前没有已确认的未完成计划。")));{const list=el('div','memory-plan-list');for(const c of pending.slice(0,8)){const b=button('',()=>focusCard(c.id),list);b.classList.add('memory-plan-row');memoryAttr(b,'aria-label',()=>c.title+'，'+memoryPlanLabel(c.lifecycle));b.replaceChildren(el('span','memory-plan-title',c.title),el('span','memory-plan-status',()=>memoryPlanLabel(c.lifecycle)));}if(pending.length)planBox.append(list);}if(unverified.length)button(()=>mt("{p0} 项旧计划状态待核实 · 查看",{p0:unverified.length}),()=>{tab='plans';query='';search.value='';searchEverywhere=false;visibleCount=60;sceneFilter=new Set(unverified.map(c=>c.id));paint();requestAnimationFrame(()=>{cards.scrollIntoView({block:'start',behavior:'smooth'});cards.focus({preventScroll:true});});},planBox);checkbox.checked=snapshot.enabled;memoryText(notice,()=>mt("只属于「{p0}」的记忆。总 Memory 按剧情从近到远排列；新补存的旧事按原文归位。{p1}{p2}{p3}",{p0:picker.selectedOptions[0].textContent,p1:snapshot.pending?mt(" 还有 {p0} 段来源待整理。",{p0:snapshot.pending}):mt(" 新对话会增量整理，旧聊天需手动补整理。"),p2:snapshot.running?mt(" 正在整理中。"):'',p3:snapshot.pausedSources?mt(" 有 {p0} 段来源连续失败，已暂停自动重试以控制费用；新来源继续处理。可在整理选项里手动重试。",{p0:snapshot.pausedSources}):''}));
 if(!snapshot.running&&snapshot.runs[0]?.state==='failed'){const run=snapshot.runs[0],minutes=Math.max(0,Math.ceil((Date.parse(run.updated_at)+30*60000-Date.now())/60000));memoryAppend(notice,()=>mt(" 最近一次整理失败：{p0}{p1} 可在整理选项中手动重试。",{p0:run.error,p1:minutes?mt(" 下次自动尝试至少还需 {p0} 分钟。",{p0:minutes}):''}));}
 stateBox.replaceChildren();if(snapshot.currentState){const state=snapshot.currentState;stateBox.append(el('div','memory-card-heading'),el('h3','',state.title),el('p','memory-text',state.body));stateBox.firstChild.append(el('span','memory-tag',()=>mt("当前剧情 · 唯一书签")),el('span','settings-help',()=>state.valid?mt("自动覆盖旧版本"):mt("来源已失效")));const actions=el('div','memory-controls');button(()=>mt("编辑"),stateEditor,actions);button(()=>mt("版本历史"),stateHistory,actions);stateBox.append(actions);}else stateBox.append(el('p','settings-help',()=>mt("当前剧情会在故事推进后自动生成，并始终只保留一份有效版本。")));
 // Four main tabs plus 更多 (User, 2026-10-25); every view is still here, one level down as a chip.
 tabs.replaceChildren();{const count=k=>k==='conflicts'?(snapshot.conflicts||[]).filter(g=>!g.later).length:k==='groupSuggestions'?(snapshot.groups?.suggestions||[]).length:k==='groups'?(snapshot.groups?.groups||[]).length:k==='duplicates'?(snapshot.merges?.candidates||[]).filter(x=>x.state==='open').length:k==='knowledge'?snapshot.knowledge.pending:k==='forgot'?(snapshot.feedback||[]).filter(f=>f.state==='open'&&f.current).length:k==='characters'?snapshot.cards.filter(c=>['active','review'].includes(c.status)&&isIdentity(c)).length:k==='review'?snapshot.cards.filter(c=>c.status==='review').length:k==='trash'?snapshot.cards.filter(c=>c.status==='trashed').length:null;
  const groups=[['记忆',[['active','全部'],['recent','最近添加'],['pinned','重点保留'],['cold','冷存'],['groups','事件组']]],['约定与计划',[['agreements','约定'],['plans','计划']]],['人物',[['characters','身份卡'],['dossier','档案'],['aliases','别名'],...(snapshot.knowledge?.show?[['knowledge','秘密与知情']]:[])]],['待处理',[['review','待确认'],['forgot','他忘了'],['duplicates','可能重复'],['conflicts','冲突'],['groupSuggestions','事件组建议']]],['更多',[['history','历史版本'],['trash','回收站'],['imports','材料'],['legacy','旧资料']]]];
  // Only things waiting for User are counted on a main tab.
  const waiting={'人物':['knowledge'],'待处理':['review','forgot','duplicates','conflicts','groupSuggestions']};
  const main=el('div','memory-maintabs'),sub=el('div','memory-subtabs'),current=groups.find(([,list])=>list.some(([k])=>k===tab))||groups[0];
  for(const group of groups){const [name,list]=group,n=(waiting[name]||[]).reduce((t,k)=>t+(count(k)||0),0);const b=button(()=>mt(name)+(n?' '+n:''),()=>{if(group!==current){tab=list[0][0];searchEverywhere=false;sceneFilter=null;visibleCount=60;paint();}},main);b.classList.toggle('selected',group===current);b.setAttribute('aria-pressed',group===current);}
  for(const [k,v] of current[1]){const n=count(k);const b=button(()=>mt(v)+(n?' · '+n:''),()=>{tab=k;searchEverywhere=false;sceneFilter=null;visibleCount=60;paint();},sub);b.classList.toggle('selected',tab===k);b.setAttribute('aria-pressed',tab===k);}
  tabs.append(main);if(current[1].length>1)tabs.append(sub);
  // The weekly burden, across all stories, under the 待处理 views.
  if(current[0]==='待处理'&&snapshot.burden?.length){const minutes=s=>s<1?mt('0 分钟'):s<60?mt('不到 1 分钟'):mt('约 {count} 分钟',{count:Math.round(s/60)}),[week,...earlier]=snapshot.burden;
   const box=el('details','memory-burden'),line=el('summary','settings-help',()=>mt("本周处理了 {p0} 条 · {p1}（所有故事）",{p0:week.decisions,p1:minutes(week.seconds)}));box.append(line);
   const list=el('div','memory-burden-weeks');for(const w of earlier)list.append(el('p','settings-help',()=>mt("{p0} 周：{p1} 条 · {p2}",{p0:w.week.replace('-W',mt(" 年第 ")),p1:w.decisions,p2:minutes(w.seconds)})));
   if(!earlier.length)list.append(el('p','settings-help',()=>mt("从 2026 年第 43 周开始记录；只计在待处理页面上实际操作的时间，不会发给 Claude。")));
   box.append(list);tabs.append(box);}}
 identityIntro.replaceChildren();identityIntro.hidden=tab!=='characters';if(tab==='characters'){const copy=el('div');copy.append(el('h3','',()=>mt("人物身份卡")),el('p','settings-help',()=>mt("这里包括人物身份卡，以及早先以固定设定或细节保存、标题明确标为身份的资料。它们仍是原卡，正文与版本不变；编辑会同步到总 Memory。")));identityIntro.append(copy);button(()=>mt("＋ 新建人物身份卡"),()=>identityEditor(),identityIntro);}
 cards.replaceChildren();cards.tabIndex=-1;search.hidden=['imports','legacy','recent','aliases','forgot','knowledge','duplicates','conflicts','dossier','groups','groupSuggestions'].includes(tab);if(tab==='conflicts'){paintConflicts();return;}if(tab==='groups'){paintGroups();return;}if(tab==='groupSuggestions'){paintGroupSuggestions();return;}if(tab==='duplicates'){paintDuplicates();return;}if(tab==='dossier'){paintDossier();return;}if(tab==='recent'){paintRecent();return;}if(tab==='aliases'){paintAliases();return;}if(tab==='forgot'){paintForgot();return;}if(tab==='knowledge'){paintKnowledge({root:cards,snapshot,post,reload:load,button,dialog,field,el,focusCard});return;}if(tab==='imports'){for(const doc of snapshot.imports){const box=el('article','memory-card');box.append(el('h3','',doc.name),el('p','settings-help',()=>mt("{p0} · {p1} 字",{p0:({preview:mt("尚未开始整理"),queued:mt("等待整理"),complete:mt("已整理，候选请到待确认查看")})[doc.status],p1:doc.characters.toLocaleString()})));if(doc.status==='preview')button(()=>mt("开始整理"),()=>mutate({action:'commit',id:doc.id}),box);button(()=>mt("移除材料"),async()=>{if(confirm(mt("移除原文并使它支持的记忆失效？")))await mutate({action:'remove-import',id:doc.id});},box);cards.append(box);}if(!snapshot.imports.length)cards.append(el('p','settings-help',()=>mt("还没有导入材料。")));return;}
 if(tab==='legacy'){cards.append(el('p','settings-help',()=>mt("这些是过去保存的共享资料，尚未归入故事，不会自动发给 Claude。归类后仍需要你确认。")));for(const e of snapshot.legacy){const box=el('article','memory-card');box.append(el('h3','',e.data.title),el('p','memory-text',e.data.text));button(()=>mt("归入当前故事"),()=>mutate({action:'legacy',id:e.id}),box);cards.append(box);}return;}
 if(query){const scope=el('div','memory-search-scope');scope.append(el('p','settings-help',()=>searchEverywhere?mt("正在搜索本对话全部记忆（含历史和回收站）"):mt("正在搜索当前分类；其他分类的卡不会显示在这里。")));button(()=>searchEverywhere?mt("只搜当前分类"):mt("搜索本对话全部记忆"),()=>{searchEverywhere=!searchEverywhere;sceneFilter=null;visibleCount=60;paint();},scope);cards.append(scope);}
 if(sceneFilter){const scope=el('div','memory-search-scope');scope.append(el('p','settings-help',()=>tab==='plans'?mt("正在查看状态待核实的旧计划。"):mt("正在查看选中的记忆。")));button(()=>mt("清除筛选"),()=>{sceneFilter=null;paint();},scope);cards.append(scope);}
 const rows=snapshot.cards.filter(c=>c.fact_key!=='story.current_scene').filter(c=>query&&searchEverywhere?true:tab==='characters'?['active','review'].includes(c.status)&&isIdentity(c):tab==='pinned'?c.status==='active'&&c.lifecycle?.activity==='pinned':tab==='agreements'?c.status==='active'&&c.kind==='agreement':tab==='cold'?c.status==='active'&&c.lifecycle?.activity==='cold':tab==='plans'?c.status==='active'&&c.kind==='plan':tab==='history'?!['active','review','trashed'].includes(c.status):tab==='trash'?c.status==='trashed':tab==='active'&&sceneFilter?['active','review'].includes(c.status):c.status===tab).filter(c=>!sceneFilter||sceneFilter.has(c.id)).filter(c=>!query||memorySearchText(c.title+' '+c.body).includes(query)).sort((a,b)=>tab==='characters'?a.title.localeCompare(b.title,'en',{sensitivity:'base'}):['active','plans','cold'].includes(tab)?(b.lifecycle?.display_position??-1)-(a.lifecycle?.display_position??-1):0);
 for(const card of rows.slice(0,visibleCount)){const box=el('article','memory-card'),line=el('div','memory-card-heading');box.dataset.id=card.id;box.dataset.activity=card.lifecycle?.activity||'normal';line.append(el('span','memory-tag',()=>isIdentity(card)?mt("人物身份"):mt(labels[card.kind])),el('span','settings-help',()=>card.locked?mt("已确认设定"):mt(states[card.status])));box.append(line,el('h3','',card.title));const meta=card.lifecycle;if(meta){if(['pinned','cold'].includes(meta.activity))line.append(el('span','memory-activity-badge',()=>meta.activity==='pinned'?mt("重点保留"):mt("冷存")));box.append(el('p','memory-context-label',()=>[memoryAnchorLabel(meta),memoryPlanLabel(meta),card.kind==='agreement'?(meta.agreement_status==='ended'?mt("约定已结束"):mt("持续有效的约定")):'',meta.activity==='cold'?mt("冷存 · 日常不主动注入"):meta.activity==='pinned'?mt("重点保留"):mt("普通 · 按相关性检索"),...(meta.time.relative?.length?[mt("相对时间以原场景为准")]:[]),meta.time.due_date?mt("计划日期 {p0}",{p0:meta.time.due_date}):''].filter(Boolean).join(' · ')));if(meta.effective_text){box.append(el('p','memory-text',meta.effective_text));const original=el('details');original.append(el('summary','',()=>mt("最初记录（保留溯源）")),el('p','memory-text',card.body));box.append(original);}else box.append(el('p','memory-text',card.body));}else box.append(el('p','memory-text',card.body));if(card.status==='trashed'&&card.trashed_at)box.append(el('p','settings-help',()=>mt("删除于 {p0}",{p0:new Date(card.trashed_at).toLocaleString(uiLocale())})));else if(card.reason)box.append(el('p','settings-help',card.reason));const acts=el('div','memory-controls');box.append(acts);
  if(card.status==='trashed'){button(()=>mt("恢复记忆"),()=>mutate({action:'restore',id:card.id,revision:card.revision}),acts);button(()=>mt("来源与版本"),()=>source(card),acts);const purge=button(()=>mt("永久删除"),async()=>{if(confirm(mt("永久删除这张记忆卡、来源关联和全部版本？此操作无法恢复，原始聊天不受影响。")))await mutate({action:'purge',id:card.id,revision:card.revision});},acts);purge.classList.add('memory-danger');}
  else {if(['review','archived','superseded'].includes(card.status))button(()=>card.status==='review'?mt("确认生效"):mt("恢复生效"),()=>mutate({action:'approve',id:card.id,revision:card.revision}),acts);button(()=>mt("来源与版本"),()=>source(card),acts);button(()=>mt("编辑"),()=>isTaggedIdentity(card)?identityEditor(card):editor(card),acts);if(['active','review'].includes(card.status))button(()=>mt("撤销"),()=>mutate({action:'archive',id:card.id,revision:card.revision}),acts);button(()=>mt("移入回收站"),async()=>{if(confirm(mt("把这张记忆卡移入回收站？原始聊天、来源和版本都会保留，可随时恢复。")))await mutate({action:'delete',id:card.id,revision:card.revision});},acts);}
  if(card.lifecycle&&['active','review'].includes(card.status)){calibrationButton(card,acts);if(card.kind==='plan'){button(()=>mt("更新计划"),()=>planEditor(card),acts);button(()=>card.lifecycle.priority?mt("取消重点计划"):mt("设为重点计划"),()=>lifecyclePost(card,{action:'lifecycle-priority',important:!card.lifecycle.priority}),acts);}if(card.kind==='agreement'){button(()=>card.lifecycle.agreement_status==='ended'?mt("恢复约定"):mt("结束约定"),()=>lifecyclePost(card,{action:'lifecycle-agreement',status:card.lifecycle.agreement_status==='ended'?'active':'ended'}),acts);}if(['plan','agreement'].includes(card.kind))button(()=>card.kind==='plan'?mt("改为约定"):mt("改为计划"),()=>mutate({action:'reclassify',id:card.id,revision:card.revision,kind:card.kind==='plan'?'agreement':'plan'}),acts);{button(()=>card.lifecycle.activity==='cold'?mt("恢复常用"):mt("放入冷存"),()=>lifecyclePost(card,{action:'lifecycle-activity',activity:card.lifecycle.activity==='cold'?'normal':'cold'}),acts);button(()=>card.lifecycle.activity==='pinned'?mt("取消重点"):mt("重点保留"),()=>lifecyclePost(card,{action:'lifecycle-activity',activity:card.lifecycle.activity==='pinned'?'normal':'pinned'}),acts);}}
  if(card.kind==='plan'&&card.status==='active'&&['pending','in_progress','needs_review'].includes(card.lifecycle?.plan_status)){button(()=>mt("标记已完成"),()=>mutate({action:'complete-plan',id:card.id,revision:card.revision}),acts);button(()=>mt("标记已取消"),()=>mutate({action:'cancel-plan',id:card.id,revision:card.revision}),acts);}
  cards.append(box);}
 if(rows.length>visibleCount)button(()=>mt("再显示 60 张（共 {p0} 张）",{p0:rows.length}),()=>{visibleCount+=60;paint();},cards);
 if(!rows.length)cards.append(el('p','memory-empty',()=>query?(searchEverywhere?mt("本对话的全部记忆中没有匹配结果。"):mt("当前分类没有匹配结果，可以搜索本对话全部记忆。")):sceneFilter?mt("当前筛选下没有记忆。"):tab==='active'?mt("这里会慢慢留下你们的经历。可以先写入固定设定，或导入旧材料。"):tab==='characters'?mt("这里还没有人物身份卡。"):mt("这里暂时没有内容。")));
 const last=snapshot.runs[0];if(last){const detail=el('details','memory-run');detail.append(el('summary','',()=>mt("最近整理 · {p0}",{p0:({complete:mt("完成"),running:mt("进行中"),failed:mt("未完成"),interrupted:mt("等待重试")})[last.state]})),el('p','settings-help',()=>last.error||mt("只处理新增来源，结果和进度已保存。")));cards.append(detail);}}
 async function pollRecent(){if(!isActive())return;if(document.hidden){pollTimer=setTimeout(pollRecent,4000);return;}try{const c=conversation,recent=await api('/api/story-memory-jobs?conversation='+encodeURIComponent(c));if(c!==conversation||!isActive())return;const previous=new Map((snapshot.recent?.jobs||[]).map(j=>[j.id,j.state]));if(recent.jobs.some(j=>j.state==='complete'&&previous.get(j.id)!=='complete')){await load();return;}snapshot.recent=recent;if(tab==='recent'){cards.replaceChildren();paintRecent();}if(recent.jobs.some(j=>['queued','running'].includes(j.state)))pollTimer=setTimeout(pollRecent,2500);}catch{pollTimer=setTimeout(pollRecent,5000);}}
 async function readMemory(){if(!isActive())return;memoryText(alert,()=>'');const c=conversation;const result=await api('/api/story-memory?conversation='+encodeURIComponent(c));if(!isActive())return;if(c!==conversation){load();return;}snapshot=result;paint();clearTimeout(pollTimer);if(result.recent?.jobs.some(j=>['queued','running'].includes(j.state)))pollTimer=setTimeout(pollRecent,2500);const updates=await api('/api/updates');if(c===conversation&&isActive())markFeatureSeen('memory',updates.memory);}
 await load();
}
