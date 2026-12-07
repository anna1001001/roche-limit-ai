// Offline baseline: synthetic stores are disposable. The optional real database
// is opened read-only, never through openStore (which installs/migrates schema).
import {DatabaseSync,backup} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {openStore} from '../server/store.mjs';
import {embeddingFingerprint} from '../server/memory-shadow.mjs';
import {sourceCoverage} from '../server/memory-diagnostics.mjs';
import {memoryReplayCases} from '../tests/fixtures/memory-replay-cases.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ratio=(n,d)=>d?n/d:null;
const quantile=(values,p)=>values.length?[...values].sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*p))]:null;
export function summarizeCases(rows){
 const positives=rows.filter(r=>r.expected),negatives=rows.filter(r=>!r.expected);
 return {cases:rows.length,positives:positives.length,negatives:negatives.length,
  candidateRecall:ratio(positives.filter(r=>r.candidate).length,positives.length),
  injectedRecall:ratio(positives.filter(r=>r.injected).length,positives.length),
  candidateMisses:positives.filter(r=>!r.candidate).length,
  budgetMisses:positives.filter(r=>r.candidate&&!r.injected).length,
  forbiddenCandidates:negatives.filter(r=>r.candidate).length,
  forbiddenInjections:negatives.filter(r=>r.injected).length,
  maxCharacters:rows.length?Math.max(...rows.map(r=>r.characters)):0,
  p50Ms:quantile(rows.map(r=>r.milliseconds),.5),p95Ms:quantile(rows.map(r=>r.milliseconds),.95)};
}
export function runSyntheticBaseline(examples=memoryReplayCases){
 const results=[];
 for(const example of examples){
  const store=openStore(':memory:');
  try{
   const conversation=example.other?store.newConversation('合成的其他故事').id:'main';
   const target=store.memory.put(conversation,{kind:'detail',title:example.title,body:example.body,key:example.id,status:example.status});
   if(example.status==='archived')store.memory.edit(conversation,{id:target.id,revision:target.revision,action:'archive'});
   for(let i=0;i<20;i++)store.memory.put('main',{kind:'detail',title:`无关日常${i}`,body:'普通的场景资料，没有本题目标事实。',key:`noise-${i}`});
   let trace;
   const start=performance.now(),output=store.memory.context('main',example.query,{record:false,onTrace:t=>trace=t});
   const candidate=trace.candidates.some(c=>c.id===target.id),injected=output.some(c=>c.id===target.id);
   results.push({id:example.id,category:example.category,split:example.split,expected:example.expected,
    candidate,injected,candidateCount:trace.candidates.length,injectedCount:output.length,
    targetDecisions:trace.decisions.filter(d=>d.id===target.id).map(({stage,reason,cost})=>({stage,reason,cost})),
    characters:JSON.stringify(output).length,milliseconds:performance.now()-start});
  }finally{store.close();}
 }
 return {method:'existing-synthetic-lexical-plus-injection-v1',fixtureFingerprint:digest(examples),
  note:'合成词法与最终注入基线，不是实际剧情准确率；未启动 BGE、重排器、扩写模型或生成模型。',
  summary:summarizeCases(results),development:summarizeCases(results.filter(r=>r.split==='development')),
  holdout:summarizeCases(results.filter(r=>r.split==='holdout')),
  categories:Object.fromEntries([...new Set(results.map(r=>r.category))].map(category=>[category,summarizeCases(results.filter(r=>r.category===category))])),results};
}

