// Only remove application-shaped timestamp lines, not normal mentions of time.
const marker=/^\s*\[消息时间(?:\s|：|:)[^\]\r\n]*\]\s*$/u;
export function cleanReply(text=''){return String(text).split(/\r?\n/).filter(line=>!marker.test(line)).join('\n');}
export function cleanTurn(turn){return turn?{...turn,assistant_text:cleanReply(turn.assistant_text)}:turn;}
export function replyStream(emit){
 let line='',passing=false;
 function push(chunk){let output='';const send=s=>output+=s;for(const ch of chunk){
  if(passing){send(ch);if(ch==='\n'){passing=false;line='';}continue;}
  line+=ch;
  if(ch==='\n'){if(!marker.test(line.trimEnd()))send(line);line='';continue;}
  const trimmed=line.trimStart();
  if(trimmed.length&&!'[消息时间'.startsWith(trimmed)&&!trimmed.startsWith('[消息时间')){send(line);line='';passing=true;}
 }if(output)emit(output);}
 return {push,flush(){if(line&&!marker.test(line)&&!line.trimStart().startsWith('[消息时间'))emit(line);line='';passing=false;}};
}
