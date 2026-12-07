// Exact APIPod routes: Lite and direct Google are separate, unselected connections.
export const googleModels=Object.freeze([
 Object.freeze({id:'google/gemini-4-argon',name:'Gemini 4 Argon'}),
 Object.freeze({id:'google/gemini-4-neon',name:'Gemini 4 Neon'}),
]);
const efforts=Object.freeze({
 'google/gemini-4-argon':Object.freeze(['low','medium','high']),
 'google/gemini-4-neon':Object.freeze(['low','medium','high','xhigh']),
});
export function isGoogleModel(model){return Object.hasOwn(efforts,model);}
export function googleEffortLevels(model){
 if(!isGoogleModel(model))throw new Error('Gemini 模型无效。');
 return [...efforts[model]];
}
export function googleDefaultEffort(model){
 googleEffortLevels(model);
 return model==='google/gemini-4-argon'?'medium':'high';
}
export function googleThinkingOptions(model,effort=googleDefaultEffort(model)){
 if(!googleEffortLevels(model).includes(effort))throw new Error('Gemini 思考强度无效。');
 return {thinkingLevel:effort.toUpperCase(),includeThoughts:true};
}