export function runBudgetStressBaseline(){
 const scenarios=[
  {id:'oversized-competitors',seed(put){
   for(let i=0;i<14;i++)put('档案预算约定 '+i,'档案预算约定。'+'长篇背景。'.repeat(320));
   const target=put('预算','双方确认预算是二十份。');
   for(let i=0;i<16;i++)put('待办 '+i,'尚待完成的工作。'.repeat(70),{kind:'plan'});
   return {query:'档案预算约定',targets:[target]};
  }},
  {id:'crowded-pinned-directory',seed(put){
   const target=put('海岛合照','两人曾在海岛拍过合照。',{salience:'core'});
   for(let i=0;i<60;i++)put('置顶其他资料 '+i,'不相关资料。'.repeat(45),{salience:'core'});
   return {query:'海岛合照',targets:[target]};
  }},
  {id:'multiple-topics',seed(put){
   const music=put('音乐习惯','她会小提琴，也常练钢琴。'),sport=put('攀岩经历','两人一起攀岩过，她负责保护绳。');
   for(let i=0;i<65;i++)put('音乐习惯副本 '+i,'她会小提琴，也常练钢琴。');
   return {query:'小提琴和钢琴都练过，另外两人也一起攀岩过吧？',targets:[music,sport]};
  }},
  // Deliberately exceed 9,000 characters: this calibrates a budget miss signal,
  // rather than presenting the capacity limit as an unexpected retrieval bug.
  {id:'deliberate-capacity-overflow',expectedCapacityMiss:true,seed(put){
   const targets=Array.from({length:10},(_,i)=>put('章节预算共同线索 '+i,'章节预算共同线索。'+'章节桥接材料。'.repeat(210)+i));
   return {query:'章节预算共同线索',targets};
  }}
 ];
 const results=[];
 for(const scenario of scenarios){
  const store=openStore(':memory:');let key=0;
  try{
   const put=(title,body,extra={})=>store.memory.put('main',{kind:'detail',key:`stress.${key++}`,title,body,...extra});
   const {query,targets}=scenario.seed(put);let trace;
   const started=performance.now(),output=store.memory.context('main',query,{record:false,onTrace:t=>trace=t}),milliseconds=performance.now()-started;
   targets.forEach((target,i)=>results.push({id:`${scenario.id}-${i}`,category:scenario.id,split:'stress',expected:true,
    expectedCapacityMiss:!!scenario.expectedCapacityMiss,candidate:trace.candidates.some(c=>c.id===target.id),injected:output.some(c=>c.id===target.id),
    candidateCount:trace.candidates.length,injectedCount:output.length,
    targetDecisions:trace.decisions.filter(d=>d.id===target.id).map(({stage,reason,cost})=>({stage,reason,cost})),
    characters:JSON.stringify(output).length,milliseconds}));
  }finally{store.close();}
 }
 return {method:'synthetic-crowding-and-budget-stress-v1',
  note:'合成拥挤与预算压力回放；容量溢出案例故意超出 9,000 字符，用来验证预算漏失会被单独报告，不代表真实剧情漏失率。',
  summary:summarizeCases(results),scenarios:Object.fromEntries(scenarios.map(s=>[s.id,{expectedCapacityMiss:!!s.expectedCapacityMiss,...summarizeCases(results.filter(r=>r.category===s.id))}])),results};
}

