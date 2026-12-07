import {ChatError} from './anthropic.mjs';
import {contextProfiles,contextProfileKeys} from './context-window.mjs';
export const taskDefaults={monthlyBudget:30,dailyBudget:0,backgroundDailyBudget:0,backgroundDailyCalls:0,enforceBudget:false,eveningWritingEnabled:true,writingConversation:'',writingStartsAt:'',memoryConnection:'follow',memoryModel:'legacy',writingModel:'follow',cacheTtl:'1h',contextWindowOpenai:'balanced',contextWindowGoogle:'balanced',contextWindowApi:'balanced',contextWindowApipod:'balanced',contextWindowSubscription:'balanced'};
export function taskSettings(settings={}){return {...taskDefaults,...settings};}
export function validateWritingSchedule(input){
 if(!input||typeof input!=='object'||Array.isArray(input))throw new ChatError('写作邀请设置无效。');
 const patch={};
 if('enabled' in input){if(typeof input.enabled!=='boolean')throw new ChatError('后台开关值无效。');patch.enabled=input.enabled;}
 if('hours' in input){
  const hours=input.hours;
  if(!Array.isArray(hours)||!hours.length||hours.length>24||hours.some(hour=>!Number.isInteger(hour)||hour<0||hour>23)||new Set(hours).size!==hours.length)throw new ChatError('请选择至少一个有效写作时段。');
  patch.hours=[...hours].sort((a,b)=>a-b);
 }
 return patch;
}
export function taskModel(settings,purpose){
 const choice=purpose==='memory'?settings.memoryModel:settings.writingModel;
 if(!choice||choice==='legacy')return purpose==='memory'&&settings.connection==='subscription'?'claude-sonnet-4-6':settings.model;
 return choice==='follow'?settings.model:choice;
}
export function memoryTarget(settings={}){
 const connection=settings.memoryConnection??'follow';
 if(connection==='follow')return {connection:settings.connection,model:taskModel(settings,'memory')};
 if(connection!=='openai')throw new ChatError('记忆整理连接无效。');
 const model=settings.memoryModel;
 if(typeof model!=='string'||!model.trim()||['follow','legacy'].includes(model))throw new ChatError('请为独立 OpenAI 记忆整理选择明确的模型；不会自动改用聊天连接。');
 return {connection:'openai',model};
}
export function validateTaskSettings(input){
 const patch={};
 if('memoryConnection' in input){if(!['follow','openai'].includes(input.memoryConnection))throw new ChatError('记忆整理连接无效。');patch.memoryConnection=input.memoryConnection;}
 for(const key of ['monthlyBudget','dailyBudget','backgroundDailyBudget','backgroundDailyCalls'])if(key in input){if(typeof input[key]!=='number'||!Number.isFinite(input[key])||input[key]<0||input[key]>100000||(key==='backgroundDailyCalls'&&!Number.isInteger(input[key])))throw new ChatError('预算必须为非负数字，次数必须为整数。');patch[key]=input[key];}
 for(const key of ['enforceBudget','eveningWritingEnabled'])if(key in input){if(typeof input[key]!=='boolean')throw new ChatError('后台开关值无效。');patch[key]=input[key];}
 if('cacheTtl' in input){if(!['5m','1h'].includes(input.cacheTtl))throw new ChatError('缓存时长无效。');patch.cacheTtl=input.cacheTtl;}
 for(const key of Object.values(contextProfileKeys))if(key in input){if(!contextProfiles.includes(input[key]))throw new ChatError('近期原文窗口档位无效。');patch[key]=input[key];}
 if('writingStartsAt' in input){if(typeof input.writingStartsAt!=='string'||(input.writingStartsAt!==''&&(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(input.writingStartsAt)||!Number.isFinite(Date.parse(input.writingStartsAt)))))throw new ChatError('写作开始时间需要包含时区的有效时间。');patch.writingStartsAt=input.writingStartsAt;}
 return patch;
}
