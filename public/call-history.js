import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange} from './i18n.js';
import './i18n-chat.js';
import './i18n-media.js';
let generation=0;
const make=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;if(text!==undefined)el.textContent=text;return el;};
const states={active:'进行中',ended:'已结束',interrupted:'已中断'};
const PLAY='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7Z"/></svg>',PAUSE='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7ZM13.5 5H17v14h-3.5Z"/></svg>';
// F-Page 通话记录: calls grouped by day; each row has a title from the time of day, the start time and status, and the length.
const pad=n=>String(n).padStart(2,'0'),dayKey=d=>d.getFullYear()+'-'+d.getMonth()+'-'+d.getDate();
export const callTime=date=>pad(date.getHours())+':'+pad(date.getMinutes());
export function callTitle(date){const h=date.getHours();return uiT((h<5?'深夜':h<8?'清晨':h<11?'上午':h<13?'中午':h<17?'午后':h<19?'傍晚':h<23?'晚上':'深夜')+'的电话');}
export function callDayLabel(date,now=new Date()){
 const day=new Date(date.getFullYear(),date.getMonth(),date.getDate()),today=new Date(now.getFullYear(),now.getMonth(),now.getDate()),diff=Math.round((today-day)/86400000);
 if(diff===0)return uiT('今天');if(diff===1)return uiT('昨天');
 if(uiLocale()!=='zh-CN')return date.toLocaleDateString(uiLocale(),{...(date.getFullYear()===now.getFullYear()?{}:{year:'numeric'}),month:'short',day:'numeric',weekday:'short'});
 return (date.getFullYear()===now.getFullYear()?'':date.getFullYear()+' 年 ')+(date.getMonth()+1)+' 月 '+date.getDate()+' 日 · 周'+'日一二三四五六'[date.getDay()];
}
export function callDuration(started,ended){
 if(!ended)return '';const s=Math.max(0,Math.round((Date.parse(ended)-Date.parse(started))/1000));if(!Number.isFinite(s))return '';
 return s>=3600?Math.floor(s/3600)+':'+pad(Math.floor(s/60)%60)+':'+pad(s%60):pad(Math.floor(s/60))+':'+pad(s%60);
}
export function groupCallsByDay(calls,now=new Date()){const groups=[];for(const c of calls){const d=new Date(c.started),key=dayKey(d);let g=groups.at(-1);if(!g||g.key!==key){g={key,label:callDayLabel(d,now),calls:[]};groups.push(g);}g.calls.push(c);}return groups;}
export async function openCallHistory({root,toolbar,api,isActive,initialConversation}){
 const run=++generation;let serial=0,trash=false;const active=()=>run===generation&&isActive();
 root.className='call-archive';root.replaceChildren();toolbar.className='call-archive-toolbar';toolbar.replaceChildren();
 // One row: the story pill (the real select, shown as name + chevron), then 回收站 and 刷新 as compact pills.
 const label=make('label','call-story'),labelText=uiTextDyn(make('span','sr-only'),()=>uiT('所属故事')),select=make('select',''),refresh=uiTextDyn(make('button','call-pill'),()=>uiT('刷新')),status=uiTextDyn(make('p','settings-help call-archive-note'),()=>uiT('正在读取…'));uiAttrDyn(select,"aria-label",()=>uiT('通话记录所属故事'));refresh.type='button';uiAttrDyn(refresh,"aria-label",()=>uiT('刷新记录'));label.append(labelText,select);const recycle=uiTextDyn(make('button','call-pill'),()=>uiT('回收站'));recycle.type='button';recycle.setAttribute('aria-pressed','false');toolbar.append(label,recycle,refresh);root.append(status);
 recycle.onclick=()=>{trash=!trash;recycle.setAttribute('aria-pressed',String(trash));uiAttrDyn(recycle,"aria-label",()=>trash?uiT('返回通话记录'):uiT('回收站'));load();};
 const conversations=(await api('/api/conversations')).conversations;if(!active())return;
 for(const c of conversations){const o=make('option','',c.title);o.value=c.id;select.append(o);}if(conversations.some(c=>c.id===initialConversation))select.value=initialConversation;
 // Replay from the row: the call's recordings play one after another; pressing again pauses.
 let playing=null;
 const stopPlaying=()=>{const p=playing;if(!p)return;playing=null;p.audio?.pause();p.button.innerHTML=PLAY;uiAttrDyn(p.button,'aria-label',p.label);};
 async function load(){const seq=++serial;stopPlaying();root.querySelectorAll('audio').forEach(a=>a.pause());root.replaceChildren(status);uiTextDyn(status,()=>uiT('正在读取…'));refresh.disabled=true;
  try{if(!select.value){uiTextDyn(status,()=>uiT('还没有故事对话。'));return;}const data=await api('/api/phone?conversation='+encodeURIComponent(select.value)+'&trash='+(trash?'1':'0'));if(!active()||seq!==serial)return;
   uiTextDyn(status,()=>data.calls.length?(trash?uiT('回收站 · '):'')+uiT('最近 ')+data.calls.length+uiT(' 次通话 · 最新在前 · 重播本地录音不产生生成费用'):(trash?uiT('回收站是空的。'):uiT('这个故事还没有通话记录。进入聊天，点击右上角电话图标即可拨打。')));
   for(const group of groupCallsByDay(data.calls)){const day=make('section','call-day'),heading=uiTextDyn(make('h2','call-day-label'),()=>callDayLabel(new Date(group.calls[0].started))),list=make('div','call-day-card');day.append(heading,list);root.append(day);
   for(const c of group.calls){const started=new Date(c.started),row=make('div','call-row'),card=make('details','call-archive-card'),head=make('summary',''),copy=make('span','call-copy'),title=uiTextDyn(make('strong',''),()=>callTitle(started)),meta=uiTextDyn(make('span','call-meta'),()=>callTime(started)+' · '+uiT(states[c.status]||c.status)),length=make('span','call-length',c.status==='active'?'':callDuration(c.started,c.ended)),body=make('div','call-archive-body');
    const play=make('button','call-play'),playLabel=()=>uiT('重播 {day} {time} 的通话',{day:callDayLabel(started),time:callTime(started)});play.type='button';play.innerHTML=PLAY;uiAttrDyn(play,'aria-label',playLabel);
    copy.append(title,meta);head.append(copy,length);card.append(head,body);row.append(play,card);list.append(row);let loaded=false,ready=null;
    play.onclick=async()=>{
     if(playing?.button===play){stopPlaying();return;}stopPlaying();
     if(!card.open)card.open=true;await ensure();if(!active()||seq!==serial)return;
     const audios=[...body.querySelectorAll('audio')];if(!audios.length){play.disabled=true;uiAttrDyn(play,'title',()=>uiT('这次通话没有保存的录音'));return;}
     const state={button:play,label:playLabel,audio:null};playing=state;play.innerHTML=PAUSE;uiAttrDyn(play,"aria-label",()=>uiT('暂停重播'));
     // Another recording started by hand pauses this one; the row then stops its replay too.
     const next=i=>{if(playing!==state)return;if(i>=audios.length){stopPlaying();return;}const a=audios[i];state.audio=a;a.onended=()=>next(i+1);a.onpause=()=>{if(playing===state&&state.audio===a&&!a.ended)stopPlaying();};a.currentTime=0;a.play().catch(()=>stopPlaying());};next(0);
    };
    const ensure=()=>{if(!loaded){loaded=true;ready=fill();}return ready;};
    card.ontoggle=()=>{if(!card.open){body.querySelectorAll('audio').forEach(a=>a.pause());if(playing?.button===play)stopPlaying();return;}ensure();};
    async function fill(){body.replaceChildren(uiTextDyn(make('p','settings-help'),()=>uiT('正在读取文字…')));
     try{const detail=await api('/api/phone?id='+encodeURIComponent(c.id));if(!active()||seq!==serial)return;body.replaceChildren();const manage=uiTextDyn(make('button','text-button'),()=>trash?uiT('恢复通话'):uiT('移入回收站'));manage.disabled=c.status==='active';manage.onclick=async()=>{manage.disabled=true;try{await api('/api/phone',{action:trash?'restore':'trash',id:c.id});await load();}catch(e){manage.disabled=false;uiTextDyn(status,()=>uiT(e.message));}};body.append(manage,uiTextDyn(make('p','settings-help'),()=>uiT('删除通话可从回收站恢复；已收藏的录音和已确认的记忆会保留。')));const checks=[];
      for(const l of detail.lines){const row=make('div','call-archive-line'),name=uiTextDyn(make('small','settings-help'),()=>(l.role==='user'?uiT('我'):l.role==='assistant'?'Claude':uiT('系统'))+(l.status==='interrupted'?uiT(' · 未完成'):'')+(l.saved?uiT(' · 已存入记忆'):'')),text=l.text?make('p','preserve',l.text):uiTextDyn(make('p','preserve'),()=>uiT('尚无文字'));
       if(l.role!=='system'&&!trash){const check=make('input','');check.type='checkbox';check.value=l.id;check.disabled=Boolean(l.saved)||l.status==='pending'||!l.text?.trim();uiAttrDyn(check,"aria-label",()=>uiT('选择这段')+(l.role==='user'?uiT('我的发言'):uiT('Claude的发言')));checks.push(check);row.append(check);}row.append(name,text);
       if(l.hasAudio){const audio=make('audio','');audio.controls=true;audio.preload='none';audio.src='/api/phone/audio/'+encodeURIComponent(l.id);uiAttrDyn(audio,"aria-label",()=>uiT('播放这段Claude通话录音'));audio.onplay=()=>document.querySelectorAll('audio').forEach(a=>{if(a!==audio)a.pause();});row.append(audio);if(!trash){const favorite=uiTextDyn(make('button','text-button'),()=>l.favorite?uiT('已加入留声机'):uiT('加入留声机'));favorite.disabled=Boolean(l.favorite);favorite.onclick=async()=>{favorite.disabled=true;try{await api('/api/phone',{action:'favorite',lineId:l.id});uiTextDyn(favorite,()=>uiT('已加入留声机'));}catch(e){favorite.disabled=false;uiTextDyn(status,()=>uiT(e.message));}};row.append(favorite);}}body.append(row);
      }
      if(trash)return;
      if(!detail.lines.length)body.append(uiTextDyn(make('p','settings-help'),()=>uiT('这次通话没有保存的文字。')));
      const form=make('details','call-archive-save'),summary=uiTextDyn(make('summary',''),()=>uiT('选择片段，确认存入记忆')),tip=uiTextDyn(make('p','settings-help'),()=>uiT('勾选后会调用当前记忆模型，提炼事实、约定和重要细节，自动生成标题并清理语音标签；不同主题分别成卡。原话和录音仍留在通话记录。下方均为选填，填写内容则直接保存你的版本。只进入本故事记忆，不写入正式聊天。')),titleInput=make('input',''),content=make('textarea',''),save=uiTextDyn(make('button','primary-button'),()=>uiT('整理并保存记忆')),feedback=make('p','settings-help','');uiAttrDyn(titleInput,'placeholder',()=>uiT('标题（选填，留空自动生成）'));uiAttrDyn(titleInput,"aria-label",()=>uiT('记忆标题（选填）'));titleInput.maxLength=100;uiAttrDyn(content,'placeholder',()=>uiT('内容（选填，留空由模型总结）'));uiAttrDyn(content,"aria-label",()=>uiT('记忆内容（选填）'));content.maxLength=1500;content.rows=4;feedback.setAttribute('role','status');form.append(summary,tip,titleInput,content,save,feedback);body.append(form);
      const unavailable=new Set(checks.filter(x=>x.disabled).map(x=>x.value));
      for(const check of checks)check.onchange=()=>{const count=checks.filter(x=>x.checked&&!x.disabled).length;uiTextDyn(feedback,()=>count?uiT('已勾选 ')+count+uiT(' 段；留空将自动提炼记忆。'):'');};
      save.onclick=async()=>{const chosen=checks.filter(x=>x.checked&&!x.disabled);if(!chosen.length){uiTextDyn(feedback,()=>uiT('请先勾选上方通话片段。'));return;}save.disabled=true;uiTextDyn(feedback,()=>content.value.trim()?uiT('正在保存你填写的记忆…'):uiT('正在整理通话：提炼事实、生成标题…'));titleInput.disabled=true;content.disabled=true;checks.forEach(x=>{x.disabled=true;});try{const result=await api('/api/phone',{action:'save',id:c.id,lineIds:chosen.map(x=>x.value),title:titleInput.value,body:content.value});if(result.noMemories){uiTextDyn(feedback,()=>uiT('这些片段没有提炼出可保存的事实或约定，未新增记忆；你可以补选上下文，或自行填写。'));return;}chosen.forEach(x=>{x.checked=false;unavailable.add(x.value);});titleInput.value='';content.value='';uiTextDyn(feedback,()=>result.duplicate?uiT('所选片段已经保存过，没有重复创建。'):(result.summarized?uiT('已整理并保存'):uiT('已保存'))+(result.savedCount>1?uiT('为 ')+result.savedCount+uiT(' 张记忆卡'):'')+uiT('到这次通话所属的故事记忆。'));}catch(e){uiTextDyn(feedback,()=>uiT(e.message));}finally{save.disabled=false;titleInput.disabled=false;content.disabled=false;checks.forEach(x=>{x.disabled=unavailable.has(x.value);});}};
     }catch(e){body.replaceChildren(uiTextDyn(make('p','settings-help'),()=>uiT(e.message)));loaded=false;ready=null;}
    }
   }}
  }catch(e){if(active()&&seq===serial)uiTextDyn(status,()=>uiT(e.message));}finally{if(seq===serial)refresh.disabled=false;}
 }
 select.onchange=load;refresh.onclick=load;await load();
}
