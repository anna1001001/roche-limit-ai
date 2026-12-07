// Batch-local handles keep quotes lossless: the model selects evidence; Roche
// copies it from the original source. No generated text becomes source evidence.
export function referencedMemorySources(sources){
 return sources.map((s,i)=>({id:'s'+(i+1),role:s.role,recordedAt:s.created_at,
  spans:(s.body.match(/[\s\S]{1,500}/gu)||[]).map((text,j)=>({id:'q'+(j+1),text}))}));
}
export function referencedMemorySchema(schema){
 const result=structuredClone(schema);
 result.properties.cards.items.properties.evidence.items={type:'object',additionalProperties:false,required:['source','quote_id'],properties:{source:{type:'string'},quote_id:{type:'string'}}};
 if(result.properties.plan_updates)result.properties.plan_updates.items.properties.evidence.items=structuredClone(result.properties.cards.items.properties.evidence.items);
 return result;
}
export function resolveMemoryEvidence(candidates,payload,sources){
 for(const card of candidates)for(const evidence of card.evidence||[]){
  const index=payload.findIndex(s=>s.id===evidence.source);
  const span=index>=0&&payload[index].spans.find(p=>p.id===evidence.quote_id);
  if(!span)throw new Error('候选引用了不存在的原文片段，来源保留待整理。');
  evidence.source=sources[index].id;evidence.quote=span.text;delete evidence.quote_id;
 }
}
