import {t as mt,uiLocale} from './i18n.js';
import {memoryText,memoryAppend,memoryAttr,memorySpan} from './i18n-memory.js';
// "秘密与知情" on the Memory page (memory stage two, docs/memory-stage2-design.md §7).
// User marks secrets, links people to cards and confirms or rejects every
// candidate about who knows a secret or promised to keep it. Nothing here calls
// a model; text is set with textContent only. Styling reuses memory.css classes.
export const roleLabels={lead:'主导',participant:'参与',witness:'在场目击',mentioned:'被提及',heard:'听说'};
export const awarenessLabels={knows:'知道',suspects:'怀疑',misbelieves:'误信',unaware:'明确不知道'};
export const promiseLabels={active:'答应保密',released:'保密承诺已解除',broken:'违背了保密承诺'};
export const viaLabels={experienced:'亲历',witnessed:'亲眼目睹',told:'被告知',heard:'听说',inferred:'自己推断'};
export const confidenceLabels={explicit:'原文明示',implied:'原文暗示',inferred:'模型推断',author:'你填写的'};
export const changeLabels={story:'剧情演进',in_story_correction:'故事内更正',author_revision:'作者修订（替换旧记录，不产生剧情时间）'};
export const originLabels={anna:'你提出的',import:'导入的候选',model:'Claude 在聊天中提出'};
const stateLabels={candidate:'待确认',confirmed:'当前',superseded:'曾经为真',revised:'已被作者修订（不作为“曾经”）',retracted:'你撤回的',rejected:'已拒绝'};

// One line for a knowledge or promise record, as User reads it.
export function claimSummary(v){
 if(!v)return mt('未记录');
 if(v.type==='promise')return mt(promiseLabels[v.value]||v.value)+(v.counterpartName&&v.value==='active'?mt('（对{name}）',{name:v.counterpartName}):'')+(v.detail?'：'+v.detail:'');
 const via=v.via==='told'?mt('被{name}告知',{name:v.counterpartName||mt('某人')}):v.via==='heard'?mt('从{name}那里听说',{name:v.counterpartName||mt('某人')}):mt(viaLabels[v.via]||'');
 return mt(awarenessLabels[v.value]||v.value)+(v.value==='misbelieves'?'：'+v.detail:'')+(via?'（'+via+'）':'');
}
export function learnedSummary(v){
 const l=v?.learned||{},scene=v?.learnedScene?'「'+v.learnedScene+'」':mt('所选片段'),action=mt(v?.type==='promise'?'答应':'获知');
 if(l.lost)return mt('{action}位置的原文已失效',{action});
 return l.mode==='at'?mt('{action}：在{scene}附近{author}',{action,scene,author:l.author?mt('（你选的位置）'):''}):l.mode==='before'?mt('{action}：早于{scene}',{action,scene}):l.mode==='after'?mt('{action}：晚于{scene}',{action,scene}):mt('{action}位置未知',{action});
}
export const recordedSummary=v=>v?.recordedScene?mt('记录于「{name}」附近',{name:v.recordedScene}):mt('没有引用原文');
export const reviewNote=v=>mt(v?.reviewReason==='secret_changed'?'秘密的内容改过了，待复核':'来源已变化，待复核');
// What a confirmation sends besides the candidate: the confirmed record shown
// next to it, so a page that showed an older state cannot overwrite a newer one.
export const seenCurrent=v=>v?{id:v.id,revision:v.revision}:null;

