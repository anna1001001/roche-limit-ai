import {t,uiText,uiAttr,uiLocale} from './i18n.js';
import {sys,liveNode,spaceText,spaceAttr} from './i18n-space.js';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const kinds={release:'版本',feature:'功能',fix:'修复',decision:'决策',experiment:'实验'};
const states={implemented:'已实现',partial:'部分实现',planned:'待实施',retired:'已退出'};
const outcomes={written:'写作已结束',partial:'部分完成',success:'已完成',failed:'失败',reused:'未重复操作',started:'已开始',sent:'已发送',quiet:'本次未写',cancelled:'已取消'};
const actions={statistics_curate:'整理故事统计',statistics_manage:'修正故事统计',get_story_statistics:'查询故事统计',memory_curate:'整理记忆',memory_selection:'选段存记忆',memory_manage:'管理记忆',recall_memory:'回忆故事',browse_writing_material:'浏览随笔素材',search_memory_source:'核对原文',evening_writing:'每日写作邀请',nudge_diary:'随笔提示',nudge_note:'纸条提示',web_search:'网页搜索',web_fetch:'网页读取',read_album:'查看相册',read_writings:'读取随笔',read_diary:'读取历史随笔',read_anniversaries:'读取纪念日',write_anniversary:'写纪念日',edit_note:'编辑纸条',trash_note:'纸条移入回收站',remember:'申请记忆',camera_snapshot:'拍照',read_notes:'读取纸条',read_calendar:'读取日历',write_note:'写纸条',write_piece:'写随笔',write_diary:'历史随笔写入',proactive:'主动留言判断'};
const memoryActions={approve:'确认记忆',edit:'修订记忆',archive:'归档记忆',trash:'移入回收站',restore:'从回收站恢复',purge:'永久删除',run:'手动整理',backfill:'补整理旧聊天',enable:'调整自动整理开关',create:'手动新增记忆',lock:'锁定记忆',unlock:'解除锁定','state-edit':'修订当前剧情书签','state-restore':'恢复剧情书签版本','complete-plan':'确认计划完成','cancel-plan':'取消计划',commit:'确认导入',checkpoint:'确认整理进度'};
const stamp=value=>new Date(value).toLocaleString(uiLocale(),{timeZone:'Australia/Melbourne',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
export function journalMarkdown(data){
 const lines=['# Roche 成长日志','','导出时间：'+stamp(data.exportedAt),'','发生日期未知的条目保留空缺；记录时间不是发生时间。','','---',''];
 const append=e=>{lines.push(`## ${e.date||'日期待考证'} · ${e.title}`,'',`${kinds[e.kind]} · ${states[e.status]} · ${e.area}${e.version?' · v'+e.version:''} · 修订 ${e.revision}`,'',e.summary,'','为什么：'+e.why,'',...e.changes.map(c=>'- '+c),'','验证：'+e.validation,'','依据：',...e.evidence.map(s=>'- '+s),'','记录时间：'+stamp(e.recordedAt),'');};
 data.entries.forEach(append);const old=data.revisions.filter(r=>data.entries.some(e=>e.id===r.id&&e.revision!==r.revision));if(old.length){lines.push('# 历史修订','','以下是保留的旧版本，不代表当前结论。','');old.forEach(append);}return lines.join('\n');
}
export async function openJournal({root,toolbar,api,isActive}){
 root.className='roche-journal';root.replaceChildren();toolbar.replaceChildren();
 let mode='growth',generation=0,timer;
 const tabs=el('div','journal-tabs'),controls=el('div','journal-controls'),count=el('p','journal-count'),list=el('div','journal-timeline');count.setAttribute('role','status');
 const search=el('input');search.type='search';uiAttr(search,'placeholder','搜索改动、原因或依据');uiAttr(search,'aria-label','搜索日志');
 const filter=el('select');uiAttr(filter,'aria-label','日志分类');
 const refresh=button('刷新',()=>reload()),exportButton=button('导出成长日志',()=>download(false)),jsonButton=button('JSON',()=>download(true));uiAttr(jsonButton,'title','导出结构化日志，含历史修订');
 controls.append(search,filter,refresh,exportButton,jsonButton);root.append(controls,count,list);toolbar.append(tabs);
 const tabButtons={};for(const [key,label] of [['growth','成长时间线'],['runtime','运行记录']]){const b=button(label,()=>{mode=key;search.value='';configure();reload();});b.setAttribute('role','tab');tabs.append(b);tabButtons[key]=b;}tabs.setAttribute('role','tablist');uiAttr(tabs,'aria-label','日志视图');
 function button(text,fn){const b=sys('button','text-button',text);b.type='button';b.onclick=fn;return b;}
 function configure(){
  for(const [k,b] of Object.entries(tabButtons)){b.classList.toggle('selected',k===mode);b.setAttribute('aria-selected',String(k===mode));}
  const growth=mode==='growth';
  filter.replaceChildren();for(const [value,label] of Object.entries(growth?{'':'全部类型',...kinds}:{'':'全部结果',written:'写作已结束',partial:'部分完成',failed:'失败',success:'已完成',cancelled:'已取消',quiet:'本次未写',reused:'未重复操作',started:'已开始',sent:'已发送'})){const option=sys('option','',label);option.value=value;filter.append(option);}
  uiAttr(search,'placeholder',growth?'搜索改动、原因或依据':'搜索详情或操作名称');exportButton.hidden=jsonButton.hidden=!growth;
 }
 search.oninput=()=>{clearTimeout(timer);timer=setTimeout(reload,250);};filter.onchange=()=>{clearTimeout(timer);reload();};
 async function reload(){const token=++generation;list.replaceChildren();uiText(count,'正在读取…');await page(undefined,token);}
 async function page(before,token){
  const selectedMode=mode,params=new URLSearchParams();let query=search.value.trim();if(mode==='runtime'){const match=Object.entries(actions).find(([,label])=>label===query||t(label)===query);if(match)query=match[0];}
  params.set('q',query);params.set(mode==='growth'?'kind':'outcome',filter.value);if(before)params.set('before',before);
  try{const data=await api((mode==='growth'?'/api/journal?':'/api/activity?')+params);if(!isActive()||token!==generation||selectedMode!==mode)return;
   list.querySelector('.journal-more')?.remove();
   if(mode==='growth')spaceText(count,()=>t('v{version} · {total} 条成长记录 · {undated} 条日期待考证',{version:data.version,total:data.total,undated:data.undated})+(query||filter.value?' · '+t('找到 {count} 条',{count:data.matched}):''));
   else uiText(count,'墨尔本时间 · 运行记录独立保存，不进入角色记忆。');
   if(!data.entries.length&&!before)list.append(sys('p','empty-copy','没有符合条件的记录。试试其他关键词或分类。'));
   for(const item of data.entries)list.append(mode==='growth'?growthCard(item):runtimeCard(item));
   if(data.hasMore){const more=button('加载更早记录',()=>{more.disabled=true;page(data.entries.at(-1).seq,token).finally(()=>more.disabled=false);});more.classList.add('journal-more');list.append(more);}
  }catch(e){if(isActive()&&token===generation){uiText(count,'读取失败：{error}',{error:e.message});const retry=button('重试',()=>reload());list.append(retry);}}
 }
 function growthCard(e){
  const row=el('article','journal-row'),date=el('span','journal-date');
  if(e.date){const t=el('time','',e.date);t.dateTime=e.date;date.append(t);}else date.append(sys('span','','历史补录'),sys('small','','日期待考证'));
  const meta=el('div','journal-meta');meta.append(date,sys('span','journal-tag kind-'+e.kind,kinds[e.kind]),sys('span','journal-state',states[e.status]),el('span','',e.area));if(e.version)meta.append(el('span','journal-version','v'+e.version));
  row.append(meta,el('h3','',e.title),el('p','journal-summary',e.summary));
  const details=el('details','journal-details');const disclosure=sys('summary','','详情');uiAttr(disclosure,'aria-label','{title}的详情',{title:e.title});details.append(disclosure);details.append(sys('h4','','为什么这样做'),el('p','',e.why),sys('h4','','具体改变'));const changes=el('ul');e.changes.forEach(c=>changes.append(el('li','',c)));details.append(changes,sys('h4','','验证与边界'),el('p','',e.validation),sys('h4','','依据'));const evidence=el('ul','journal-evidence');e.evidence.forEach(s=>evidence.append(el('li','',s)));details.append(evidence,liveNode('p','journal-recorded',()=>t('记录于 {date} · 修订 {revision}。记录时间不代表发生时间。',{date:stamp(e.recordedAt),revision:e.revision})));
  if(e.revision>1){const history=el('details','journal-history');history.append(sys('summary','','查看 {count} 个旧版本',{count:e.revision-1}));let loaded=false;history.ontoggle=async()=>{if(!history.open||loaded)return;loaded=true;try{const data=await api('/api/journal?id='+encodeURIComponent(e.id));for(const old of data.revisions.filter(r=>r.revision!==e.revision)){const block=el('section');block.append(liveNode('h4','',()=>t('修订 {revision} · {date}',{revision:old.revision,date:stamp(old.recordedAt)})),el('p','',old.title+' — '+old.summary),sys('p','','原因：{content}',{content:old.why}));const ul=el('ul');old.changes.forEach(c=>ul.append(el('li','',c)));block.append(ul,sys('p','','验证：{content}',{content:old.validation}),sys('p','journal-recorded','依据：{content}',{content:old.evidence.join('；')}));history.append(block);}}catch(error){loaded=false;history.append(sys('p','','读取失败：{error}',{error:error.message}));}};details.append(history);}
  row.append(details);return row;
 }
 function runtimeCard(e){const row=el('article','journal-runtime'),meta=el('div','journal-meta');const time=liveNode('time','',()=>stamp(e.created_at));time.dateTime=e.created_at;meta.append(time,outcomes[e.outcome]?sys('span','journal-tag '+(e.outcome==='failed'?'kind-fix':''),outcomes[e.outcome]):el('span','journal-tag',e.outcome));const readable=e.action==='memory_manage'?(memoryActions[e.detail]||e.detail):e.detail;row.append(meta,actions[e.action]?sys('h3','',actions[e.action]):el('h3','',e.action),!readable?sys('p','journal-summary','该历史记录没有保存更多详情。'):e.action==='memory_manage'&&memoryActions[e.detail]?sys('p','journal-summary',memoryActions[e.detail]):el('p','journal-summary',readable));const detail=el('details','journal-details');detail.append(sys('summary','','排查'),liveNode('p','journal-recorded',()=>t('记录 #{seq} · 操作 {action} · 结果 {outcome}',{seq:e.seq,action:e.action,outcome:e.outcome})+(e.conversation_id?' · '+t('对话 {id}',{id:e.conversation_id}):'')+(e.detail?' · '+t('原始详情 {detail}',{detail:e.detail}):'')));row.append(detail);return row;}
 async function download(json){exportButton.disabled=jsonButton.disabled=true;try{const data=await api('/api/journal?export=1'),blob=new Blob([json?JSON.stringify(data,null,2):journalMarkdown(data)],{type:json?'application/json':'text/markdown;charset=utf-8'}),url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download='Roche-成长日志-'+new Date().toISOString().slice(0,10)+(json?'.json':'.md');a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){uiText(count,'导出失败：{error}',{error:e.message});}finally{exportButton.disabled=jsonButton.disabled=false;}}
 configure();await reload();
}
