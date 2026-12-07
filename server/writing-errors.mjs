// Only fixed diagnostic text may enter runtime logs. Provider/SQLite errors can
// contain credentials, drafts or source passages; never copy their raw message.
const reasons=[
 [/^请先用 review_writing/, 'review_mismatch · 比较凭证缺失，或比较后正文、索引有改动。'],
 [/^先用 prepare_writing/, 'not_prepared · 尚未完成选材核对。'],
 [/^与旧作主要表达接近/, 'needs_contribution · 与旧作接近，尚未说明新的表达。'],
 [/^后台去重：/, 'duplicate · 正文或表达要点与旧作重复。'],
 [/^(引用的素材未核对|核对过的原文已变化|素材已变化|本故事的可读范围已变化)/, 'source_changed · 素材未核对或已变化，需要重新核对。'],
 [/^(请填写.*文字，最多|待比较的作品格式无效|写作索引格式无效|素材引用无效)/, 'invalid_input · 正文长度或写作资料格式不符合要求。'],
 [/^(本轮选题核对已达上限|本轮写作比较已达上限|后台写作邀请仅开放|本轮工具调用达到上限)/, 'attempt_limit · 已到本次核对或保存尝试上限。'],
 [/^(本次系统任务仅邀请|本时段该项已经保存)/, 'already_saved · 本次仅处理尚未完成的内容。'],
 [/^(写作时段或故事已失效|请选择有效的故事|写作任务已结束)/, 'scope_changed · 写作任务或故事已失效。'],
 [/^尚未配置当前模型连接/, 'connection_unavailable · 当前模型连接未就绪。'],
 [/^写作保存未确认/, 'save_unconfirmed · 未能确认作品保存。']
];
export function writingFailure(error){
 if(error?.code==='ROCHE_SUBSCRIPTION_AUTH_REQUIRED')return 'login_required · 订阅连接需要重新登录。';
 if(error?.name==='TimeoutError')return 'timeout · 本次写作等待超时。';
 if(error?.name==='AbortError')return 'cancelled · 本次写作已中断。';
 if(error?.code==='SQLITE_BUSY'||error?.errcode===5)return 'database_busy · 保存时数据库忙碌。';
 return reasons.find(([pattern])=>pattern.test(String(error?.message||'')))?.[1]||'unclassified · 本次操作未完成，错误未分类。';
}
