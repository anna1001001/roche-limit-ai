import {readFileSync} from 'node:fs';
const flag=new URL('../data/checks/viewport-diagnostics-enabled.json',import.meta.url);
const enabledByFlag=()=>{try{const until=JSON.parse(readFileSync(flag,'utf8')).until;return Number.isFinite(until)&&until>Date.now()&&until-Date.now()<=7200000;}catch{return false;}};
const numbers='t iw ih sw sh aw ah dpr sx sy dw dh vw vh ox oy px py scale angle htmlScroll bodyScroll safeTop safeBottom safeLeft safeRight messageTop messageHeight messageExtent focusIndex'.split(' ');
const rectangles='app chat wx home composer input body fixed focusRect'.split(' ');
const events=new Set(['boot','focusin','focusout','resize','vvresize','vvscroll','scroll','pointerup','settled','poll','visibility','message-scroll','pagehide','pageshow','click']);
const categories=new Set(['chat','wechat','home','other','none']);
const finite=n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=1e8;
export function createViewportDiagnostics({enabled=enabledByFlag,limit=2000}={}){
 const records=[];
 return {
  status:()=>({enabled:Boolean(enabled()),version:'reading-probe-3',durationMs:120000}),
  add(input){if(!enabled()||!input||typeof input.session!=='string'||!/^[a-zA-Z0-9-]{8,40}$/.test(input.session)||!Array.isArray(input.records))return 0;let added=0;
   for(const row of input.records.slice(0,16)){if(!row||!events.has(row.event))continue;const clean={session:input.session,receivedAt:Date.now(),event:row.event};
    for(const key of numbers)if(finite(row[key]))clean[key]=Math.round(row[key]*100)/100;
    for(const key of rectangles)if(Array.isArray(row[key])&&row[key].length===4&&row[key].every(finite))clean[key]=row[key].map(n=>Math.round(n*100)/100);
    for(const key of ['focus','page'])if(categories.has(row[key]))clean[key]=row[key];
    if(Array.isArray(row.hits))clean.hits=row.hits.slice(0,5).map(x=>categories.has(x)?x:'other');
    for(const key of ['standalone','coarse','ios','webkit','wxHidden','chatHidden','hidden','clipboardAvailable'])if(typeof row[key]==='boolean')clean[key]=row[key];
    for(const key of ['appMatrix','wxMatrix'])if(Array.isArray(row[key])&&[6,16].includes(row[key].length)&&row[key].every(finite))clean[key]=row[key];
    if(['input','textarea','button','body','other'].includes(row.focusKind))clean.focusKind=row.focusKind;
    records.push(clean);added++;
   }if(records.length>limit)records.splice(0,records.length-limit);return added;
  },
  snapshot:()=>({version:'reading-probe-3',enabled:Boolean(enabled()),records:records.map(r=>({...r}))})
 };
}
