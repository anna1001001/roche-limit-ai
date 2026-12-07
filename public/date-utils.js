import {t} from './i18n.js';
import './i18n-space.js';
export function dateRange(from,to) {
  const valid=s=>typeof s==='string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
  if(!valid(from)||!valid(to)||to<from) throw new Error(t('请选择有效的起止日期。'));
  const count=(Date.parse(to)-Date.parse(from))/86400000+1;
  if(count>93)throw new Error(t('一次最多添加 93 天。'));
  return Array.from({length:count},(_,i)=>new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10));
}
export function anniversaryLabel(entry,today) {
  const diff=Math.round((Date.parse(today)-Date.parse(entry.date))/86400000);
  if(diff<0)return t('还有 {count} 天',{count:-diff});
  if(!entry.annual)return diff===0?t('就是今天 💗'):t('已经 {count} 天',{count:diff});
  const y=Number(today.slice(0,4)),suffix=entry.date.slice(5);
  const occurrence=year=>suffix==='02-29' && new Date(Date.UTC(year,1,29)).getUTCMonth()!==1 ? `${year}-02-28` : `${year}-${suffix}`;
  let next=occurrence(y);if(next<today)next=occurrence(y+1);
  const days=Math.round((Date.parse(next)-Date.parse(today))/86400000);
  return days===0?t('今天是纪念日 💗'):t('还有 {count} 天',{count:days});
}
