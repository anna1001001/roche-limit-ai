import {uploadLimits} from '../public/upload-limits.js';
import {ChatError} from './anthropic.mjs';

export function defaultModes(){return ['亲密','轻松','俏皮','认真','安静'].map((name,i)=>({id:`mode-${i+1}`,name,prompt:'',avatar:'',revision:0}));}
export function validateMode(input){
  if(!input||typeof input.id!=='string'||!/^mode-[1-5]$/.test(input.id)||!Number.isSafeInteger(input.revision)||input.revision<0)throw new ChatError('请选择有效的栏位。');
  if(typeof input.name!=='string'||!input.name.trim()||input.name.trim().length>24)throw new ChatError('名字需要 1–24 个字。');
  if(typeof input.prompt!=='string'||input.prompt.length>8000)throw new ChatError('每栏提示词最多 8000 字。');
  if(input.avatar!==undefined&&(typeof input.avatar!=='string'||input.avatar.length>uploadLimits.avatarChars||(input.avatar&&(!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(input.avatar)||!Buffer.from(input.avatar.split(',')[1],'base64').subarray(0,3).equals(Buffer.from([255,216,255]))))))throw new ChatError('请选择并裁剪有效头像，最多 700 KB。');
  return {...(input.avatar!==undefined?{avatar:input.avatar}:{}),id:input.id,name:input.name.trim(),prompt:input.prompt.trim(),revision:input.revision};
}
export function conversationMode(store,conversation){
  const persona=store.conversationPersona(conversation),slot=store.preferences().modeSlots.find(s=>s.id===persona.modeId&&s.prompt.trim());
  return {modeAvatar:slot?.avatar||'',characterMonologue:persona.characterMonologue===true,deepThinking:persona.deepThinking,naturalChat:persona.naturalChat,modeId:slot?.id||null,modeName:slot?.name||'日常',revision:persona.modeRevision,slotRevision:slot?.revision??null};
}
export function modeChoices(store,conversation){return {conversation,...conversationMode(store,conversation),slots:store.preferences().modeSlots.map(({id,name,prompt,revision,avatar})=>({id,name,avatar:avatar||'',configured:Boolean(prompt.trim()),revision}))};}
