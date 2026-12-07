// Batch extraction without losing sources. Manual requests bypass the schedule.
export function shouldCurate({status,sources,manual=false,lastStarted=0,now=Date.now()}) {
 if(manual)return true;
 const latest=status.runs?.[0];
 const last=Math.max(lastStarted,Date.parse(latest?.updated_at||'')||0);
 // New messages must not repeatedly trigger a failing background connection.
 const delay=latest?.state==='failed'?30*60_000:10*60_000;
 if(last&&now-last<delay)return false;
 if(status.imports?.some(i=>i.status==='queued'))return true;
 const newest=Date.parse(status.pendingNewestAt||sources.at(-1)?.created_at||'');
 const oldest=Date.parse(sources[0]?.created_at||'');
 return sources.length>=8||sources.reduce((n,s)=>n+s.body.length,0)>=10_000
  ||now-newest>=10*60_000||now-oldest>=30*60_000;
}
