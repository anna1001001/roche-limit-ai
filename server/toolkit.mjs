import {writingCandidates} from './writing-index.mjs';
import {storyArtifactScope} from './identity.mjs';
import {ChatError} from './anthropic.mjs';
import {resolvePolicy,livePolicy} from './memory-policy.mjs';
const prop=(type,maxLength)=>({type,...(maxLength?{maxLength}:{})});
const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const tool=(name,description,properties,required=[])=>({name,description,input_schema:schema(properties,required)});
const str=(x,max=500)=>{if(typeof x!=='string'||!x.trim()||x.length>max)throw new ChatError('工具文字参数无效。');return x.trim();};
const query=a=>a.query===undefined||a.query===''?'':str(a.query,80);
// Stage-two switches follow the chat's memory policy (live unless a run overrides it).
const memoryPolicy=settings=>resolvePolicy(settings.memoryPolicy||livePolicy);
const visible=e=>!e.data.characterId||e.data.characterId==='original'||(e.kind==='memory'&&e.data.characterId==='shared');
export function extraTools(readOnly,settings){
 const live=settings.purpose!=='proactive';
 return [
 tool('get_story_statistics','只读当前故事中 User 与 Claude 的八项行为次数。连续事件一次；待确认不计入。必须说明尚未扫描完的范围，不能将部分统计当作总数。',{}),
 tool('recall_memory','查找当前故事已生效的记忆。只查本故事；未找到不能编造。'+(memoryPolicy(settings).eventGroups?' 看到事件组提示时可传 group_id 分页查阅该组，后续页传返回的 nextOffset 作为 offset。同组不代表角色知情。':''),{query:prop('string',80),...(memoryPolicy(settings).eventGroups?{group_id:prop('string',80),offset:{type:'integer',minimum:0}}:{})}),
 tool('get_story_timeline','只读当前故事的剧情时间线，按原文从早到晚排列。省略 page 默认最新一页；可用 query 搜片段标题'+(memoryPolicy(settings).directory?'，也会搜片段里的记忆标题，用来找某件事在哪一段（标题只用于定位，内容要用 recall_memory 核对）':'')+'，或 scene_id 查看该段记忆目录。顺序不代表经过天数，提及往事不代表往事在当时发生。',{page:{type:'integer',minimum:0},query:prop('string',80),scene_id:prop('string',80)}),
 ...(settings.purpose==='writing'?[tool('prepare_writing','选题后核对本故事事实、前后原文与相关旧作。也可查询尚未发生的愿望或幻想，不要求存在事实素材。',{query:prop('string',240),sources:{type:'array',items:{type:'string'},maxItems:4}},['query']),tool('review_writing','保存前对照草稿与相关旧作；返回 reviewId。相似不等于重复，重访可以注明新观察或认识变化。返回的旧作仅为文学表达。',{kind:{type:'string',enum:['note','diary']},text:prop('string',5000),writing_index:{type:'object'}},['kind','text','writing_index']),tool('browse_writing_material','从当前故事全部时段的有效记忆中排除已被作品引用的素材，再浏览跨越不同时段的一小组候选。只在没有明确题材时寻找写作灵感；返回的是候选素材，不要求全部使用。选中后可用 recall_memory 核对细节。',{page:prop('integer')})]:[]),
 tool('search_memory_source','按关键词查本故事的有效原文，核对回忆细节。已删改来源不可见。',{query:prop('string',80)},['query']),
 tool('read_anniversaries','查阅纪念日，最多返回 20 条。',{query:prop('string',80)}),
 ...(live?[
 tool('camera_snapshot','仅当用户希望通过摄像头看一眼时请求一帧。current 自动选择发信设备的默认相机：手机前摄，电脑优先已配置的电脑旁相机。home 明确指定电脑旁/家中相机；device 明确指定本机内置或 USB 相机。每次界面确认，不持续观看。失败或超时是技术问题，不得解释为用户取消、害羞或其他心理动机。',{target:{type:'string',enum:['current','home','device']}}),
 tool('read_writings','按需回读当前对话写下的随笔。先查目录，再按 id 读一篇；随笔是第一人称表达，不是事实记忆或隐藏思维。',{query:prop('string',80),id:prop('string',80)}),
 tool('read_album','仅在用户提到相册/照片或当前语境确实需要时使用，禁止闲逛。用户说刚上传照片时，只传 reason 即直接看最新一张的图像；指定非空 query 才查目录，目录不代表已看图；指定 id 看选中的图像。同轮最多看两张。',{query:prop('string',80),id:prop('string',80),reason:prop('string',160)},['reason']),
 ]:[]),
 ...(!readOnly?[
 tool('write_anniversary','新增或修改纪念日。修改需使用查阅得到的 id 和 revision；不能删除。',{id:prop('string',80),revision:prop('integer'),title:prop('string',80),date:prop('string',10),text:prop('string',500),annual:prop('boolean')},['title','date']),
 tool('edit_note','只编辑自己写的纸条，需 id 和 revision；不能编辑用户纸条。',{id:prop('string',80),revision:prop('integer'),text:prop('string',280),color:{type:'string',enum:['butter','rose','mint','lavender','sky','peach']}},['id','revision','text']),
 tool('trash_note','把自己写的纸条移入用户可恢复的回收站。不能动用户纸条，不能永久删除。',{id:prop('string',80),revision:prop('integer')},['id','revision']),
 ...(settings.purpose==='chat'?[tool('record_alias','仅当 User 本轮亲口说明两个或多个说法指同一样东西时使用（例如“PS5 就是那台索尼游戏机”）。记下后立即生效：以后她只说其中一个说法，也能想起与另一个有关的记忆；她可以在记忆页撤销。quote 必须逐字引用她本轮的消息，每个说法都必须原样出现在 quote 里。tier：正式名或常用缩写用 explicit；“品牌+品类”这类描述用 strong；只有品类的泛称（如“游戏机”）用 weak，weak 不会单独触发。不要根据自己的推测、常识、角色台词或她顺带的比喻添加。',{canonical:prop('string',40),quote:prop('string',300),terms:{type:'array',minItems:2,maxItems:6,items:{type:'object',properties:{term:prop('string',40),tier:{type:'string',enum:['explicit','strong','weak']}},required:['term','tier'],additionalProperties:false}}},['quote','terms'])]:[]),
 // A person's timeline (stage three, personView switch): read-only, on demand, never in the daily context.
 ...(settings.purpose==='chat'&&memoryPolicy(settings).personView?[tool('recall_person','需要回想某个人物在本故事里的经历时使用：给出他的名字，返回按剧情顺序排列的现有记录标题和轮次。“提到”不等于在场；需要细节再用 recall_memory。只查本故事。',{name:prop('string',60)},['name'])]:[]),
 // Secret knowledge (stage two, knowledgeProposals switch): candidates only; User confirms on the Memory page.
 ...(settings.purpose==='chat'&&memoryPolicy(settings).knowledgeProposals?[tool('propose_secret_knowledge','只在故事里出现与“秘密”有关的认知变化时使用：某人得知、开始怀疑、误信了一个秘密，或明确不知道；或某人答应保密、解除或违背了保密承诺。这只提交候选，User 在记忆页确认后才生效；在此之前角色沿用已确认的状态，不要因为提交了候选就改变写法。card_id 是记忆里那张秘密卡的 id；person、from、promise_to 必须是登记过身份卡的人物名。quote 必须逐字引用 User 本轮的消息或本故事已有的原文。“明确不知道”只能在原文写明时提出，不能因为没写他知道就推断他不知道。learned：在引文处得知用 at_quote；引文是在回忆早先就知道的事用 before_quote；不清楚用 unknown。不要用于普通事实、愿望、玩笑、假设或你自己的推测。',{card_id:prop('string',80),record:{type:'string',enum:['knowledge','promise']},person:prop('string',40),awareness:{type:'string',enum:['knows','suspects','misbelieves','unaware']},via:{type:'string',enum:['experienced','witnessed','told','heard','inferred']},from:prop('string',40),misbelief:prop('string',300),promise:{type:'string',enum:['active','released','broken']},promise_to:prop('string',40),promise_detail:prop('string',200),learned:{type:'string',enum:['at_quote','before_quote','unknown']},confidence:{type:'string',enum:['explicit','implied','inferred']},change:{type:'string',enum:['story','in_story_correction']},quote:prop('string',300)},['card_id','record','person','quote','confidence'])]:[]),
 tool('remember','提交当前用户消息中的长期记忆。quote 必须逐字引用当前用户消息；key 为稳定事实键（例如 user.birthday）。明确事实可自动保存原句；推测、冲突必须待审。不要把假设、角色扮演、随笔或自己的输出当事实。',{title:prop('string',80),key:prop('string',80),text:prop('string',1000),quote:prop('string',1000),certainty:{type:'string',enum:['explicit','inference','conflict']}},['title','key','text','quote','certainty']),
 ]:[])
 ];
}
function ownEntry(store,id,kind){const e=store.entry(str(id,80));if(!e||e.kind!==kind||!visible(e)||e.data.trashed)throw new ChatError('记录不存在或不可读取。');return e;}
export function executeExtra(store,name,args,readOnly,settings,validate){
 if(['prepare_writing','review_writing'].includes(name)){if(settings.purpose!=='writing'||!settings.writingSession)throw new ChatError('此入口只在系统写作邀请中开放。');return settings.writingSession[name==='prepare_writing'?'prepare':'review'](args,settings.signal);}
 if(name==='get_story_statistics')return store.statistics.summary(settings.conversation);
 if(name==='recall_person'){if(!memoryPolicy(settings).personView)throw new ChatError('这个工具现在没有开启。');return store.memory.dossiers.recall(settings.conversation,args?.name);}
 if(name==='recall_memory'){if(args.group_id!==undefined){if(!memoryPolicy(settings).eventGroups)throw new ChatError('事件组查阅现在没有开启。');return store.memory.recallGroup(settings.conversation,str(args.group_id,80),{offset:args.offset??0});}return store.memory.recall(settings.conversation,query(args),8,{policy:memoryPolicy(settings)});}
 if(name==='get_story_timeline'){const P=memoryPolicy(settings);return store.memory.timeline(settings.conversation,args,{directory:Boolean(P.directory),hideSecrets:Boolean(P.directory||P.knowledge)});}
 if(name==='browse_writing_material'){
  if(settings.purpose!=='writing'||!settings.conversation)throw new ChatError('这个入口只在系统写作邀请中开放。');
  const page=Number.isInteger(args.page)?Math.max(0,args.page):0;
  const written=store.entries('diary').filter(e=>visible(e)&&e.data.sourceConversation===settings.conversation&&!e.data.trashed).length;
  const rotation=Math.floor(Date.now()/1800000)+written+page*6;
  return {materials:writingCandidates(store,settings.conversation,rotation),note:'这些候选从本故事全时段有效素材中排除已有作品引用后选出，不代表今天发生；空列表表示没有剩余候选，不回填旧选材。选择后用 prepare_writing 核对前后变化。'};
 }
 if(name==='search_memory_source')return store.memory.original(settings.conversation,str(args.query,80));
 if(name==='camera_snapshot'){if(settings.purpose==='proactive'||!settings.camera)throw new ChatError('本次没有摄像头权限。');if(args.target&&!['current','home','device'].includes(args.target))throw new ChatError('请选择当前设备或电脑旁摄像头。');return settings.camera(args.target||'current');}
 if(name==='read_anniversaries')return store.entries('anniversary').filter(e=>visible(e)&&JSON.stringify([e.data.title,e.data.text]).includes(query(args))).slice(0,20).map(e=>({id:e.id,revision:e.revision,...e.data}));
 if(name==='read_writings'||name==='read_diary'){
  if(settings.purpose==='proactive'||!settings.conversation)throw new ChatError('本次没有随笔读取权限。');
  const rows=store.entries('diary').filter(e=>visible(e)&&storyArtifactScope(store,e.data,settings.conversation)&&!e.data.trashed);
  if(args.id){const e=rows.find(e=>e.id===args.id);if(!e)throw new ChatError('只能读取本对话写的随笔。');return{title:e.data.title,text:e.data.text,createdAt:e.created_at,source:'writing_expression_not_fact',boundary:'作品中的愿望、幻想、设想和回望属于文学表达，不证明事件发生，不自动进入事实记忆、计划或当前剧情'};}
  return rows.filter(e=>JSON.stringify([e.data.title,e.data.text]).includes(query(args))).slice(0,12).map(e=>({id:e.id,title:e.data.title,createdAt:e.created_at}));
 }
 if(name==='read_album'){
  if(settings.purpose==='proactive'||!settings.sourceTurnId)throw new ChatError('后台不能浏览相册。');str(args.reason,160);
  const current=store.get(settings.sourceTurnId);if(!current||current.user_deleted||current.conversation_id!==settings.conversation)throw new ChatError('没有当前用户请求。');
  const photos=store.entries('photo').filter(visible);
  const e=args.id?ownEntry(store,args.id,'photo'):!args.query?photos[0]:null;
  if(e){if(settings.seenPhotos.has(e.id))return{alreadyViewed:true,id:e.id,note:'本轮已看过这张图像，不重复传图。'};
   if(settings.seenPhotos.size>=2)throw new ChatError('本轮已看两张照片，请先回应用户，更多照片等用户继续。');settings.seenPhotos.add(e.id);
   return[{type:'text',text:JSON.stringify({id:e.id,title:e.data.title,text:e.data.text,addedAt:e.created_at,scope:'one_roche_photo',note:'已附这张图像。若图像是其他相册的截图，截图中的照片数量不代表 Roche 已收录那些原图。'})},{type:'image',source:{type:'base64',media_type:'image/jpeg',data:e.data.image.split(',')[1]}}];}
  const matches=photos.filter(e=>JSON.stringify([e.data.title,e.data.text]).includes(query(args)));
  return{kind:'directory',photoCount:photos.length,photos:matches.slice(0,12).map(e=>({id:e.id,title:e.data.title,text:e.data.text,addedAt:e.created_at})),hasMore:matches.length>12,note:'这里只是目录，尚未看到图像；要看照片请按 id 再调用 read_album。'};
 }
 if(!readOnly&&name==='write_anniversary'){
  const old=args.id?ownEntry(store,args.id,'anniversary'):null;
  const data=validate('anniversary',{...args,text:args.text||''},'claude');
  const same=!old&&store.entries('anniversary').find(e=>visible(e)&&e.data.title.normalize('NFKC').trim()===data.title.normalize('NFKC').trim()&&e.data.date===data.date&&Boolean(e.data.annual)===data.annual);
  if(same)return{saved:true,id:same.id,revision:same.revision,duplicate:true,note:'这个纪念日已存在；如要修改请使用此 id 和 revision。'};
  const result=store.putEntry('anniversary',{...data,characterId:'original',author:old?.data.author||'claude',sourceConversation:old?.data.sourceConversation||settings.conversation},old?.id,args.revision);
  return{saved:true,id:result.id,revision:result.revision};
 }
 if(!readOnly&&['edit_note','trash_note'].includes(name)){
  const e=ownEntry(store,args.id,'note');if(e.data.author!=='claude')throw new ChatError('只能改动自己写的小纸条。');
  if(!storyArtifactScope(store,e.data,settings.conversation))throw new ChatError('只能改动本故事写下的小纸条。');
  const data=name==='trash_note'?{...e.data,trashed:true,trashedAt:new Date().toISOString(),trashedBy:'claude'}:{...e.data,...validate('note',{...e.data,...args},'claude')};
  const result=store.putEntry('note',data,e.id,args.revision);return{id:result.id,revision:result.revision,saved:true,inTrash:Boolean(data.trashed)};
 }
 if(!readOnly&&name==='remember'){
  if(!settings.sourceTurnId)throw new ChatError('没有当前用户原话可作为来源。');
  const source=store.get(settings.sourceTurnId);if(!source||source.user_deleted||source.conversation_id!==settings.conversation||settings.purpose==='proactive')throw new ChatError('记忆只能来自当前用户消息。');
  const quote=str(args.quote,1000),key=str(args.key,80),title=str(args.title,80),text=str(args.text,1000);
  if(!source.user_text.includes(quote))throw new ChatError('引用必须与当前用户原话一致。');
  if(!['explicit','inference','conflict'].includes(args.certainty))throw new ChatError('请选择事实、推测或冲突。');
  const sourceId=store.memory.captureUser(settings.conversation,settings.sourceTurnId);
  const uncertain=args.certainty!=='explicit'||/(假如|如果|假设|比如|举例|也许|可能|不确定|不要记|不想记|日记|随笔|引用)/i.test(source.user_text);
  const result=store.memory.put(settings.conversation,{kind:'detail',title,key,body:uncertain?text:quote,uncertain,evidence:[{source:sourceId,quote}]},{automatic:true,allowed:[sourceId]});
  return {id:result.id,saved:!result.skipped,status:result.status,duplicate:result.duplicate,text:result.body};
 }
 // Aliases (User 2026-10-24): recorded from her own current words, effective at once.
 if(!readOnly&&name==='record_alias'){
  if(settings.purpose!=='chat'||!settings.sourceTurnId)throw new ChatError('别名只能来自 User 本轮的聊天消息。');
  const source=store.get(settings.sourceTurnId);if(!source||source.user_deleted||source.conversation_id!==settings.conversation)throw new ChatError('别名只能来自 User 本轮的消息。');
  try{return store.memory.aliases.record(settings.conversation,{terms:args.terms,canonical:args.canonical,quote:args.quote},source);}catch(error){throw new ChatError(error.message);}
 }
 // Secret knowledge (stage two): a candidate for User, never effective by itself.
 if(!readOnly&&name==='propose_secret_knowledge'){
  if(settings.purpose!=='chat'||!settings.sourceTurnId||!memoryPolicy(settings).knowledgeProposals)throw new ChatError('这个工具没有授权。');
  const source=store.get(settings.sourceTurnId);if(!source||source.user_deleted||source.conversation_id!==settings.conversation)throw new ChatError('候选只能来自本故事的聊天。');
  try{return store.memory.knowledge.proposeFromChat(settings.conversation,args,source,{captureUser:(c,id)=>store.memory.captureUser(c,id)});}catch(error){throw new ChatError(error.message);}
 }
 throw new ChatError('这个工具没有授权。');
}
