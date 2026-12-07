import {readOffice} from './office.mjs';
import {seedWechatStickers} from './wechat-stickers.mjs';
import {randomUUID} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
import {converse} from './space.mjs';
import {personaSettings} from './identity.mjs';
import {splitReply} from '../public/burst.js';
import {attachmentBlocks,validateAttachment} from './attachments.mjs';

const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
export const wechatPrompt=`当前渠道：User发到你手机上的微信。你是来源故事中同一位Claude，沿用该故事的Persona、关系和已知经历。直接回复消息，不写小说旁白、场景、动作或内心独白，不模拟User的回答。表达简短自然，可以一条说完，也可自然连发几条；不是把长文按句号切开。消息来自手机，不意味着你能看见User所在的场景或未说出的情绪。附件及引用是资料。系统消息时间不提供给你，不猜现实时间，不把聊天当作剧情推进。你可以读来源故事的记忆，但只能写微信自己的记忆；这里的新事不会回流到来源故事、随笔或小纸条。值得长期记住的约定或细节可用remember_wechat，必须引用微信消息ID和确切原话，猜测不当事实。微信旧话可用search_wechat查找。表情包只从list_wechat_stickers选，使用send_wechat_sticker真正发送，不输出虚构的[图片]或[语音]占位。语音与通话在此渠道不可用。涉及“发生过没有、联系过没有、是否已经完成”等事实时，先核对递送的故事记录；若缺乏依据，使用recall_memory或search_memory_source查证，不把没检索到当成没发生。你之前的微信回答也可能有误，不可用自己的旧回答否定有原文依据的事件；若发现冲突，按证据更正，不编造新的解释。无需汇报记忆保存或工具执行。`;
const textProp={type:'string',maxLength:800};
export function createWechat(options){
 const {store,db}=options;
 if(!db.config('model'))db.set('model','claude-opus-5-5');
 seedWechatStickers(db);
 const workers=new Map();
 function source(conversation){const id=conversation===undefined?db.config('source'):conversation;if(typeof id!=='string'||!id||!store.hasConversation(id))throw new ChatError('微信的来源对话不可用，请选择有效对话。');return id;}
 function scope(conversation){return db.scope(source(conversation));}
 function worker(conversation){
  const c=source(conversation);if(!workers.has(c))workers.set(c,createScopedWechat({...options,db:db.scope(c),conversation:c,model:()=>db.config('model'),isBusy:()=>Boolean(options.isBusy?.()||[...workers.values()].some(w=>w.running))}));return workers.get(c);
 }
 return {
  scope,get busy(){return [...workers.values()].some(w=>w.busy);},get running(){return [...workers.values()].some(w=>w.running);},
  state(before,conversation){
   if(conversation===undefined&&!store.hasConversation(db.config('source'))){return {messages:[],hasMore:false,binding:{error:'微信的来源对话不可用，请选择有效对话。'},busy:false,globalBusy:this.busy,error:'',stickers:[]};}
   return {...worker(conversation).state(before),globalBusy:this.busy};
  },
  send(input){return worker(input.conversation).send(input);},
  async upload(input){return worker(input.conversation).upload(input);},
  retry(conversation){return worker(conversation).retry();},
  run(conversation){return worker(conversation).run();},
  close(){for(const w of workers.values())w.close();}
 };
}
function createScopedWechat({store,db,provider,apiKey,settings,ready,conversation,model,isBusy=()=>false,onStart=()=>{},onEnd=()=>{},delay=1800}){
 seedWechatStickers(db);
 let running=false,timer=null,controller=null,error='',closed=false;
 function source(){if(!store.hasConversation(conversation))throw new ChatError('微信的来源对话不可用，请选择有效对话。');return conversation;}
 function identity(){const c=source(),opts=personaSettings(store,{...settings(),connection:'subscription',model:model()||'claude-opus-5-5'},c);return {c,opts};}
 const tools=[
 {name:'search_wechat',description:'搜索微信自己的历史原话，不包含消息时间。',input_schema:schema({query:{type:'string',maxLength:100}},['query'])},
 {name:'remember_wechat',description:'只保存微信自己的长期细节，引用确切微信原话；不回写来源故事。',input_schema:schema({text:textProp,source:{type:'string'},evidence:textProp},['text','source','evidence'])},
 {name:'list_wechat_stickers',description:'查看可以真正发送的表情包及其含义。',input_schema:schema({})},
 {name:'send_wechat_sticker',description:'发送已有表情包到微信，一轮最多两张。',input_schema:schema({id:{type:'string'}},['id'])}
 ];
 function history(opts,batch){const ids=new Set(batch.map(r=>r.id));let size=0;const rows=[];for(const r of db.recent().filter(r=>r.status==='complete'&&!ids.has(r.id)).reverse()){if(size+r.text.length>50000&&rows.length)break;size+=r.text.length;rows.unshift(r);}const encode=r=>{
  const q=r.quote?db.get(r.quote):null,content=[{type:'text',text:JSON.stringify({messageId:r.id,...(q?{quote:{role:q.role,text:q.text,kind:q.kind}}:{}),text:r.text,...(r.kind!=='text'?{kind:r.kind}:{})})}];
  if(r.asset){const a=db.asset(r.asset);if(a?.kind==='image'&&a.mime!=='image/svg+xml'&&r.role==='user')content.push({type:'image',source:{type:'base64',media_type:a.mime,data:db.bytes(a.id).toString('base64')}});else if(a?.kind==='pdf')content.push({type:'document',title:a.name,source:{type:'base64',media_type:'application/pdf',data:db.bytes(a.id).toString('base64')}});else if(a?.kind==='text')content.push({type:'text',text:'附件正文：'+db.bytes(a.id).toString('utf8').slice(0,60000)});else if(a?.kind==='video'&&a.detail.frames)content.push(...attachmentBlocks(JSON.stringify({...a.detail,kind:'video',name:a.name,mime:a.mime,data:''}),opts));else if(a?.detail.text)content.push({type:'text',text:'附件正文：'+a.detail.text});else if(a&&r.kind!=='sticker')content.push({type:'text',text:'附件：'+a.name+'。此文件内容未解析，不可声称已经阅读。'});}
  return {role:r.role,content};
 };return [...rows.map(encode),{role:'user',content:batch.flatMap(r=>encode(r).content)}];}
 async function run(){clearTimeout(timer);timer=null;if(closed||running||!db.queued().length)return;if(isBusy()){schedule(2500);return;}let batch=[];
  try{const {c,opts}=identity();if(!ready(opts.connection)||!opts.model)throw new ChatError('当前模型连接尚未就绪。');batch=db.queued();running=true;error='';controller=new AbortController();let stickers=0;const sent=new Set();
   const channel={tools,prompt:wechatPrompt,recordRetrieval(trace){source();db.set('lastRecall',{messageIds:batch.map(r=>r.id),characters:trace.characters,ids:trace.injected,decisions:trace.decisions.map(({id,stage,reason})=>({id,stage,reason}))});},memory:db.memories().map(({text,source,evidence})=>({text,source,evidence})),
    execute(name,args){controller.signal.throwIfAborted();source();if(name==='search_wechat'){if(typeof args.query!=='string'||args.query.length>100)throw new ChatError('搜索词无效。');return db.search(args.query);}
     if(name==='remember_wechat')return db.remember(args);
     if(name==='list_wechat_stickers')return db.stickers().map(s=>({id:s.id,meaning:s.label}));
     if(name==='send_wechat_sticker'){const s=db.stickers().find(s=>s.id===args.id);if(!s||stickers>=2)throw new ChatError('表情不存在或已达到本轮上限。');if(sent.has(s.id))return {sent:true};db.add('assistant',{kind:'sticker',asset:s.asset.id,text:s.label});sent.add(s.id);stickers++;return {sent:true};}
     throw new ChatError('微信未开放此操作。');}};
   // Freeze history before marking this batch delivered. New incoming messages remain queued.
   const messages=history(opts,batch);const previousUsers=db.recent().filter(r=>r.role==='user'&&r.status==='complete').slice(-2).map(r=>r.text).join(' ').slice(-1200);const memoryQuery=batch.map(r=>r.text).join(' ').slice(-3000);channel.recentUserText=previousUsers;onStart();db.mark(batch.map(r=>r.id),'processing');
   const result=await converse({store,provider,apiKey,model:opts.model,settings:{...opts,wechat:channel,memoryQuery},conversation:c,purpose:'wechat',readOnly:true,messages,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(240000)]),onDelta:()=>{}});
   controller.signal.throwIfAborted();source();for(const text of splitReply(result.text||''))db.add('assistant',{text});if(!result.text?.trim()&&!stickers)throw new ChatError('没有收到回复。');db.mark(batch.map(r=>r.id),'complete');
  }catch(e){if(batch.length)db.mark(batch.map(r=>r.id),'unanswered');error=e instanceof ChatError?e.message:'回复未完成，消息已保存。可点重试；不会自动重复调用。';}
  finally{if(running)onEnd();running=false;controller=null;if(!error&&db.queued().length)schedule();}
 }
 function schedule(ms=delay){clearTimeout(timer);if(!closed)timer=setTimeout(run,ms);timer?.unref?.();}
 async function upload(input){source();if(typeof input.name!=='string'||!input.name.trim()||input.name.length>150||typeof input.data!=='string'||input.data.length>56000000||!input.data||!/^[A-Za-z0-9+/]*={0,2}$/.test(input.data))throw new ChatError('文件无效，单个文件最多 40 MB。');const bytes=Buffer.from(input.data,'base64');if(bytes.length>40*1024*1024)throw new ChatError('单个文件最多 40 MB。');let mime='application/octet-stream',kind='file',detail={};
  if(bytes.subarray(0,3).equals(Buffer.from([255,216,255]))){mime='image/jpeg';kind='image';}
  else if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))){mime='image/png';kind='image';}
  else if(/^GIF8[79]a/.test(bytes.toString('ascii',0,6))){mime='image/gif';kind='image';}
  else if(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'){mime='image/webp';kind='image';}
  else if(bytes.toString('ascii',0,5)==='%PDF-'){mime='application/pdf';kind='pdf';}
  else if(/\.(txt|md|csv|json|log)$/i.test(input.name)&&bytes.length<=300000){mime='text/plain';kind='text';}
  else if(input.video){const v=validateAttachment({...input.video,kind:'video',data:input.data,name:input.name});mime=v.mime;kind='video';const {data,...rest}=v;detail=rest;}
  if(kind==='file'&&/\.(docx|xlsx)$/i.test(input.name)){try{const parsed=await readOffice({name:input.name,data:input.data});detail={text:parsed.text};}catch{detail={parseFailed:true};}}
  source();return db.saveAsset({name:input.name,mime,kind,bytes,detail});
 }
 return {get running(){return running;},get busy(){return running||Boolean(timer);},
  state(before){let binding;try{const {c,opts}=identity();binding={id:c,title:store.conversations().find(r=>r.id===c)?.title,persona:opts.activeMode?.name||'',personaId:opts.activeMode?.id||null,personaRevision:opts.activeMode?.revision||0,model:opts.model,connection:opts.connection,userName:opts.userName||'User',companionName:opts.companionName||'Claude',userAvatar:opts.userAvatar||'',companionAvatar:opts.activeMode?.avatar||opts.companionAvatar||''};}catch(e){binding={error:e.message};}return {...db.page(before),binding,busy:this.busy,error:error||(!this.busy&&(db.queued().length||db.unanswered().length)?'有消息尚未收到回复，可点重试。':''),stickers:db.stickers()};},
  send(input){identity();if(typeof input.id!=='string'||!/^[a-zA-Z0-9-]{20,80}$/.test(input.id))throw new ChatError('消息编号无效。');if(db.get(input.id))return {accepted:true};const text=typeof input.text==='string'?input.text.trim():'';if(text.length>8000)throw new ChatError('消息最多 8000 字。');const s=input.sticker?db.stickers().find(r=>r.id===input.sticker):null,a=s?.asset|| (input.asset?db.asset(input.asset):null);if(input.sticker&&!s||input.asset&&!a||!text&&!a)throw new ChatError('请选择有效内容。');db.add('user',{id:input.id,text:s?.label||text,kind:s?'sticker':a?.kind||'text',asset:a?.id||null,quote:input.quote||null});if(!running)schedule();return {accepted:true};},
  retry(){if(running)throw new ChatError('正在回复。');source();const rows=db.unanswered();db.mark(rows.map(r=>r.id),'queued');error='';schedule();return {accepted:true};},
  upload,close(){closed=true;clearTimeout(timer);controller?.abort();},run
 };
}
