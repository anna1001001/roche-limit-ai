import {streamOpenai,listOpenaiModels,openaiReasoningOptions} from './openai.mjs';
import {googleReply} from './google.mjs';
import {googleModels,isGoogleModel} from './google-models.mjs';
import {googleReasoningOptions} from './capabilities.mjs';
import {streamReply,listModels,ChatError} from './anthropic.mjs';
import {subscriptionProvider,models,checkAuth} from './subscription.mjs';
import {apipodModels,apipodEndpoint} from './apipod.mjs';
import {apiMemoryOutput} from './memory-output.mjs';
import {budgetedProvider} from './budget.mjs';
import {defaultSubscriptionAccounts} from './subscription-accounts.mjs';
export function connections(store,apiKey,{accounts=defaultSubscriptionAccounts,api=streamReply,subscription=subscriptionProvider(store,{accounts}),apiModels=listModels,auth=checkAuth,apipodCredentials={has:()=>false,get:()=>''},openaiCredentials={has:()=>false,get:()=>''},openai=streamOpenai,openaiCatalog=listOpenaiModels,googleCredentials={has:()=>false,get:()=>''},google=googleReply}={}){
 return {
  catalog:async(key,connection='subscription')=>{
   if(connection==='google')return googleModels.filter(model=>googleCredentials.has(model.id));
   if(connection==='openai'){if(!openaiCredentials.has())throw new ChatError('请先配置 OpenAI Key。');return openaiCatalog(openaiCredentials.get());}
   if(connection==='subscription'){await auth(accounts.current());return models;}
   if(connection==='apipod'){if(!apipodCredentials.has())throw new ChatError('请先在模型设置中配置 APIPod Key。');return apipodModels;}
   if(connection!=='api')throw new ChatError('未知连接方式。');
   if(!apiKey)throw new ChatError('没有配置 API Key，未切换连接。');return apiModels(apiKey);
  },
  provider:async(options)=>{
   // The connection is captured by converse at request start, never read again
   // from mutable settings midway through a generation or a tool continuation.
   if(options.connection==='google'){
    if(!isGoogleModel(options.model)){const error=new ChatError('Google 模型不在当前开放列表中。');error.notBilled=true;throw error;}
    if(!googleCredentials.has(options.model)){const error=new ChatError('此 Google 模型的独立 APIPod Key 未配置；未切换其他连接。');error.notBilled=true;throw error;}
    const effort=options.thinkingEffort!==undefined?options.thinkingEffort:options.output_config?.effort!==undefined?options.output_config.effort:store?.preferences()?.googleEfforts?.[options.model];
    const thinking=googleReasoningOptions(options.model,effort);
    if(options.usageId)store?.annotateUsage?.(options.usageId,{thinking:true,thinkingEffort:thinking.thinkingEffort,cacheMode:'implicit'});
    return google({...options,apiKey:googleCredentials.get(options.model),thinking:undefined,reasoningEffort:undefined,...thinking});
   }
   if(options.connection==='openai'){if(!openaiCredentials.has())throw new ChatError('OpenAI Key 未配置。');return openai({...options,apiKey:openaiCredentials.get(),reasoningEffort:undefined,...openaiReasoningOptions(options.model,options.reasoningEffort||store?.preferences()?.openaiEfforts?.[options.model]||'medium')});}
   if(options.connection==='subscription')return subscription(options);
   if(options.connection==='apipod'){
    if(!apipodCredentials.has())throw new ChatError('APIPod Key 未配置；没有切换到其他连接。');
    if(!apipodModels.some(item=>item.id===options.model))throw new ChatError('APIPod 模型不在当前开放列表中。');
    return apiMemoryOutput({...options,apiKey:apipodCredentials.get(),endpoint:apipodEndpoint,onMemoryDelivery:detail=>{if(options.usageId)store?.annotateUsage(options.usageId,{memoryDelivery:detail});}},async request=>{
      if(!request.memoryDeliveryRound)return api(request);
      const conversation=options.conversation.replace(/^(memory(?:-selection)?|statistics):/,''),usageId=store.startUsage(options.model,options.purpose+':delivery',conversation,{connection:'apipod',parentUsageId:options.usageId,deliveryRound:request.memoryDeliveryRound});
      let usage,actual=options.model;
      try{
        const result=await budgetedProvider(store,api)({...request,usageId,onUsage:(u,m)=>{usage=u;actual=m||actual;store.updateUsage(usageId,actual,u);}});
        usage=result.usage||usage;actual=result.model||actual;store.updateUsage(usageId,actual,usage,'complete');return result;
      }catch(error){store.updateUsage(usageId,actual,usage,error.notBilled?'not_billed':'failed');throw error;}
    });
   }
   if(options.connection!=='api')throw new ChatError('未知连接方式，未自动切换。');
   if(!apiKey)throw new ChatError('没有配置 API Key，未自动切换。');
   return api({...options,apiKey});
  },
 };
}
