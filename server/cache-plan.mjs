import {createHash} from 'node:crypto';
export const cacheFingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const cacheStrategy='stable-tools-v5';
export function cacheWriteDurations(usage={}) {
  const write=usage.cache_creation_input_tokens||0,reported=usage.cache_creation||{};
  const hour=reported.ephemeral_1h_input_tokens||0,five=reported.ephemeral_5m_input_tokens||0;
  return {hour,five,unknown:Math.max(0,write-hour-five)};
}

// Cache only immutable history, never the per-request runtime suffix.
// Copy messages so cache markers and runtime data never enter stored history.
export function cachePlan(system,messages,tools,runtime='',ttl='1h',connection='api') {
  const copy=structuredClone(messages);
  const history=copy.slice(0,-1),historyHeadHash=history.length?cacheFingerprint(history[0]):null;
  // Transient prefix hashes allow comparison with the last request's breakpoint.
  // Only the final hash and comparison result are persisted, never prompt text.
  const hash=createHash('sha256'),historyPrefixHashes=history.map(message=>{
    hash.update(JSON.stringify(message)+'\n');return hash.copy().digest('hex');
  });
  const mark=message=>{
    if(typeof message.content==='string')message.content=[{type:'text',text:message.content}];
    const block=message.content?.at(-1);
    if(block&&block.type!=='thinking'&&block.type!=='redacted_thinking')block.cache_control={type:'ephemeral',ttl};
  };
  if(copy.length>1)mark(copy.at(-2));
  if(runtime&&copy.length){
    const last=copy.at(-1);
    if(typeof last.content==='string')last.content=[{type:'text',text:last.content}];
    last.content.push({type:'text',text:'[应用提供的本轮信息，不属于用户正文；不要复述这些标记]\n'+runtime});
  }
  return providerCachePlan({messages:copy,systemCacheTtl:ttl,metadata:{cacheStrategy,cacheTtl:ttl+'-system+'+ttl+'-history',stableHash:cacheFingerprint([tools,system]),historyHeadHash,historyHash:historyPrefixHashes.at(-1)||null,historyPrefixHashes,historyMessages:history.length,systemChars:system.length},automaticCache:false},connection);
}

// Gemini's implicit caching has no client-requested Anthropic TTL. Retain the
// stable-prefix diagnostics, but never describe a 5-minute or 1-hour request.
export function providerCachePlan(plan,connection){
  if(connection!=='google')return plan;
  const copy=structuredClone(plan);
  const clean=blocks=>{if(!Array.isArray(blocks))return;for(const block of blocks){delete block.cache_control;if(block.type==='tool_result')clean(block.content);}};
  clean(copy.system);for(const message of copy.messages||[])clean(message.content);
  delete copy.systemCacheTtl;delete copy.metadata.cacheTtl;
  copy.metadata.cacheMode='implicit';return copy;
}

export function cacheMetrics(usage) {
  if(!usage)return null;
  const input=usage.input_tokens??0,read=usage.cache_read_input_tokens??0,write=usage.cache_creation_input_tokens??0;
  const {hour,five,unknown}=cacheWriteDurations(usage),miss=input+write,total=read+miss;
  const hitRate=total?read/total:null,missRate=total?miss/total:null;
  return {input,read,write,miss,total,hour,five,unknown,hit:hitRate,hitRate,missRate};
}
