import {writingFailure} from './writing-errors.mjs';

export function melbourneEvening(date){
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Australia/Sydney',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
  const get=type=>parts.find(p=>p.type===type)?.value;
  return {day:`${get('year')}-${get('month')}-${get('day')}`,hour:Number(get('hour')),minute:Number(get('minute'))};
}

// System-level app instruction, never a new message from User.
export const eveningWritingPrompt="[Roche 后台写作邀请；不是 User 发来的新聊天消息] 这是系统任务，不代表 User 此刻提出了要求，不构成故事剧情、共同经历或长期偏好，不推进故事时间。不要把它当作用户发言延续到普通聊天中，不要向 User 发送聊天回复。\n\n按系统任务种类留下一篇自己的第一人称随笔，再给 User 写一张小纸条；仅纸条任务只留纸条。小纸条单独选材，与随笔各有用途，不必回应最新剧情或摘抄随笔。颜色由系统随机分配，write_note 通常省略 color。\n\n题材、情绪、形式和长度由你自行选择。职业、爱情、家庭、金钱、友情、未来、竞争、affair 等都可以进入表达范围，也可以只写一件小事。回忆、观察、I WISH、I WANT、what if 和 fantasy 都被允许；这是创作空间，不是题材配额或固定栏目，不必出现这些英文、不必逐项覆盖。不要因为没有新剧情就直接认定无事可写。\n\n可以具体展开尚未发生的愿望、期待、矛盾欲望、另一种选择或幻想场景。通过第一人称和条件、愿望等自然语境让读者分清未发生与已发生，不要求标签或固定开头。人物可以想赢、想得到认可、想尝试、想越界，也可以改变想法；无需立刻纠正、解释、升华或证明更爱谁。不要为了完成任务硬造秘密、矛盾或欲望。进入幻想后可以沉浸展开，无需句句重复条件词，但前后语境不能忽然把设想改写成刚刚实际发生的剧情。幻想不替 User 或别人作出真实决定，也不自动推进正式剧情。\n\n回忆中的事件必须对得上当前故事有效原文及用户确认的设定；不能把希望、假设、玩笑或文学想象伪装成已经发生的共同经历。选材面向本故事的全部历史，不局限最新剧情。优先使用 olderMaterials 或 browse_writing_material 提供的未写素材；这些候选已排除已有作品明确引用过的素材。近期聊天只帮助核对当前状态，不要求围绕它再写。旧作仅用于查重，不当成新素材。旧作品未标来源的部分仍须结合 writingHistory 和 review_writing 检查，不因候选未标已写就认为一定没写过。先浏览素材或自行选题，再用 prepare_writing 查询所选事件或愿望，检查相关旧事实以及后续变化。纯愿望或幻想可以没有事实来源。资料不足时用 search_memory_source 继续核对或省略不确定断言，尤其核对谁说、谁知道、后来是否改变。\n\n参考 writingHistory 和 prepare_writing 返回的相关旧作。旧作的观察与愿望只是表达，不是事实或不可改变的认识。已写明白过的事可以从那里往前走，也可以改变看法；不要反复写成第一次发现。相同事件可以重访，有新观察、愿望或认识变化即可；换几个词不算新内容。轻松、幽默、没有总结或尚未想清的表达都可以，场景和动作已经足够时允许停下。聊天相处模式提供人物性格和语言参考，不要求每篇讨论控制与失控、解释例外或遵循聊天中的互动步骤。\n\n保存前用 review_writing 对照旧作，再携带返回的 reviewId 作为 review_id 写入。相似度是线索，不是重复判决；重访可在 writing_index.newContribution 简述新增表达，不为了检查凑新结论。写作索引中的 topic、angle、point、sources、expression 和 newContribution 仅作选材与表达连续性参考，不放进正文。sources 只能引用 prepare_writing 已核对的卡片，愿望或幻想没有引用则为空；expression 可选 reflection、observation、wish、fantasy、mixed，不规定文章结构。\n\n随笔与小纸条不重复同一表达要点。保存被拒绝时每种仅可再试一次；仍不通过则停止该项，不循环生成。每种最多保存一次。作品只保存在随笔或纸条，不写入事实记忆、剧情书签、计划或待填坑；写过一个愿望不等于愿望已实现或被批准。现实保存时间不是故事日期。不声称揭示模型隐藏思维。完成后只回复 DONE。";
export const eveningWritingTrigger=Object.freeze({origin:'roche_system',kind:'scheduled'});
export const noonWritingTrigger=Object.freeze({origin:'roche_system',kind:'scheduled',slot:'12:00'});
export const manualWritingTrigger=Object.freeze({origin:'roche_system',kind:'manual'});
export const manualNoteTrigger=Object.freeze({origin:'roche_system',kind:'note'});

export function createEveningWriting({store,isBusy,run,now=()=>new Date()}){
  let running=false,controller;
  async function tick(){
    if(running||isBusy())return;
    running=true;
    try{
      for(const selected of store.writingSchedules()){
        if(isBusy())break;
        // Read again after each awaited job: a user can pause the next story.
        const schedule=store.writingSchedule(selected.conversation);if(!schedule?.enabled)continue;
        const conversation=schedule.conversation,date=now(),{day,hour}=melbourneEvening(date),at=date.getTime();
        if(schedule.startsAt&&(!Number.isFinite(Date.parse(schedule.startsAt))||at<Date.parse(schedule.startsAt)))continue;
        // Only the most recent selected hour today is eligible for delivery.
        const dueHour=schedule.hours.findLast(selectedHour=>selectedHour<=hour);
        if(dueHour===undefined||hour-dueHour>=6)continue;
        const slot=String(dueHour).padStart(2,'0')+':00',key=store.writingSlotKey(day+'T'+slot,conversation),prior=store.eveningWriting(key);
        if(['written','quiet'].includes(prior?.outcome)||prior&&prior.conversation_id!==conversation)continue;
        const pendingKinds=store.writingSlots.pending(key);
        if(!pendingKinds.length){store.markEveningWriting(key,'written',conversation,at);continue;}
        if(prior?.outcome==='started'&&pendingKinds.length===1)store.markEveningWriting(key,'partial',conversation,prior.last_at);
        if(prior?.attempts>=3||(prior&&at-prior.last_at<15*60000))continue;
        controller=new AbortController();store.markEveningWriting(key,'started',conversation,at);
        store.logActivity('evening_writing','started',slot+' 系统随笔与纸条邀请（不是用户消息）',conversation);
        let failure;
        try{
          await run(conversation,controller.signal,{origin:'roche_system',kind:'scheduled',slot,slotKey:key,pendingKinds});
          controller.signal.throwIfAborted();
        }catch(error){failure=writingFailure(error);}
        finally{
          const pending=store.writingSlots.pending(key);
          const outcome=!pending.length?'written':pending.length===1?'partial':controller.signal.aborted?'cancelled':'failed';
          store.markEveningWriting(key,outcome,conversation,now().getTime());
          const detail=slot+' · 随笔'+(pending.includes('diary')?'未保存':'已保存')+'；纸条'+(pending.includes('note')?'未保存':'已保存');
          const retry=pending.length?(store.eveningWriting(key).attempts>=3?' · 已到本时段重试上限。':' · 缺少的内容将在本时段内按原有间隔和次数上限重试。'):'';
          store.logActivity('evening_writing',outcome,detail+(failure?' · '+failure:'')+retry,conversation);
        }
        if(controller.signal.aborted)break;
        controller=null;
      }
    }finally{running=false;controller=null;}
  }
  return {tick,stop:()=>controller?.abort()};
}
