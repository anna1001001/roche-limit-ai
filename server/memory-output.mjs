import {ChatError,memoryOutputLimitError} from './anthropic.mjs';
import {alwaysThinking} from './model-capabilities.mjs';
import {isGoogleModel} from './google-models.mjs';
import {openaiModels} from './openai.mjs';

const reservesReasoning=model=>alwaysThinking(model)||isGoogleModel(model)||Boolean(openaiModels.find(item=>item.id===model)?.efforts.some(effort=>effort!=='none'));

// Reasoning-capable models share max_tokens between thought and candidate delivery.
export function memoryOutputTokens(model,purpose){
  return reservesReasoning(model)?(purpose==='memory:selection'?8192:32768):(purpose==='memory:selection'?1500:6000);
}

// Larger adaptive thinking/tool delivery budgets also need time to finish.
// Keep an explicit deadline and retain the shorter manual/older-model deadline.
export function memoryRequestTimeout(model,purpose){
  return reservesReasoning(model)&&purpose!=='memory:selection'?600000:220000;
}

const fail=message=>{throw new ChatError(message+'；本批未写入，来源保留待重试。');};
const objectSchema=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const evidenceRefs={type:'string',description:'原文片段编号，用空格分隔，例如 s1:q1 s2:q3；不抄写原文。'};
function evidence(refs,selection=false){
  if(typeof refs!=='string')fail('记忆引用编号格式无效');
  const parts=refs.trim().split(/\s+/),pattern=selection?/^[sc][1-9]\d*:q[1-9]\d*$/:/^s[1-9]\d*:q[1-9]\d*$/;if(!parts.length||parts.length>16||parts.some(p=>!pattern.test(p)))fail('记忆引用编号格式无效');
  return [...new Set(parts)].map(p=>{const [source,quote_id]=p.split(':');return {source,quote_id};});
}
function validate(input,schema){
  if(!input||typeof input!=='object'||Array.isArray(input))fail('结构化记忆参数无效');
  for(const key of schema.required||[])if(!(key in input))fail('结构化记忆缺少字段 '+key);
  for(const [key,value] of Object.entries(input)){
    const rule=schema.properties[key];if(!rule)fail('结构化记忆包含未知字段 '+key);
    if(rule.type==='integer'?!Number.isInteger(value):typeof value!==rule.type)fail('结构化记忆字段类型无效 '+key);
    if(rule.enum&&!rule.enum.includes(value))fail('结构化记忆字段值无效 '+key);
    if(typeof value==='string'&&rule.maxLength&&value.length>rule.maxLength)fail('结构化记忆字段过长 '+key);
    if(typeof value==='number'&&((rule.minimum!==undefined&&value<rule.minimum)||(rule.maximum!==undefined&&value>rule.maximum)))fail('结构化记忆数值超出范围 '+key);
  }
}

