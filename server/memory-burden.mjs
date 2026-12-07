// How much the memory queues ask of User (docs/memory-stage3-design.md §6, spec 7.3):
// per ISO week, the decisions she made in 待处理 and the time she spent there.
// Local bookkeeping only; never part of a prompt, never sent anywhere.
import {ChatError} from './anthropic.mjs';
const fail=message=>{throw new ChatError(message);};

export const burdenKinds=['review','forgot','duplicates','conflicts','groupSuggestions'];
// ISO week in local time, e.g. 2026-W43.
export function isoWeek(date=new Date()){
 const t=new Date(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate())),day=t.getUTCDay()||7;t.setUTCDate(t.getUTCDate()+4-day);
 const y=t.getUTCFullYear();return y+'-W'+String(Math.ceil(((t-Date.UTC(y,0,1))/864e5+1)/7)).padStart(2,'0');
}
// Which queue a memory action is a decision in; null when it is not one. Approving or
// withdrawing a card counts only when the card was waiting in 待确认.
export function burdenKind(action,{wasReview=false}={}){
 if(['approve','archive','delete'].includes(action))return wasReview?'review':null;
 return {'merge-decide':'duplicates','merge-undo':'duplicates','conflict-decide':'conflicts','group-decide':'groupSuggestions','feedback-update':'forgot'}[action]??null;
}

export function createMemoryBurden(db,{now=()=>new Date()}={}){
 db.exec(`CREATE TABLE IF NOT EXISTS memory_review_burden(week TEXT NOT NULL,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,decisions INTEGER NOT NULL DEFAULT 0,seconds INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(week,conversation,kind))`);
 const add=(c,kind,decisions,seconds)=>db.prepare(`INSERT INTO memory_review_burden VALUES (?,?,?,?,?)
  ON CONFLICT(week,conversation,kind) DO UPDATE SET decisions=decisions+excluded.decisions,seconds=seconds+excluded.seconds`).run(isoWeek(now()),c,kind,decisions,seconds);
 return {
  decision(c,kind){if(burdenKinds.includes(kind))add(c,kind,1,0);},
  // Time is sent by the page in small pieces while User is active on a queue view.
  time(c,{kind,seconds}={}){
   if(!burdenKinds.includes(kind))fail('未知的待处理分类。');
   const s=Math.round(Number(seconds));if(!Number.isFinite(s)||s<1||s>120)fail('用时无效。');
   add(c,kind,0,s);return {recorded:s};
  },
  // The last few weeks across all stories, newest first, with this week always present.
  weeks(limit=8){
   const rows=db.prepare('SELECT week,kind,sum(decisions) decisions,sum(seconds) seconds FROM memory_review_burden GROUP BY week,kind ORDER BY week DESC').all();
   const byWeek=new Map([[isoWeek(now()),{week:isoWeek(now()),decisions:0,seconds:0,kinds:{}}]]);
   for(const r of rows){if(!byWeek.has(r.week))byWeek.set(r.week,{week:r.week,decisions:0,seconds:0,kinds:{}});const w=byWeek.get(r.week);w.decisions+=r.decisions;w.seconds+=r.seconds;w.kinds[r.kind]={decisions:r.decisions,seconds:r.seconds};}
   return [...byWeek.values()].sort((a,b)=>b.week.localeCompare(a.week)).slice(0,limit);
  },
 };
}
