const monthOf=value=>new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Sydney',year:'numeric',month:'2-digit'}).format(new Date(value));
const number=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0?value:0;
const blank=id=>({id,label:'订阅 '+id,calls:0,successful:0,inputTokens:0,outputTokens:0,cacheReadInputTokens:0,cacheCreationInputTokens:0,unreported:0,quotaReported:0,purposes:{},cohorts:[]});
const ids=['five_hour','seven_day','seven_day_opus','seven_day_sonnet','seven_day_fable','seven_day_oauth_apps','seven_day_overage_included'];
function safeWindows(value){return Object.fromEntries(ids.flatMap(id=>{const w=value?.[id];if(!w||typeof w.usedPercent!=='number'||!Number.isFinite(w.usedPercent)||w.usedPercent<0||w.usedPercent>100)return[];return [[id,{usedPercent:w.usedPercent,resetsAt:Number.isFinite(Date.parse(w.resetsAt))?new Date(w.resetsAt).toISOString():null,observedAt:Number.isFinite(Date.parse(w.observedAt))?new Date(w.observedAt).toISOString():null}]];}));}
export function subscriptionUsageView(text,ledger=[],now=new Date()){
 const metadata=new Map(ledger.map(r=>[r.id,r])),month=monthOf(now),accounts={A:blank('A'),B:blank('B')},rows=[],recent=[],cohorts=new Map();let malformed=0;
 for(const line of text.split('\n')){
  if(!line.trim())continue;let r;try{r=JSON.parse(line);}catch{malformed++;continue;}
  if(!r||!Number.isFinite(Date.parse(r.at))){malformed++;continue;}
  // Before multiple accounts shipped every Roche subscription call used A.
  const accountId=['A','B'].includes(r.accountId)?r.accountId:'A',account=accounts[accountId],old=metadata.get(r.usageId);
  const purpose=typeof r.purpose==='string'?r.purpose:old?.purpose||'unknown';
  const row={at:r.at,accountId,legacyAccount:!r.accountId,webCalls:Array.isArray(r.webCalls)?r.webCalls.filter(x=>['web_search','web_fetch'].includes(x)):[]};rows.push(row);
  if(monthOf(r.at)!==month)continue;
  account.calls++;account.successful+=r.success===true?1:0;account.purposes[purpose]=(account.purposes[purpose]||0)+1;
  const windows=safeWindows(r.quota?.windows);account.quotaReported+=Object.keys(windows).length?1:0;
  const tokens={inputTokens:0,outputTokens:0,cacheReadInputTokens:0,cacheCreationInputTokens:0};let reported=false;
  for(const m of Object.values(r.modelUsage||{})){if(!m||typeof m!=='object')continue;for(const k of Object.keys(tokens)){if(typeof m[k]==='number'&&Number.isFinite(m[k]))reported=true;tokens[k]+=number(m[k]);}}
  if(!reported)account.unreported++;for(const k of Object.keys(tokens))account[k]+=tokens[k];
  const model=typeof r.requested==='string'?r.requested:'unknown',entrypoint=r.entrypoint==='roche'?'roche':'unrecorded',effort=['low','medium','high','max','xhigh'].includes(r.effort)?r.effort:'unrecorded';
  const key=JSON.stringify([accountId,model,purpose,entrypoint,effort]);if(!cohorts.has(key))cohorts.set(key,{accountId,model,purpose,entrypoint,effort,calls:0,quotaReported:0,...Object.fromEntries(Object.keys(tokens).map(k=>[k,0]))});
  const group=cohorts.get(key);group.calls++;group.quotaReported+=Object.keys(windows).length?1:0;for(const k of Object.keys(tokens))group[k]+=tokens[k];
  recent.push({at:r.at,accountId,purpose,model,entrypoint,success:r.success===true,windows,outputTokens:reported?tokens.outputTokens:null,concurrentRocheCalls:r.quota?.concurrentRocheCalls===true});
 }
 for(const group of cohorts.values())accounts[group.accountId].cohorts.push(group);
 return {month,rows,accounts:Object.values(accounts),observation:{entrypoint:'roche',status:'collecting',recent:recent.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).slice(0,20),malformed,
  explanation:'额度属于整个账号。旧入口没有同口径额度记录，目前不能计算节省比例；正常请求持续记录，不额外调用模型。'}};
}