export function paintKnowledge({root,snapshot,post,reload,button:rawButton,dialog,field,el:rawEl,focusCard}){
 const el=(tag,cls,text)=>{const n=rawEl(tag,cls,typeof text==='function'?undefined:text);if(typeof text==='function')memoryText(n,text);return n;};
 const button=(label,fn,parent)=>{const b=rawButton(typeof label==='function'?label():label,fn,parent);if(typeof label==='function')memoryText(b,label);return b;};
 const data=snapshot.knowledge||{people:[],queue:[],secrets:[],participants:[]},people=data.people||[];
 const mutate=async payload=>{const r=await post(payload);await reload();return r;};
 const select=(parent,label,options,value)=>{const wrap=el('label','memory-field',()=>mt(label)),s=el('select','name-field');for(const [k,v,content] of options){const o=el('option','',content?v:()=>mt(v));o.value=k;s.append(o);}if(value!==undefined)s.value=value;wrap.append(s);parent.append(wrap);return s;};
 const personOptions=(blank)=>[...(blank?[['',blank]]:[]),...people.map(p=>[p.id,p.name,true])];
 const quotes=(box,evidence)=>{for(const e of evidence||[]){const q=el('blockquote','',e.quote);box.append(q);if(e.valid===false)box.append(el('p','memory-alert',()=>mt("这段原文已经修改或删除")));}};
 const heading=text=>root.append(el('h3','',text));
 root.append(el('p','settings-help',()=>mt("这里记录哪些事是秘密、谁知道、谁答应过保密。Claude 或导入提出的每一项变化都先放在“待确认”，你确认后才会影响角色；没有记录的人物按“未知”处理，不等于他不知道。没有人物的身份卡，就不能在这里选他。")));
 if(data.needsReview)root.append(el('p','memory-alert',()=>mt("{p0} 项已确认的记录引用的原文已经修改或删除，或者秘密的内容改过了，暂时按未知处理，等你复核（撤回，或另记一条）。",{p0:data.needsReview})));
 const tools=el('div','memory-controls');root.append(tools);
 button(()=>mt("＋ 标记秘密"),()=>secretPicker(),tools);button(()=>mt("＋ 关联人物"),()=>personEditor(),tools);

 // Pending: secrets, knowledge and promise candidates, imported participation.
 heading(()=>mt("待确认{p0}",{p0:data.queue.length?' · '+data.queue.length:''}));
 if(!data.queue.length)root.append(el('p','memory-empty',()=>mt("没有等你确认的事项。")));
 for(const q of data.queue){
  const box=el('article','memory-card');box.dataset.id=q.id;
  if(q.kind==='secret'){
   box.append(el('p','memory-tag',()=>mt("待确认 · 秘密 · {p0}",{p0:mt(originLabels[q.origin])||q.origin})),el('h3','',q.cardTitle));quotes(box,q.evidence);
   const actions=el('div','memory-controls');button(()=>mt("确认是秘密"),()=>mutate({action:'knowledge-secret-decide',id:q.id,revision:q.revision,decision:'confirm'}),actions);
   button(()=>mt("拒绝"),()=>mutate({action:'knowledge-secret-decide',id:q.id,revision:q.revision,decision:'reject'}),actions);button(()=>mt("查看记忆卡"),()=>focusCard(q.cardId),actions);box.append(actions);
  }else if(q.kind==='person'){
   box.append(el('p','memory-tag',()=>mt("待确认 · 参与人物 · {p0}",{p0:mt(originLabels[q.origin])||q.origin})),el('h3','',()=>q.name+' · '+mt(roleLabels[q.role])+(q.role==='heard'?mt("（从{p0}那里）",{p0:q.heardFromName}):'')),el('p','settings-help',()=>mt("记忆卡：{p0}",{p0:q.cardTitle})));quotes(box,q.evidence);
   const actions=el('div','memory-controls');const ok=button(()=>mt("确认"),()=>mutate({action:'knowledge-person-decide',id:q.id,revision:q.revision,decision:'confirm'}),actions);ok.disabled=!q.valid;
   button(()=>mt("拒绝"),()=>mutate({action:'knowledge-person-decide',id:q.id,revision:q.revision,decision:'reject'}),actions);box.append(actions);
  }else{
   box.append(el('p','memory-tag',()=>mt("待确认 · {p0} · {p1} · {p2}",{p0:q.type==='promise'?mt("保密承诺"):mt("认知"),p1:mt(originLabels[q.origin])||q.origin,p2:mt(changeLabels[q.change])})),
    el('h3','',()=>q.name+'：'+claimSummary(q)),el('p','settings-help',()=>mt("秘密：{p0}{p1}",{p0:q.cardTitle,p1:q.secretState==='candidate'?mt("（这张卡还没确认为秘密，请先确认上面的秘密）"):''})),
    el('p','settings-help',()=>mt("现在已确认的是：{p0}{p1}",{p0:q.current?claimSummary(q.current)+(q.current.needsReview?'（'+reviewNote(q.current)+'）':''):mt("未记录"),p1:q.baseChanged?mt("。提出之后状态已经变了，请再核对一次。"):''})),
    el('p','settings-help',()=>[learnedSummary(q),recordedSummary(q),mt("可信度：{p0}",{p0:mt(confidenceLabels[q.confidence])||q.confidence})].join(' · ')));
   quotes(box,q.evidence);if(q.note)box.append(el('p','settings-help',()=>mt("说明：{p0}",{p0:q.note})));
   const actions=el('div','memory-controls');const ok=button(()=>mt("确认"),()=>mutate({action:'knowledge-claim-decide',id:q.id,revision:q.revision,decision:'confirm',current:seenCurrent(q.current)}),actions);ok.disabled=!q.valid||q.secretState!=='confirmed'||q.secretChanged;
   button(()=>mt("拒绝"),()=>mutate({action:'knowledge-claim-decide',id:q.id,revision:q.revision,decision:'reject'}),actions);box.append(actions);
   if(!q.valid)box.append(el('p','memory-alert',()=>mt("引用的原文已失效，不能确认。")));
   if(q.secretChanged)box.append(el('p','memory-alert',()=>mt("秘密卡的内容在提出之后改过了，不能确认；可以拒绝，再按新的内容记录。")));
  }
  root.append(box);
 }

 // Secrets with each person's current state and history.
 heading(()=>mt("秘密"));
 const marked=data.secrets.filter(s=>s.state!=='candidate');
 if(!marked.length)root.append(el('p','memory-empty',()=>mt("还没有确认过的秘密。")));
 for(const s of marked){
  const box=el('article','memory-card');box.dataset.id=s.cardId;
  box.append(el('p','memory-tag',()=>s.state==='withdrawn'?mt("秘密标记已撤回"):s.effective?mt("秘密 · 生效中"):mt("秘密卡已不再生效")),el('h3','',s.cardTitle));
  if(!s.people.length)box.append(el('p','settings-help',()=>mt("还没有任何人物的记录：所有人都按未知处理。")));
  for(const p of s.people){
   const row=el('div','memory-knowledge-person'),k=p.knowledge.current,pr=p.promise.current;
   row.append(el('p','',()=>p.name+'：'+(k?claimSummary(k)+(k.needsReview?mt("（{p0}：按未知处理）",{p0:reviewNote(k)}):''):mt("未记录"))+(pr?'｜'+claimSummary(pr)+(pr.needsReview?'（'+reviewNote(pr)+'）':''):'')));
   const past=[...p.knowledge.history,...p.promise.history],audit=[...p.knowledge.audit,...p.promise.audit];
   if(past.length||audit.length){const d=el('details');d.append(el('summary','',()=>mt("历史与审计")));
    for(const v of past)d.append(el('p','settings-help',()=>mt(stateLabels[v.state])+' · '+claimSummary(v)+' · '+learnedSummary(v)));
    for(const v of audit)d.append(el('p','settings-help',()=>(mt(stateLabels[v.state])||v.state)+' · '+claimSummary(v)));row.append(d);}
   const actions=el('div','memory-controls');
   button(()=>mt("记录变化"),()=>claimEditor(s,{entityId:p.entityId}),actions);
   for(const cur of [k,pr].filter(Boolean)){
    button(()=>mt("作者修订{p0}",{p0:cur.type==='promise'?mt("承诺"):''}),()=>claimEditor(s,{entityId:p.entityId,type:cur.type,revise:cur}),actions);
    button(()=>mt("撤回{p0}",{p0:cur.type==='promise'?mt("承诺"):mt("这条")}),async()=>{if(confirm(mt("撤回这条已确认的记录？它会被视为没有记录过；如果之前有“曾经为真”的状态，那一条会重新成为当前状态。")))await mutate({action:'knowledge-claim-decide',id:cur.id,revision:cur.revision,decision:'retract'});},actions);
   }
   row.append(actions);box.append(row);
  }
  const actions=el('div','memory-controls');
  if(s.state==='confirmed')button(()=>mt("为某人记录"),()=>claimEditor(s,{}),actions);
  button(()=>s.state==='withdrawn'?mt("恢复秘密标记"):mt("撤回秘密标记"),async()=>{if(s.state==='withdrawn'||confirm(mt("撤回后，这个秘密不再提供认知约束；已有记录会保留。")))await mutate({action:'knowledge-secret-decide',id:s.id,revision:s.revision,decision:s.state==='withdrawn'?'restore':'withdraw'});},actions);
  button(()=>mt("查看记忆卡"),()=>focusCard(s.cardId),actions);box.append(actions);root.append(box);
 }

 // Participation roles (not knowledge: they never change who knows what).
 heading(()=>mt("参与人物"));
 const links=(data.participants||[]).filter(r=>r.state==='active');
 if(!links.length)root.append(el('p','memory-empty',()=>mt("还没有关联人物。一张卡可以关联多位人物，并写明各自的参与方式。")));
 for(const [cardId,rows] of Map.groupBy?Map.groupBy(links,r=>r.cardId):links.reduce((m,r)=>m.set(r.cardId,[...(m.get(r.cardId)||[]),r]),new Map())){
  const box=el('article','memory-card');box.append(el('h3','',rows[0].cardTitle));
  for(const r of rows){const line=el('div','memory-controls');line.append(el('span','',()=>r.name+' · '+mt(roleLabels[r.role])+(r.role==='heard'?mt("（从{p0}那里）",{p0:r.heardFromName}):'')+(r.effective?'':mt(" · 来源已变化，暂不使用"))));
   button(()=>mt("撤销"),()=>mutate({action:'knowledge-person-decide',id:r.id,revision:r.revision,decision:'revoke'}),line);box.append(line);}
  const actions=el('div','memory-controls');button(()=>mt("＋ 关联人物"),()=>personEditor(cardId),actions);button(()=>mt("查看记忆卡"),()=>focusCard(cardId),actions);box.append(actions);root.append(box);
 }

 // Dialogs.
 function cardSearch(content,onPick){
  const find=el('input','memory-search');find.type='search';memoryAttr(find,'placeholder',()=>mt("按标题或内容找一张记忆卡"));memoryAttr(find,'aria-label',()=>mt("查找记忆卡"));
  const list=el('div','memory-anchor-choices'),chosen=el('p','memory-anchor-selected',()=>mt("还没有选择记忆卡"));content.append(find,chosen,list);
  const paint=()=>{const q=find.value.trim().toLowerCase();list.replaceChildren();
   for(const c of snapshot.cards.filter(c=>c.status==='active'&&c.fact_key!=='story.current_scene'&&(!q||(c.title+' '+c.body).toLowerCase().includes(q))).slice(0,30))
    button(c.title,()=>{onPick(c);memoryText(chosen,()=>mt("已选择：{p0}",{p0:c.title}));},list);};
  find.oninput=paint;paint();
 }
 function secretPicker(){
  const {d,content,actions}=dialog(()=>mt("标记秘密"));let card=null;const error=el('p','memory-alert');
  content.append(el('p','settings-help',()=>mt("选一张记忆卡，它的内容就是这个秘密。标记后，你可以为相关人物记录谁知道、谁答应过保密。")));cardSearch(content,c=>card=c);content.append(error);
  const save=async confirmNow=>{try{if(!card)throw Error('请先选择一张记忆卡。');const r=await post({action:'knowledge-secret-propose',cardId:card.id});
   if(confirmNow&&r.result?.state==='candidate')await post({action:'knowledge-secret-decide',id:r.result.id,revision:r.result.revision,decision:'confirm'});await reload();d.close();}catch(e){memoryText(error,()=>mt(e.message));}};
  button(()=>mt("标为秘密并确认"),()=>save(true),actions);button(()=>mt("只提为候选"),()=>save(false),actions);
 }
 function personEditor(cardId){
  const {d,content,actions}=dialog(()=>mt("关联人物"));let card=snapshot.cards.find(c=>c.id===cardId)||null;const error=el('p','memory-alert');
  content.append(el('p','settings-help',()=>mt("写明这位人物和这件事的关系。参与或在场不等于理解了其中的秘密；“听说”要写从谁那里听说。")));
  if(card)content.append(el('p','memory-anchor-selected',()=>mt("记忆卡：{p0}",{p0:card.title})));else cardSearch(content,c=>card=c);
  const who=select(content,'人物',personOptions()),role=select(content,'参与方式',Object.entries(roleLabels)),from=select(content,'从谁那里听说',personOptions('（不是听说）'));content.append(error);
  button(()=>mt("保存"),async()=>{try{if(!card)throw Error('请先选择一张记忆卡。');await mutate({action:'knowledge-person-set',cardId:card.id,entityId:who.value,role:role.value,heardFrom:role.value==='heard'?from.value:undefined});d.close();}catch(e){memoryText(error,()=>mt(e.message));}},actions);
 }
 function claimEditor(secret,{entityId,type='knowledge',revise=null}){
  const {d,content,actions}=dialog(()=>revise?mt("作者修订"):mt("记录认知或保密承诺"));const error=el('p','memory-alert');
  content.append(el('p','settings-help',()=>revise?mt("作者修订会替换当前这条记录，旧记录不会作为“曾经为真”出现，也不产生剧情时间。"):mt("剧情里真的发生了变化，就选“剧情演进”；角色在故事里更正了之前的误会，选“故事内更正”。")),el('p','memory-anchor-selected',()=>mt("秘密：{p0}",{p0:secret.cardTitle})));
  const kind=select(content,'记录类型',[['knowledge','认知'],['promise','保密承诺']],revise?.type||type);kind.disabled=Boolean(revise);
  const who=select(content,'人物',personOptions(),revise?.entityId||entityId);who.disabled=Boolean(revise);
  const value=select(content,'状态',[]),detail=field(content,()=>mt("误信的内容 / 承诺的内容"),revise?.detail||''),via=select(content,'获知方式',[['','（不适用）'],...Object.entries(viaLabels)],revise?.via||''),other=select(content,'告知的人 / 听说的来源 / 承诺的对象',personOptions('（无）'),revise?.counterpart||'');
  detail.maxLength=300;
  const fill=()=>{const list=Object.entries(kind.value==='promise'?promiseLabels:awarenessLabels),keep=value.value;value.replaceChildren(...list.map(([k,v])=>{const o=el('option','',()=>mt(v));o.value=k;return o;}));value.value=list.some(([k])=>k===keep)?keep:revise?.value||list[0][0];via.disabled=kind.value==='promise';};
  kind.onchange=fill;fill();
  const groups=(snapshot.timeline?.groups||[]).filter(g=>g.anchor_source);
  const mode=select(content,'获知（或答应）的位置',[['unknown','未知'],['at','在所选片段附近'],['before','早于所选片段'],['after','晚于所选片段']],revise?.learned?.mode&&!revise.learned.lost?revise.learned.mode:'unknown');
  const scene=select(content,'剧情片段（按剧情先后）',[['','（未选择）'],...groups.map((g,i)=>[g.anchor_source,(i+1)+' · '+g.title,true])],revise?.learned?.source||'');
  const change=select(content,'变化类型',revise?[['author_revision',changeLabels.author_revision]]:[['story',changeLabels.story],['in_story_correction',changeLabels.in_story_correction]]);
  content.append(error);
  const current=()=>{const p=secret.people.find(p=>p.entityId===who.value);return p?.[kind.value]?.current||null;};
  const payload=()=>({action:'knowledge-claim-propose',secretId:secret.id,type:kind.value,entityId:who.value,value:value.value,detail:detail.value.trim()||undefined,
   via:kind.value==='knowledge'&&via.value?via.value:undefined,counterpart:other.value||undefined,confidence:'author',change:change.value,base:current()?.id??null,
   learned:mode.value==='unknown'?{mode:'unknown'}:{mode:mode.value,source:scene.value||undefined}});
  const save=async confirmNow=>{try{if(mode.value!=='unknown'&&!scene.value)throw Error('请选一个剧情片段，或把位置设为“未知”。');const r=await post(payload());
   if(confirmNow&&r.result?.state==='candidate')await post({action:'knowledge-claim-decide',id:r.result.id,revision:r.result.revision,decision:'confirm',current:seenCurrent(current())});await reload();d.close();}
   catch(e){memoryText(error,()=>mt(e.message));await reload().catch(()=>{});}};
  button(()=>mt("保存并确认"),()=>save(true),actions);button(()=>mt("只存为候选"),()=>save(false),actions);
 }
}
