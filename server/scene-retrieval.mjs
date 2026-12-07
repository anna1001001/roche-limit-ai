// These local search hints select existing cards. They are never persisted,
// added to the prompt as new facts, or used by phone/background requests.
export const sceneRetrievalLimits={assistantTail:800,sceneTitle:100,sceneBody:400,auxiliaryTerms:24};
const clean=value=>typeof value==='string'?value.trim():'';
export function sceneRetrievalQuery(user,assistant='',scene=null,entities=null){
 return {kind:'scene-retrieval',user:clean(user),assistant:clean(assistant).slice(-sceneRetrievalLimits.assistantTail),scene:scene?.valid?[
  clean(scene.title).slice(0,sceneRetrievalLimits.sceneTitle),clean(scene.body).slice(0,sceneRetrievalLimits.sceneBody)
 ].filter(Boolean).join(' '):'',...(entities?{entities}:{})};
}
