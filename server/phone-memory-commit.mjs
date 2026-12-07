// Called inside the result receipt transaction. Revalidate every selected line.
export function commitPhoneMemory(store,p){
 const call=store.calls.get(p.id);if(!call||call.trashed||call.conversation!==p.conversation||!store.hasConversation(p.conversation))return {stale:true};
 for(const line of p.lines){const fresh=store.calls.line(line.id);if(!fresh||fresh.call_id!==p.id||fresh.text!==line.text||fresh.status!==line.status||store.calls.saved(line.id))return {stale:true};}
 const cards=[];
 for(const [index,part] of p.parts.entries()){
  const title=p.customTitle?(p.parts.length===1?p.customTitle:p.customTitle.slice(0,85)+'（'+(index+1)+'/'+p.parts.length+'）'):part.title;
  const card=store.memory.put(p.conversation,{kind:part.kind,title,body:part.body+'\n[用户从通话记录确认保存；通话ID：'+p.id+']',key:'phone.'+p.lines[0].id+(index?'.part'+(index+1):''),status:part.status,salience:part.salience});
  store.memory.placePhone(p.conversation,card.id);cards.push(card);
 }
 for(const line of p.lines){const index=p.parts.findIndex(part=>part.lineIds.includes(line.id));store.calls.markSaved(line.id,cards[Math.max(0,index)].id);}
 return {...cards[0],savedCount:cards.length,cardIds:cards.map(c=>c.id),summarized:p.summarized};
}
