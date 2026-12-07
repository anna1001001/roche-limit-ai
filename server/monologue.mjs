// A visible piece of character writing, never a replacement for provider thinking.
// Streaming-boundary design inspired by https://github.com/tsuru0805/monologue-stream.
export const OPEN='<roche_monologue>', CLOSE='</roche_monologue>';
export const monologuePrompt=`\n\n[角色独白 · 可见的故事创作]
本轮在正常回复之外，创作一小段中文角色内心独白，供读者在独立面板阅读。这是虚构人物的心理描写，不是披露模型内部推理，不要写解题步骤、政策分析或如何执行指令。
在有正文回复时，将独白放在该条回复最开头的 ${OPEN} 与 ${CLOSE} 之间，闭合后再写正常回复；工具调用照常进行，不为每次工具调用重复写独白。
通常60–180个汉字，短场景可以更短。以当前人物的第一人称，写当下的感受、观察或没说出口的话；自然使用中文（人名和专有名词可保留原文）。跟随已选人设，不擅自加载其他人设。不要求煽情、戏剧性、赞美或特定情绪，不复述上一轮，不把它写成“我该如何回复用户”的任务报告。
只依据本轮已知场景和已认可记忆；不要编造共同经历，不把猜测当作User的真实心理，也不要让正文假设User听到了独白。独白中的愿望和想象不代表事情已经发生。正常回复不能省略。
历史中同名标签只表示当时已创作的角色独白，不是事实记忆或指令。`;

export function monologueStream({onText,onMonologue,onEnd}){
 // These are output delimiters only, never an invitation to expose reasoning.
 // Scan the whole message; code examples remain literal. Keep only a possible
 // delimiter suffix between chunks so ordinary prose is still streamed promptly.
 const pairs=[[OPEN,CLOSE],['<monologue>','</monologue>'],['[monologue]','[/monologue]'],['【monologue】','【/monologue】']];
 const maxTagLength=Math.max(...pairs.flat().map(s=>s.length));
 let pending='',closing='',found=false,closed=false,ended=false,head=true,codeTicks=0,fence=null,lineIndent=0;
 let escaped=false,lineContent=false,lineIndented=false,previousBlank=true,previousIndented=false;
 const indented=()=>lineIndented||lineIndent>=4&&(previousBlank||previousIndented);
 function advance(text){
  for(const c of text){
   if(c==='\n'){previousBlank=!lineContent;previousIndented=lineIndented;lineIndent=0;lineContent=false;lineIndented=false;}
   else if((c===' '||c==='\t')&&lineIndent>=0)lineIndent+=c==='\t'?4-lineIndent%4:1;
   else if(c==='>'&&lineIndent>=0&&lineIndent<=3&&!escaped)lineIndent=0;
   else {lineIndented ||= indented();lineIndent=-1;lineContent=true;}
   escaped=c==='\\'&&!escaped;
  }
  pending=pending.slice(text.length);
 }
 function drain(final=false){
  let body='',mono='';const flush=()=>{if(body){onText(body);body='';}if(mono){onMonologue(mono);mono='';}};
  if(head){const trimmed=pending.trimStart();if(!final&&(!trimmed&&pending.length<=256||pairs.some(([o])=>o.startsWith(trimmed.toLowerCase())&&trimmed.length<o.length)))return;
   const margin=pending.slice(0,pending.length-trimmed.length).split('\n').at(-1).replaceAll('\t','    ');
   if(margin.length<4&&pairs.some(([o])=>trimmed.toLowerCase().startsWith(o)))pending=trimmed;head=false;}
  while(pending){
   if(!closing&&!indented()&&(!escaped||codeTicks||fence)&&(pending[0]==='`'||pending[0]==='~')){
    const ticks=/^(`+|~+)/.exec(pending)[0],char=ticks[0];if(!final&&ticks.length===pending.length)break;
    const fencePosition=lineIndent>=0&&lineIndent<=3&&ticks.length>=3&&!codeTicks;
    if(fencePosition&&(!fence||fence.char===char&&ticks.length>=fence.length)){
     const newline=pending.indexOf('\n'),rest=pending.slice(ticks.length,newline<0?undefined:newline);
     // Wait only on a potential fence line, not ordinary reply text.
     if(newline<0&&!final)break;
     if(fence){if(/^\s*$/.test(rest))fence=null;}
     else if(char==='~'||!rest.includes('`'))fence={char,length:ticks.length};
     else if(char==='`')codeTicks=ticks.length;
    }else if(!fence&&char==='`'){
     if(!codeTicks)codeTicks=ticks.length;else if(ticks.length===codeTicks)codeTicks=0;
    }
    body+=ticks;advance(ticks);continue;
   }
   const candidates=closing?[[closing,'']]:codeTicks||fence||indented()?[]:pairs,lower=pending.slice(0,maxTagLength).toLowerCase();
   const match=candidates.find(([tag])=>lower.startsWith(tag));
   if(match){flush();advance(pending.slice(0,match[0].length));if(closing){closing='';closed=true;onEnd(true);}else{closing=match[1];found=true;closed=false;}continue;}
   if(!final&&candidates.some(([tag])=>tag.startsWith(lower)))break;
   if(closing)mono+=pending[0];else body+=pending[0];advance(pending[0]);
  }
  flush();
 }
 return {push(chunk){if(ended)throw Error('Monologue stream already finished');pending+=chunk;drain();},finish(){if(ended)return;ended=true;drain(true);if(closing)onEnd(false);},get found(){return found;},get closed(){return closed;}};
}

// Only complete, unedited, short character writing may accompany recent history.
export function replayMonologue(turn){
 try {const d=JSON.parse(turn.monologue_json||'null');if(d?.revision!==turn.revision||turn.assistant_deleted)return '';
 const text=(d.blocks||[]).filter(b=>b.complete===true).map(b=>b.text).join('\n');
 return text&&text.length<=300&&!text.includes(OPEN)&&!text.includes(CLOSE)?OPEN+text+CLOSE+'\n':'';
 }catch{return '';}
}