// APIPod has returned nested arrays as JSON strings with broken inner quoting.
// Use only scalar tool parameters. All calls are data delivery, never execution.
export async function apiMemoryOutput(options,invoke){
  if(!['memory:curation','memory:statistics','memory:selection'].includes(options.purpose)||options.output_config?.format?.type!=='json_schema')return invoke(options);
  const schema=options.output_config.format.schema,definitions=[],output={cards:[]},names=new Map();
  const sourceAliases=[...new Set((options.memorySourceAliases||[]).filter(id=>typeof id==='string'&&/^[sc][1-9]\d*$/.test(id)))];
  function offer(name,description,key,fields,convert,max){
    const tool={name,description,input_schema:objectSchema(fields),strict:true};definitions.push(tool);names.set(name,{key,tool,convert,max});output[key]=[];
  }
  if(schema.properties.cards.maxItems!==0){
    const fields=structuredClone(schema.properties.cards.items.properties);delete fields.evidence;delete fields.timeline;
    fields.title.maxLength=100;fields.body.maxLength=1800;fields.key.maxLength=120;
    offer('submit_memory_card','提交一张有原文依据的记忆候选，逐条提交，不直接写入。','cards',{
      ...fields,evidence_refs:evidenceRefs,timeline_mode:{type:'string',enum:['source_order','retrospective','unknown']},anchor_source:{type:'string',enum:['',...sourceAliases],description:'只填写本次提供的来源编号，例如s1；不能填写s1:q1、旧记忆ID或原文。未知时留空。'},story_date:{type:'string'},due_date:{type:'string'},
    },({evidence_refs,timeline_mode,anchor_source,story_date,due_date,...card})=>({...card,evidence:evidence(evidence_refs,options.purpose==='memory:selection'),timeline:{mode:timeline_mode,anchor_source,story_date,due_date}}),schema.properties.cards.maxItems||12);
  }
  if(schema.properties.plan_updates){
    const fields=structuredClone(schema.properties.plan_updates.items.properties);delete fields.evidence;
    offer('submit_memory_plan_update','提交一项有原文依据的既有计划更新，不直接修改计划。','plan_updates',{...fields,evidence_refs:evidenceRefs},({evidence_refs,...update})=>({...update,evidence:evidence(evidence_refs)}),6);
  }
  if(schema.properties.behaviors)offer('submit_memory_behavior','提交一项本批来源支持的行为统计候选，不直接计数。','behaviors',structuredClone(schema.properties.behaviors.items.properties),v=>v,100);
  if(schema.properties.plot_threads){
    const fields=structuredClone(schema.properties.plot_threads.items.properties);delete fields.evidence;
    offer('submit_plot_thread','在这一次响应中附带提交一个有本批原文依据的新坑，不另起请求；不读取清单或勾选状态。','plot_threads',{...fields,evidence_refs:evidenceRefs},({evidence_refs,...proposal})=>({...proposal,evidence:evidence(evidence_refs,options.purpose==='memory:selection')}),6);
  }
  const finish={name:'finish_memory_candidates',description:'本批候选全部交付后，调用本工具确认各类累计数量，包含前面应用回执已确认收到的候选；没有候选时填写0。',input_schema:objectSchema({cards:{type:'integer',minimum:schema.properties.cards.minItems||0,maximum:schema.properties.cards.maxItems??12},plan_updates:{type:'integer',minimum:0,maximum:schema.properties.plan_updates?6:0},behaviors:{type:'integer',minimum:0,maximum:schema.properties.behaviors?100:0}}),strict:true};definitions.push(finish);
  const {format,...output_config}=options.output_config;
  const system=options.system+'\n\n交付方式覆盖前述打印 JSON 的要求：不要打印 JSON，不要将数组或对象序列化为字符串。逐条用 submit_memory_card / submit_memory_plan_update / submit_memory_behavior 提交，字段全是直接的字符串、布尔值或整数。evidence_refs 只写 s1:q1 这样的片段编号，多个编号用空格分隔。'+(options.purpose==='memory:selection'?'本次只交付一张卡；c1:q1 这样的上下文编号也可引用，不能交付计划更新或行为统计。':'')+'timeline_mode、anchor_source、story_date、due_date 是平面字段；没有依据的日期留空，非计划的 plan_priority 填 routine。优先在同一条助手回复中并行提交全部候选，并调用 finish_memory_candidates 核对总数。若应用回执要求继续交付，只提交剩余项，不重发已收到的项。没有某类候选，结束数量填0。所有工具仅暂存候选，整批验证后才会写入。';
  const messages=structuredClone(options.messages);let firstResult,plotRejected=0;const seen=new Map(),plotSeen=new Map();
  const plotDelivery=schema.properties.plot_threads?'\n新坑用 submit_plot_thread 在本次响应中附带提交，引用本批来源；可为空。它不纳入 finish_memory_candidates 的 cards/plan_updates/behaviors 数量，不得为补交清单再请求一个交付轮，也不能推测 User 的勾选状态。':'';
  for(let round=0;round<3;round++){
    options.signal?.throwIfAborted();
    let result;
    try{result=await invoke({...options,output_config,tools:definitions,system:system+plotDelivery,messages:structuredClone(messages),memoryDeliveryRound:round});}
    catch(error){if(error.code==='MEMORY_OUTPUT_LIMIT')options.onMemoryDelivery?.({round,reason:'max_tokens',maxTokens:error.maxTokens,complete:false});throw error;}
    firstResult??=result;
    if(result.reason==='max_tokens'){options.onMemoryDelivery?.({round,reason:'max_tokens',maxTokens:options.max_tokens,complete:false});throw memoryOutputLimitError(options.max_tokens);}
    const calls=(result.content||[]).filter(b=>b.type==='tool_use'),ends=calls.filter(c=>c.name===finish.name);
    if(!calls.some(c=>c.name!=='submit_plot_thread')||ends.length>1)fail('记忆候选未完整提交');
    for(const call of calls.filter(c=>c.name!==finish.name)){
      const spec=names.get(call.name);if(!spec)fail('记忆整理调用了未提供的数据工具');
      if(spec.key==='plot_threads'){
        try{
          validate(call.input,spec.tool.input_schema);
          if(plotSeen.has(call.id)){if(plotSeen.get(call.id)!==JSON.stringify(call))throw Error('plot duplicate id');continue;}
          if(output.plot_threads.length>=spec.max)throw Error('plot count limit');
          output.plot_threads.push(spec.convert(call.input));plotSeen.set(call.id,JSON.stringify(call));
        }catch(error){plotRejected++;}
        continue;
      }
      validate(call.input,spec.tool.input_schema);
      if(seen.has(call.id)){if(seen.get(call.id)!==JSON.stringify(call))fail('记忆工具编号重复且内容不同');continue;}
      if(output[spec.key].length>=spec.max)fail('记忆候选数量超出本批限制');output[spec.key].push(spec.convert(call.input));seen.set(call.id,JSON.stringify(call));
    }
    const counts=Object.fromEntries(['cards','plan_updates','behaviors'].map(k=>[k,output[k]?.length||0]));
    if(ends.length)validate(ends[0].input,finish.input_schema);
    options.onMemoryDelivery?.({round,toolCalls:calls.length,completionCalls:ends.length,reason:result.reason||null,receivedCounts:counts,confirmedCounts:ends[0]?.input||null});
    let mismatch='';
    if(ends.length){
      mismatch=Object.keys(counts).filter(key=>ends[0].input[key]!==counts[key]).map(key=>key+' 已收到 '+counts[key]+'，确认 '+ends[0].input[key]).join('；');
      if(!mismatch){
        options.validateOutput?.(output);
        // Extra rounds have separate usage records. The caller owns the first one.
        return {...result,model:firstResult.model,usage:firstResult.usage,text:JSON.stringify(output),...(plotRejected?{plotThreadDeliveryRejected:plotRejected}:{})};
      }
      if(round===2)fail('记忆候选数量与结束确认不一致（'+mismatch+'）');
    }
    messages.push({role:'assistant',content:result.content},{role:'user',content:calls.map(call=>({type:'tool_result',tool_use_id:call.id,content:JSON.stringify({received:call.name!==finish.name,persisted:false,counts,...(call.name===finish.name?{error:'结束数量与累计收到的数量不符：'+mismatch}:{}),next:'counts 是本批累计收到的候选，包含所有前序回复。请提交尚未交付的候选（如有），再用 finish_memory_candidates 确认累计总数；不要重复已收到的候选，不要只确认本轮新交付数量。'})}))});
  }
  fail('记忆候选在3次调用内仍未完整提交');
}