// Node's readOnly flag also prevents creation of a missing file. query_only and
// a read transaction add explicit defense and a consistent view across queries.
export function readProductionBaseline(path,{semanticModel=null}={}){
 const db=new DatabaseSync(path,{readOnly:true});
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500; BEGIN');
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));
  for(const table of ['conversations','turns','story_cards','story_sources','story_evidence','story_card_lifecycle'])
   if(!tables.has(table))throw Error(`Required Roche table missing: ${table}`);
  const schema=digest(db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all());
  const conversations=db.prepare('SELECT id,persona_json FROM conversations WHERE deleted=0 ORDER BY created_at,id').all();
  const fingerprint=digest({schema,
   turns:db.prepare('SELECT id,seq,revision,status FROM turns ORDER BY seq').all(),
   cards:db.prepare('SELECT id,revision,status FROM story_cards ORDER BY id').all(),
   sources:db.prepare('SELECT id,fingerprint,valid,processed FROM story_sources ORDER BY id').all()});
  const stories=conversations.map((conversation,i)=>{
   const c=conversation.id,boundary=JSON.parse(conversation.persona_json||'{}').startSeq||0;
   const turns=db.prepare(`SELECT count(*) total,sum(status='complete') complete,sum(status='pending') pending,
    coalesce(sum(CASE WHEN user_deleted=0 THEN length(user_text) ELSE 0 END+CASE WHEN assistant_deleted=0 THEN length(assistant_text) ELSE 0 END),0) textCharacters
    FROM turns WHERE conversation_id=? AND seq>=?`).get(c,boundary);
   const statuses=Object.fromEntries(db.prepare('SELECT status,count(*) n FROM story_cards WHERE conversation=? GROUP BY status').all(c).map(r=>[r.status,r.n]));
   const activities=Object.fromEntries(db.prepare("SELECT coalesce(m.activity,'missing') activity,count(*) n FROM story_cards c LEFT JOIN story_card_lifecycle m ON m.card_id=c.id WHERE c.conversation=? AND c.status='active' GROUP BY coalesce(m.activity,'missing')").all(c).map(r=>[r.activity,r.n]));
   const sources=db.prepare(`SELECT count(*) valid,sum(processed=0) pending,
    sum(EXISTS(SELECT 1 FROM story_evidence e JOIN story_cards c ON c.id=e.card_id WHERE e.source_id=s.id AND c.conversation=s.conversation AND c.status='active')) linkedToActiveCard
    FROM story_sources s WHERE s.conversation=? AND s.valid=1`).get(c);
   const evidence=db.prepare(`SELECT count(*) activeWithoutEvidence FROM story_cards c WHERE c.conversation=? AND c.status='active'
    AND NOT EXISTS(SELECT 1 FROM story_evidence e WHERE e.card_id=c.id)`).get(c);
   const saved=tables.has('context_windows')?db.prepare('SELECT anchor,boundary FROM context_windows WHERE conversation=?').get(c):null;
   const retained=saved?.boundary===boundary?db.prepare(`SELECT count(*) turns,
    coalesce(sum(CASE WHEN user_deleted=0 THEN length(user_text) ELSE 0 END+CASE WHEN assistant_deleted=0 THEN length(assistant_text) ELSE 0 END),0) textCharacters
    FROM turns WHERE conversation_id=? AND seq>=? AND (status='complete' OR (status='failed' AND regenerating=1))`).get(c,saved.anchor):null;
   const coverage=sourceCoverage(db,c,{boundary,anchor:saved?.boundary===boundary?saved.anchor:0});
   // Inspect only index metadata/fingerprints. No vector inference or model load.
   const eligible=db.prepare(`SELECT c.id,c.revision,c.title,c.body,m.effective_text FROM story_cards c
    JOIN story_card_lifecycle m ON m.card_id=c.id WHERE c.conversation=? AND c.status='active' AND m.activity<>'cold'
    AND (c.kind<>'agreement' OR m.agreement_status<>'ended')
    AND NOT EXISTS(SELECT 1 FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=c.id AND (s.valid=0 OR s.conversation<>c.conversation))`).all(c);
   const models=tables.has('story_semantic_vectors')?[...new Set(db.prepare('SELECT model FROM story_semantic_vectors WHERE conversation=?').all(c).map(r=>r.model))]:[];
   if(semanticModel&&!models.includes(semanticModel))models.push(semanticModel);
   const indexes=tables.has('story_semantic_vectors')?models.map(model=>{
    const index=new Map(db.prepare('SELECT card_id,revision,fingerprint FROM story_semantic_vectors WHERE conversation=? AND model=?').all(c,model).map(r=>[r.card_id,r]));
    const ready=eligible.filter(card=>{const v=index.get(card.id);return v&&v.revision===card.revision&&v.fingerprint===embeddingFingerprint(card);}).length;
    return {model,selected:semanticModel?model===semanticModel:null,eligible:eligible.length,ready,notReady:eligible.length-ready};
   }):[];
   return {story:`story-${String(i+1).padStart(3,'0')}`,turns:{...turns,complete:turns.complete||0,pending:turns.pending||0},
    cards:{statuses,activities,...evidence},sources:{...sources,pending:sources.pending||0,linkedToActiveCard:sources.linkedToActiveCard||0},
    persistedWindow:retained?{...retained,hasCurrentBoundary:true}:null,
    beforeWindow:{sourceCount:coverage.sourceCount,pending:coverage.pending,withEvidence:coverage.withEvidence,processedWithoutEvidence:coverage.processedWithoutEvidence},semanticIndexes:indexes};
  });
  const guard={readOnly:true,queryOnly:db.prepare('PRAGMA query_only').get().query_only===1,
   mode:'single-read-transaction',openStoreUsed:false,modelWorkersStarted:false,paidCalls:0};
  db.exec('ROLLBACK');
  return {method:'readonly-anonymous-inventory-v1',datasetFingerprint:fingerprint,guard,stories,
   notes:['不包含标题、原文、提示词、证据引文、角色名或数据库内的故事/卡片标识。',
    'processedWithoutEvidence 不是漏记数量：寒暄、重复、非事实片段或仅关联已归档卡都会计入。',
    '没有证据的手工卡可以合法存在；该计数本身不代表错误。',
    'persistedWindow 是数据库中锚点之后的已存档文本概况，可能包括最后一次回复；不等于某一轮的实际请求 Token 数，也不含附件。',
    '索引 ready 只证明模型名称、卡片修订和内容指纹一致；不证明实时语义检索质量或服务当前可用。']};
 }finally{db.close();}
}

