import {ChatError} from './anthropic.mjs';

// Reconcile only authoritative text for the same message/block. Never treat
// thinking as answer text, append a conflicting answer, or make another call.
export function createSubscriptionStream({onDelta,onThinking,onMessageStart,now=Date.now}){
 const started=now(),messages=new Map(),snapshots=new Set();let current,total='',error=null;
 const stats={messageStarts:0,messageStops:0,textDeltas:0,thinkingDeltas:0,assistantSnapshots:0,textChars:0,thinkingChars:0,recoveredChars:0,resultReceived:false,stopReason:null,firstTextMs:null,lastTextMs:null,lastThinkingMs:null,lastEventMs:null,lastEventKind:null,conflicts:0};
 const at=()=>Math.max(0,now()-started);
 function conflict(){stats.conflicts++;error ||= new ChatError('订阅完整回复与流式片段不一致，已保留收到的内容；未自动重新生成。');throw error;}
 function begin(id){
  if(current?.id===id)return current;
  if(messages.has(id))return messages.get(id);
  current={id,blocks:new Map(),active:null,lastClosed:null,text:'',streamed:false};messages.set(id,current);stats.messageStarts++;onMessageStart();return current;
 }
 function message(id){return id?begin(id):current||begin('local-message');}
 function append(m,text,recovered=false){if(!text)return;if(m!==current)conflict();m.text+=text;total+=text;stats.textChars+=text.length;if(recovered)stats.recoveredChars+=text.length;stats.firstTextMs??=at();stats.lastTextMs=at();onDelta(text);}
 function block(m,index,type='text'){
  let b=m.blocks.get(index);if(b&&b.type!==type)conflict();
  if(!b){b={type,text:''};m.blocks.set(index,b);}return b;
 }
 function completeBlock(m,index,text,recovered=false){
  const b=block(m,index);if(!text.startsWith(b.text))conflict();const suffix=text.slice(b.text.length);
  if(suffix&&[...m.blocks].some(([i,v])=>i>index&&v.type==='text'&&v.text))conflict();
  append(m,suffix,recovered);b.text=text;
 }
 function think(text){if(!text)return;stats.thinkingChars+=text.length;stats.lastThinkingMs=at();onThinking(text);}
 function observe(e){
  if(e.parent_tool_use_id)return;
  stats.lastEventMs=at();stats.lastEventKind='other';
  if(e.type==='result'){stats.resultReceived=true;stats.lastEventKind='result';return;}
  if(error)return;
  if(e.type==='stream_event'){
   const ev=e.event||{};stats.lastEventKind='message';
   if(ev.type==='message_start'){const m=message(ev.message?.id||'stream-'+stats.messageStarts);m.streamed=true;return;}
   if(ev.type==='message_stop'){stats.messageStops++;return;}
   if(ev.type==='message_delta'){const reason=ev.delta?.stop_reason;if(['end_turn','max_tokens','tool_use','pause_turn','stop_sequence','refusal'].includes(reason))stats.stopReason=reason;return;}
   if(ev.type==='content_block_stop'){if(current){current.lastClosed=ev.index;if(current.active===ev.index)current.active=null;}return;}
   if(ev.type==='content_block_start'){
    const m=message(),type=ev.content_block?.type,index=ev.index;if(!Number.isInteger(index))return;
    m.active=index;block(m,index,type);
    if(type==='text'){stats.lastEventKind='text';completeBlock(m,index,ev.content_block.text||'');}
    else if(type==='thinking'){stats.lastEventKind='thinking';think(ev.content_block.thinking||'');}
    else stats.lastEventKind='tool';return;
   }
   if(ev.type==='content_block_delta'){
    const d=ev.delta||{};if(d.type==='text_delta'){
     stats.lastEventKind='text';stats.textDeltas++;const m=message(),index=Number.isInteger(ev.index)?ev.index:0;
     completeBlock(m,index,block(m,index).text+(d.text||''));
    }else if(d.type==='thinking_delta'){stats.lastEventKind='thinking';stats.thinkingDeltas++;think(d.thinking||'');}
    else stats.lastEventKind='tool';return;
   }
  }
  if(e.type==='assistant'&&e.message){
   stats.lastEventKind='assistant';stats.assistantSnapshots++;
   if(e.uuid&&snapshots.has(e.uuid))return;if(e.uuid)snapshots.add(e.uuid);
   const contents=e.message.content||[],texts=contents.filter(b=>b.type==='text');if(!texts.length)return;
   const m=message(e.message.id);
   if(contents.length>1){contents.forEach((b,i)=>{if(b.type==='text')completeBlock(m,i,b.text||'',true);});return;}
   let index=m.active??m.lastClosed;
   if(index===null||m.blocks.get(index)?.type!=='text'){
    const candidates=[...m.blocks].filter(([,b])=>b.type==='text');
    if(m.streamed&&candidates.length){
     const matching=candidates.filter(([,b])=>(texts[0].text||'').startsWith(b.text));
     if(matching.length===1)index=matching[0][0];else if(candidates.length===1)index=candidates[0][0];else conflict();
    }else index=m.blocks.size?Math.max(...m.blocks.keys())+1:0;
   }
   completeBlock(m,index,texts[0].text||'',true);
  }
 }
 return {observe,finish(result){
  if(error)throw error;
  const text=typeof result?.result==='string'?result.result:'';if(!text)return total;
  if(!current)message();
  if(text===current.text||total.endsWith(text))return total;
  // Some CLI versions return the complete invocation rather than the last turn.
  // Check the more specific prefix first: the current message may still be empty.
  if(text.startsWith(total)){append(current,text.slice(total.length),true);return total;}
  if(text.startsWith(current.text)){append(current,text.slice(current.text.length),true);return total;}
  conflict();
 },get text(){return total;},get error(){return error;},snapshot(){return {...stats,silenceMs:stats.lastEventMs===null?at():at()-stats.lastEventMs};}};
}
