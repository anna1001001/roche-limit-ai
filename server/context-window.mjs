// Local text estimates select recent history without another provider request.
// They are NOT Anthropic token counts, multimodal counts, or billing figures.
import {alwaysThinking} from './model-capabilities.mjs';

export const contextEstimateVersion='local-text-v1';
export const contextProfileKeys={openai:'contextWindowOpenai',google:'contextWindowGoogle',api:'contextWindowApi',apipod:'contextWindowApipod',subscription:'contextWindowSubscription'};
export const contextProfiles=['legacy','balanced','extended'];
export function estimateTextTokens(value=''){
  let ascii=0,other=0;
  for(const character of String(value)){
    const code=character.codePointAt(0);
    if(code<128)ascii++;else other+=code>0xffff?4:2;
  }
  return Math.ceil(ascii/3)+other;
}
export function estimateMessageText(messages){
  let textTokens=0,characters=0,images=0,documents=0;
  for(const message of messages){
    textTokens+=8;
    for(const block of typeof message.content==='string'?[{type:'text',text:message.content}]:message.content||[]){
      if(block.type==='text'){characters+=(block.text||'').length;textTokens+=estimateTextTokens(block.text||'');}
      else if(block.type==='image')images++;
      else if(block.type==='document'){
        // UTF-8 text files travel as document blocks, not ordinary text blocks.
        if(block.source?.type==='text'){
          const text=(block.title||'')+'\n'+(block.source.data||'');
          characters+=text.length;textTokens+=estimateTextTokens(text)+8;
        }else documents++;
      }
    }
  }
  return {textTokens,characters,images,documents};
}
export function contextPolicy(settings={}, {purpose='chat'}={}){
  const connection=settings.connection||'api',requested=settings[contextProfileKeys[connection]]||'balanced';
  const profile=purpose==='chat'&&contextProfiles.includes(requested)?requested:'legacy';
  // Keep older/unknown model headroom for Persona, memory, tools and output.
  // This remains a recent-TEXT budget, never a guarantee of full request size.
  const largeModel=alwaysThinking(settings.model);
  const limits=profile==='legacy'?{unit:'characters',target:24000,maximum:36000,rebuildTurns:60,maxTurns:80}:
    connection==='openai'&&settings.model==='gpt-4o'?{unit:'textTokens',target:48000,maximum:64000,rebuildTurns:300,maxTurns:400}:
    profile==='extended'&&largeModel?{unit:'textTokens',target:100000,maximum:150000,rebuildTurns:600,maxTurns:800}:
    largeModel?{unit:'textTokens',target:80000,maximum:120000,rebuildTurns:400,maxTurns:600}:
    {unit:'textTokens',target:64000,maximum:96000,rebuildTurns:400,maxTurns:600};
  const policy={profile,requested,connection,...limits,attachmentBytes:8000000,estimator:contextEstimateVersion};
  return {...policy,signature:JSON.stringify([contextEstimateVersion,connection,profile,limits,Boolean(settings.timestamps)])};
}
const total=(current,rows,key)=>(current[key]||0)+rows.reduce((n,row)=>n+(row.cost[key]||0),0);
export function selectContextWindow({recent,currentCost,saved,boundary=0,policy,currentSeq}){
  const key=policy.unit;
  let selected=saved&&saved.boundary===boundary&&saved.anchor<currentSeq?recent.filter(row=>row.seq>=saved.anchor).reverse():[];
  let reason=!saved?'initial':saved.boundary!==boundary?'boundary_changed':saved.policy!==policy.signature?'policy_changed':
    !selected.length||selected[0].seq!==saved.anchor?'anchor_missing':
    selected.length>policy.maxTurns?'turn_limit':
    total(currentCost,selected,key)>policy.maximum?'text_budget':
    total(currentCost,selected,'attachmentBytes')>policy.attachmentBytes?'attachment_budget':null;
  if(reason){
    selected=[];let size=currentCost[key],bytes=currentCost.attachmentBytes;
    for(const row of recent){
      if(size+row.cost[key]>policy.target||bytes+row.cost.attachmentBytes>policy.attachmentBytes||selected.length>=policy.rebuildTurns)break;
      selected.unshift(row);size+=row.cost[key];bytes+=row.cost.attachmentBytes;
    }
  }
  return {selected,metadata:{contextProfile:policy.profile,contextRequestedProfile:policy.requested,contextEstimate:contextEstimateVersion,
    contextBudgetUnit:key,contextTarget:policy.target,contextMaximum:policy.maximum,contextHistoryTurns:selected.length,
    contextTextTokens:total(currentCost,selected,'textTokens'),contextCharacters:total(currentCost,selected,'characters'),
    contextImages:total(currentCost,selected,'images'),contextDocuments:total(currentCost,selected,'documents'),
    contextAttachmentBytes:total(currentCost,selected,'attachmentBytes'),contextRebuilt:Boolean(reason),contextRebuildReason:reason,
    contextCurrentOverBudget:currentCost[key]>policy.maximum||currentCost.attachmentBytes>policy.attachmentBytes}};
}
