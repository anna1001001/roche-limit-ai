export const BREAK='<|message_break|>';
// The transport token is reserved: it is never user-facing assistant prose.
export function plainReply(text='',pending=false){
 let source=String(text).replace(/`?<\|message_break\|>`?/g,'\n\n');
 for(let n=BREAK.length-1;n>=(pending?1:3);n--)if(source.endsWith(BREAK.slice(0,n))){source=source.slice(0,-n);break;}
 return source;
}
// Preserve fenced code; accept only standalone separators. Cap without dropping text.
export function splitReply(text,pending=false){
  let source=String(text||'');
  if(pending){const line=source.slice(source.lastIndexOf('\n')+1);if(line.trim()&&BREAK.startsWith(line.trim()))source=source.slice(0,source.length-line.length);}
  const parts=[];let chunk=[],fence=null;
  for(const line of source.split('\n')){
    const match=line.trim().match(/^(`{3,}|~{3,})/);
    if(match){if(!fence)fence=match[1];else if(match[1][0]===fence[0]&&match[1].length>=fence.length)fence=null;}
    if(!fence&&line.includes(BREAK)){
      const segments=line.split(/`?<\|message_break\|>`?/g);
      segments.forEach((segment,i)=>{chunk.push(segment);if(i<segments.length-1){if(chunk.join('\n').trim())parts.push(chunk.join('\n').trim());chunk=[];}});
    }else chunk.push(plainReply(line));
  }
  if(!pending&&chunk.join('\n').trim())parts.push(chunk.join('\n').trim());
  if(parts.length>10)return [...parts.slice(0,9),parts.slice(9).join('\n\n')];
  return parts;
}
export const naturalRule=`消息呈现规则：自然连发。一次回复自行分成 1–10 条自然的聊天消息，一条能说完就只发一条；十条是上限而非目标。像日常即时聊天那样先接住对方这句话，按自然表达、补充和停顿分条，有长有短。不机械按句号切，不凑数、复述或每轮总结，不必每次结尾提问。保持自然社交的在场感，但不假称自己是真人、不编造现实动作或用户的新回复，不与自己对话。完整代码、表格和引用不要拆开。两条之间独立一行输出 <|message_break|>，首尾不加标记，无空条，不解释标记。所有条目在同一次生成中输出，不为分条调用工具，不等待虚构的用户回应。本规则仅优先决定分条格式；身份、语气、亲密程度和措辞继续遵循基础及选中的相处设定，记忆和工具权限不变。`;
