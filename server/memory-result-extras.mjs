import {ChatError} from './anthropic.mjs';
function exactQuote(source,quote){
 if(typeof quote!=='string'||!quote.trim()||quote.length>1800)return null;
 if(source.includes(quote))return quote;
 const compact=[],positions=[];for(let i=0;i<source.length;i++)if(!/\s/u.test(source[i])){compact.push(source[i]);positions.push(i);}
 const needle=[...quote].filter(c=>!/\s/u.test(c)).join('');if(!needle)return null;
 const start=compact.join('').indexOf(needle);return start<0?null:source.slice(positions[start],positions[start+needle.length-1]+1);
}
function appendPlotThreads(store,conversation,proposals,sourceMap,payloadSources,referenced,origin,deliveryRejected=0){
  if(proposals===undefined||!store.plotThreads)return;
  try{
   if(deliveryRejected)store.logActivity('plot_threads_append','partial',`拒收 ${deliveryRejected} 项无效清单交付；未追加模型调用，Memory 独立处理。`,conversation);
   if(!Array.isArray(proposals)||proposals.length>6)throw new ChatError('待填坑候选格式或数量无效。');
   const resolved=[],invalid=[];
   for(const [index,proposal] of proposals.entries())try{
    const p=structuredClone(proposal);if(!p||!Array.isArray(p.evidence))throw new ChatError('待填坑缺少原文证据。');
    for(const e of p.evidence){
     const source=sourceMap.get(e.source);if(!source)throw new ChatError('待填坑引用不属于本批来源。');
     if(referenced){const span=payloadSources.find(s=>s.id===e.source)?.spans?.find(s=>s.id===e.quote_id);if(!span)throw new ChatError('待填坑引用了不存在的原文片段。');e.quote=span.text;delete e.quote_id;}
     const quote=exactQuote(source.body,e.quote);if(!quote)throw new ChatError('待填坑逐字引文与原文不符。');e.source=source.id;e.quote=quote;
    }
    if(p.anchor_source)p.anchor_source=sourceMap.get(p.anchor_source)?.id||p.anchor_source;
    resolved.push(p);
   }catch(error){invalid.push({index});}
   const result=store.plotThreads.appendProposals(conversation,resolved,{allowedSources:[...sourceMap.values()].map(s=>s.id),origin});
   store.logActivity('plot_threads_append',result.rejected.length||invalid.length?'partial':'success',`独立清单追加 ${result.added.length} 项，重复 ${result.duplicates.length} 项，拒收 ${result.rejected.length+invalid.length} 项；Memory 已单独保存。`,conversation);
   return result;
  }catch(error){store.logActivity('plot_threads_append','failed','独立清单未追加；Memory 已保存，原有勾选不受影响。',conversation);return {error:true};}
 }

export function restoreMemoryExtras(store,p){
 const extra=p.extra;if(!extra)return;
 appendPlotThreads(store,p.conversation,extra.proposals,new Map(extra.sourceMap),extra.payloadSources,extra.referenced,extra.origin,extra.deliveryRejected);
 if(extra.statisticSources?.length)try{store.statistics.finish(p.conversation,extra.statisticSources,extra.behaviors);}catch(error){store.statistics.failed(p.conversation,error.message);store.logActivity('statistics_curate','failed','记忆已写入；统计单独待重试。',p.conversation);}
}