export function buildBaseline({dbPath=null,semanticModel=null,synthetic=true}={}){
 return {format:'roche-memory-baseline-v1',createdAt:new Date().toISOString(),
  limits:{paidCalls:0,localModelInference:false,realStoryQuestions:0,modelAnswerEvaluation:false},
  ...(synthetic?{synthetic:runSyntheticBaseline(),budgetStress:runBudgetStressBaseline()}:{}),
  ...(dbPath?{production:readProductionBaseline(dbPath,{semanticModel})}:{})};
}
export async function runPrivateStoryBaseline(dbPath,fixture){
 if(fixture?.format!=='roche-private-memory-cases-v1'||!Array.isArray(fixture.cases)||!fixture.cases.length)throw Error('Invalid private case manifest');
 const labels=new Set();
 for(const item of fixture.cases){
  if(!/^[A-Z0-9_-]{1,40}$/i.test(item.id)||labels.has(item.id)||typeof item.conversation!=='string'||typeof item.query!=='string'||!item.query.trim()||!Array.isArray(item.expectedCards)||!item.expectedCards.length||item.expectedCards.some(c=>typeof c.id!=='string'||!Number.isInteger(c.revision)))throw Error('Invalid private case');
  labels.add(item.id);
 }
 const directory=mkdtempSync(join(tmpdir(),'roche-private-replay-')),path=join(directory,'replay.sqlite');
 let store;
 try{
  // SQLite's online backup includes committed WAL contents. Never use a raw
  // main-file copy, immutable=1 or openStore against a production database.
  const source=new DatabaseSync(dbPath,{readOnly:true});
  try{source.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500');await backup(source,path);}finally{source.close();}
  store=openStore(path); // All installs/reconciliation happen in the temp clone.
  const results=[];
  for(const item of fixture.cases){
   const cards=new Map(store.memory.list(item.conversation).map(c=>[c.id,c]));
   const verified=item.expectedCards.filter(reference=>{const card=cards.get(reference.id);return card?.status==='active'&&card.revision===reference.revision;});
   let trace;const started=performance.now();
   const output=store.memory.context(item.conversation,item.query,{record:false,onTrace:t=>trace=t});
   const ranks=verified.map(c=>trace.candidates.findIndex(h=>h.id===c.id)+1).filter(Boolean);
   const candidate=ranks.length>0,injected=verified.some(c=>output.some(h=>h.id===c.id));
   results.push({id:item.id,category:item.category||'annotated',split:'reviewed-real-story',expected:true,
    expectedReferences:item.expectedCards.length,currentReferences:verified.length,annotationCurrent:verified.length===item.expectedCards.length,
    candidate,injected,bestCandidateRank:ranks.length?Math.min(...ranks):null,
    candidateCount:trace.candidates.length,injectedCount:output.length,
    targetDecisions:trace.decisions.filter(d=>verified.some(c=>c.id===d.id)).map(({stage,reason,cost})=>({stage,reason,cost})),
    characters:JSON.stringify(output).length,milliseconds:performance.now()-started});
  }
  const current=results.filter(r=>r.annotationCurrent);
  return {method:'reviewed-real-story-lexical-ablation-v1',fixtureFingerprint:digest(fixture),cases:results.length,
   annotationCurrent:current.length,staleAnnotations:results.length-current.length,summary:summarizeCases(current),
   guard:{sourceReadOnly:true,sqliteOnlineBackup:true,openStoreOnlyOnTemporaryClone:true,temporaryCloneRemoved:true,modelWorkersStarted:false,paidCalls:0},
   notes:['本地人工核对过的真实剧情问题；问题、标题、期望卡ID仅存在私有清单中，不进入本报告。',
    '每题是一组可接受目标卡，任意一张进入候选/注入即记命中；不同卡涉及的细节是否全部送达未在此逐事实判分。',
    '这是关闭 BGE、重排和扩写的词法与预算消融；不能当作正式混合检索准确率，更未验证生成模型使用了记忆。',
    '临时克隆会运行现有协调与失效判断；修订已变化的标注单列为 staleAnnotations，不混入召回率。',
    '调用 memory.context(record:false)，保留当前场景与卡片预算；没有注入一条虚构新发言，所以未模拟最新回复的场景辅助检索或覆盖片段。'],results};
 }finally{
  store?.close();
  // The resolved target is the exact unique directory just created in tmpdir.
  if(!resolve(directory).startsWith(resolve(tmpdir())+'\\')&&!resolve(directory).startsWith(resolve(tmpdir())+'/'))throw Error('Unexpected temporary replay directory');
  rmSync(directory,{recursive:true,force:true});
 }
}
async function main(){
 const options={};let out;
 for(let i=2;i<process.argv.length;i++){
  const arg=process.argv[i];
  if(arg==='--db')options.dbPath=process.argv[++i];
  else if(arg==='--semantic-model')options.semanticModel=process.argv[++i];
  else if(arg==='--production-only')options.synthetic=false;
  else if(arg==='--private-cases')options.privateCases=process.argv[++i];
  else if(arg==='--out')out=process.argv[++i];
  else throw Error('Usage: node scripts/memory-baseline.mjs [--db DATABASE] [--semantic-model MODEL] [--private-cases LOCAL.json] [--production-only] [--out RESULT.json]');
  if(['--db','--semantic-model','--private-cases','--out'].includes(arg)&&!process.argv[i])throw Error('Missing option value');
 }
 if(options.synthetic===false&&!options.dbPath)throw Error('--production-only requires --db');
 if(options.privateCases&&!options.dbPath)throw Error('--private-cases requires --db');
 if(out&&options.dbPath){
  const dbPath=realpathSync(options.dbPath).toLowerCase(),outPath=(existsSync(out)?realpathSync(out):resolve(out)).toLowerCase();
  if([dbPath,dbPath+'-wal',dbPath+'-shm',dbPath+'-journal'].includes(outPath))throw Error('Report must not overwrite the database or its sidecars');
 }
 if(out&&options.privateCases&&resolve(out).toLowerCase()===resolve(options.privateCases).toLowerCase())throw Error('Report must not overwrite private cases');
 const result=buildBaseline(options);
 if(options.privateCases)result.reviewedStory=await runPrivateStoryBaseline(options.dbPath,JSON.parse(readFileSync(options.privateCases,'utf8')));
 const json=JSON.stringify(result,null,2)+'\n';
 if(out){mkdirSync(dirname(resolve(out)),{recursive:true});writeFileSync(out,json);console.log(JSON.stringify({written:resolve(out),synthetic:result.synthetic?.summary,productionStories:result.production?.stories.length},null,2));}
 else console.log(json);
 if(result.synthetic?.results.some(r=>r.characters>9000||(!r.expected&&(r.candidate||r.injected))))process.exitCode=1;
 if(result.budgetStress?.results.some(r=>r.characters>9000||(!r.expectedCapacityMiss&&(!r.candidate||!r.injected))))process.exitCode=1;
 if(result.reviewedStory?.staleAnnotations)process.exitCode=1;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
