import {ChatError} from './anthropic.mjs';

export function validStory(store,conversation){return typeof conversation==='string'&&conversation.length>0&&!['all','unassigned'].includes(conversation)&&store.hasConversation(conversation);}
export function storyArtifactScope(store,data,conversation){return validStory(store,conversation)&&data.sourceConversation===conversation;}
export function artifactBrowseScope(store,scope='all'){
 if(scope==='all'||scope==='unassigned'||validStory(store,scope))return scope;
 throw new ChatError('请选择仍然存在的故事。');
}
// User browsing may include legacy content. Model access must use storyArtifactScope instead.
export function filterArtifactEntries(store,kind,scope='all'){
 const selected=artifactBrowseScope(store,scope);
 return store.entries(kind).filter(e=>selected==='all'||(selected==='unassigned'?!e.data.sourceConversation:e.data.sourceConversation===selected));
}
export function personaSettings(store,settings,conversation){const persona=conversation?store.conversationPersona(conversation):{modeId:null,modeRevision:0,deepThinking:false,naturalChat:false},slot=(settings.modeSlots||store.preferences().modeSlots).find(s=>s.id===persona.modeId&&s.prompt.trim());return {...settings,modeRevision:persona.modeRevision||0,characterMonologue:persona.characterMonologue===true,deepThinking:persona.deepThinking,naturalChat:persona.naturalChat,characterId:'original',calendarAccess:true,activeMode:slot?{...slot}:null};}
export function inScope(data,settings,kind){return !data.characterId || data.characterId==='original' || (kind==='memory' && data.characterId==='shared');}
