// Current-commitment hint (spec 6.3; stage1 render policy r1). One line per
// active plan or standing agreement, generated from confirmed records so the
// model never re-summarises them. Pending review, needs-check, completed,
// cancelled and ended commitments are never listed (R06).
export const commitmentContentLimit=160;
const oneLine=text=>String(text||'').replace(/\s+/gu,' ').trim();
const due=r=>JSON.parse(r.time_json||'{}').due_date||'';
export const commitmentTitle='当前生效的承诺（来自已确认记录）：只在与场景相关时自然体现，不催办，不每轮复述；已完成、已取消、待核实的不在此列';

export function activeCommitments(db,c){
 return db.prepare(`SELECT c.id,c.kind,c.title,c.body,c.revision,m.activity,m.priority,m.plan_status,m.effective_text,m.time_json,m.updated_at AS lifecycle_updated
 FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id
 WHERE c.conversation=? AND c.status='active'
 AND ((c.kind='plan' AND m.plan_status IN ('pending','in_progress')) OR (c.kind='agreement' AND m.agreement_status='active'))
 AND NOT EXISTS(SELECT 1 FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=c.id AND (s.valid=0 OR s.conversation<>c.conversation))`).all(c);
}
// The current version of a plan wins over its original wording.
const content=r=>oneLine(r.effective_text||r.body);
const label=r=>r.kind==='agreement'?'约定·持续':r.plan_status==='in_progress'?'计划·进行中':'计划·待进行';
// Never truncate: a cut line can lose a negation or a condition (R08). Too
// long for one line → a lookup key only; no tool accepts IDs, so the trace
// carries them instead.
export function commitmentLine(r,form='line'){
 if(form==='recall-only')return `[${label(r)}] 内容较长，需要时用 recall_memory 查询「${oneLine(r.title).slice(0,40)}」，以查询结果为准`;
 return `[${label(r)}] ${content(r)}${due(r)?`｜剧情日期 ${due(r)}`:''}`;
}
const overflowLine=n=>`另有 ${n} 项生效承诺未列出，需要时用 recall_memory 查询`;

// delivered: IDs already in this turn's context as full cards (not repeated).
// relevant: this turn's retrieval order. cost(item) must match context().
export function commitmentHint(rows,{delivered=new Set(),relevant=[],budget,cost}){
 const rank=new Map(relevant.map((id,i)=>[id,i])),cards=rows.filter(r=>delivered.has(r.id)).map(r=>r.id);
 const kindRank=r=>r.kind==='plan'?(r.plan_status==='in_progress'?0:r.priority?1:2):3;
 // Spec 6.3 order: User's pinned, relevant to this turn, upcoming by story date; cold last.
 const queue=rows.filter(r=>!delivered.has(r.id)).sort((a,b)=>(a.activity==='cold')-(b.activity==='cold')||(b.activity==='pinned')-(a.activity==='pinned')
  ||(rank.get(a.id)??1e9)-(rank.get(b.id)??1e9)||(!due(a))-(!due(b))||due(a).localeCompare(due(b))||kindRank(a)-kindRank(b)
  ||String(b.lifecycle_updated).localeCompare(String(a.lifecycle_updated))||a.id.localeCompare(b.id));
 const item=lines=>({id:'commitments',kind:'context',fact_key:'story.commitments',title:commitmentTitle,body:lines.join('\n')});
 const fits=lines=>cost(item(lines))<=budget;
 const lines=[],shown=[];let overflow=0;
 for(const [i,r] of queue.entries()){
  // Keep room for the "N more" line whenever anything is still waiting.
  const rest=queue.length-i-1,tail=rest?[overflowLine(rest)]:[];
  const form=['line','recall-only'].filter(f=>f!=='line'||content(r).length<=commitmentContentLimit).find(f=>fits([...lines,commitmentLine(r,f),...tail]));
  if(!form){overflow=queue.length-i;break;}
  lines.push(commitmentLine(r,form));shown.push({id:r.id,revision:r.revision,form});
 }
 if(overflow)lines.push(overflowLine(overflow));
 const trace={total:rows.length,cards,lines:shown,overflow};
 return {item:lines.length&&fits(lines)?item(lines):null,trace};
}
