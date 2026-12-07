import {alwaysThinking,requiredThinking} from './model-capabilities.mjs';
import {apiOutputSchema,validateOutputSchema} from './structured-output.mjs';
export class ChatError extends Error {}
export function memoryOutputLimitError(maxTokens){
  const error=new ChatError('记忆整理达到输出上限，结果不完整，未保存；原文或选区仍保留，可重试。');
  error.code='MEMORY_OUTPUT_LIMIT';error.stopReason='max_tokens';error.maxTokens=maxTokens;return error;
}

// Anthropic's API requires a max_tokens field. Use the provider-sized ceiling instead
// of imposing Roche's former 2K/6K/8K reply limits. Subscription chat does not use
// this value and remains governed only by Claude's own service limits.
export async function streamReply({ apiKey, model, messages, system, tools, tool_choice, purpose='chat', automaticCache = true, systemCacheTtl = '5m', thinking, output_config, max_tokens = alwaysThinking(model)?128000:64000, onThinking = () => {}, onMessageStart = () => {}, onToolEvent = () => {}, onUsage = () => {}, onDelta = () => {}, signal, request = fetch, endpoint = 'https://api.anthropic.com/v1/messages' }) {
  // Background memory requests also pass here; preserve their JSON schema and cap.
  if(alwaysThinking(model)){
    const required=requiredThinking(model);
    thinking={...required.thinking,...(thinking?.display?{display:thinking.display}:{})};
    output_config={...required.output_config,...output_config};
  }
  const originalSchema=endpoint.startsWith('https://api.anthropic.com/')&&output_config?.format?.type==='json_schema'?output_config.format.schema:null;
  if(originalSchema)output_config={...output_config,format:{...output_config.format,schema:apiOutputSchema(originalSchema)}};
  const response = await request(endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens, ...(thinking?{thinking}:{}), ...(output_config?{output_config}:{}), stream: true, ...(automaticCache?{cache_control:{type:'ephemeral'}}:{}),messages, ...(system ? { system:typeof system==='string'?[{type:'text',text:system,cache_control:{type:'ephemeral',ttl:systemCacheTtl}}]:system } : {}), ...(tools?.length ? { tools,...(tool_choice?{tool_choice}:{}) } : {}) }),
  });
  if (!response.ok) {
    const errors = {
      400: '请求未被接受，请检查模型配置及账户余额。',
      401: '连接凭据无效，请检查本地配置。',
      403: '当前账户没有访问权限。',
      404: '当前模型不可用，请检查模型配置。',
      429: '请求过于频繁或额度不足，请稍后重试。',
      529: 'Claude 暂时繁忙，请稍后重试。',
    };
    // Classify schema rejection without exposing or persisting provider text,
    // which can contain request data. Other error messages stay unchanged.
    let schemaRejected=false;
    if(response.status===400&&originalSchema){const detail=await response.json().catch(()=>null);schemaRejected=/output_config\.format(?:\.schema)?/i.test(detail?.error?.message||'');}
    else await response.body?.cancel();
    const message=schemaRejected?'记忆结构化输出格式未被官方 API 接受；原文保留，需修正格式兼容。':endpoint.startsWith('https://api.apipod.ai/')&&response.status===503?`APIPod 的 ${model} 通道目前没有可用上游；没有改走其他渠道。`:errors[response.status] || 'Claude 服务暂时不可用，请稍后重试。';
    const error=new ChatError(message);error.notBilled=true;throw error;
  }
  let buffer = '', reply = '', stopped = false, reason = null, actualModel = model;
  let usage = {}; const blocks = new Map();
  const decoder = new TextDecoder();
  function mergeUsage(value){usage={...usage,...value,...(value.server_tool_use?{server_tool_use:{...usage.server_tool_use,...value.server_tool_use}}:{})};onUsage(usage,actualModel);}
  function consume(frame) {
    const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    const event = JSON.parse(data);
    if (event.type === 'error') throw new ChatError('回复途中遇到服务错误，请重试。');
    if (event.type === 'message_start') { onMessageStart();actualModel = event.message.model; if (event.message.usage) mergeUsage(event.message.usage); }
    if (event.type === 'content_block_start') {blocks.set(event.index,{ ...event.content_block, _json:'' });if(event.content_block.type==='thinking'&&event.content_block.thinking)onThinking(event.content_block.thinking);}
    if(event.type==='content_block_stop'){const b=blocks.get(event.index);if(b?.type==='server_tool_use')onToolEvent({name:b.name,outcome:'started'});if(/_tool_result$/.test(b?.type||''))onToolEvent({name:b.type.replace('_tool_result',''),outcome:b.content?.type?.endsWith('_error')?'failed':'success'});}
    if(event.type==='content_block_delta'&&event.delta.type==='citations_delta'){const b=blocks.get(event.index);if(b)(b.citations??=[]).push(event.delta.citation);}
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      reply += event.delta.text;
      onDelta(event.delta.text);
      const block = blocks.get(event.index); if (block) block.text = (block.text || '') + event.delta.text;
    }
    if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
      const block = blocks.get(event.index); if (block) block._json += event.delta.partial_json;
    }
    if (event.type === 'content_block_delta' && ['thinking_delta','signature_delta'].includes(event.delta.type)) {
      const block = blocks.get(event.index), key = event.delta.type === 'thinking_delta' ? 'thinking' : 'signature';
      if (block) block[key] = (block[key] || '') + (event.delta[key] || '');
      if(key==='thinking'&&event.delta.thinking)onThinking(event.delta.thinking);
    }
    if (event.type === 'message_delta') { reason = event.delta.stop_reason ?? reason; if (event.usage) mergeUsage(event.usage); }
    if (event.type === 'message_stop') stopped = true;
  }
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      consume(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) consume(buffer);
  // Reject a truncated memory response before parsing an incomplete tool JSON.
  // Chat can still preserve its received text through its existing path.
  if(purpose.startsWith('memory:')&&reason==='max_tokens')throw memoryOutputLimitError(max_tokens);
  // Preserve provider thinking signatures verbatim for tool continuation; never render them as a readable thought process.
  const content = [...blocks.values()].map(({ _json,...b }) => ['tool_use','server_tool_use'].includes(b.type) ? { ...b,input:_json ? JSON.parse(_json) : b.input } : b);
  if (!stopped || (!reply.trim() && reason!=='pause_turn' && !content.some(b => b.type === 'tool_use'))) throw new ChatError('没有收到完整回复，请重试。');
  if(originalSchema){
    let parsed;try{parsed=JSON.parse(reply);}catch{throw new ChatError('结构化结果不是完整 JSON；未保存，原文保留。');}
    try{validateOutputSchema(parsed,originalSchema);}catch(error){throw new ChatError(error.message+'；未保存，原文保留。');}
  }
  return { text: reply, model: actualModel, reason, content, usage: Object.keys(usage).length ? usage : null };
}

export async function listModels(apiKey) {
  const models = [];
  let after;
  const seen = new Set();
  do {
    const url = new URL('https://api.anthropic.com/v1/models');
    url.searchParams.set('limit', '1000');
    if (after) url.searchParams.set('after_id', after);
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000), headers: {
      'x-api-key': apiKey, 'anthropic-version': '2023-06-01',
    } });
    if (!response.ok) { await response.body?.cancel(); throw new ChatError('暂时无法读取模型列表，请检查连接或稍后重试。'); }
    const page = await response.json();
    for (const item of page.data || []) if (item.id.startsWith('claude-')) models.push({ id: item.id, name: item.display_name || item.id });
    after = page.has_more ? page.last_id : undefined;
    if (after && seen.has(after)) throw new ChatError('模型列表未完整返回，请重试。');
    seen.add(after);
  } while (after);
  return models;
}
