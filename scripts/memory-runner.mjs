// Memory retrieval runner (docs/memory-runner-contract.md, spec 9.2).
// Runs Roche's own retrieval/context assembly on a TEMPORARY CLONE of the given
// snapshot and reports IDs, versions, fingerprints and decisions only. It never
// reads gold labels, scores answers, calls paid models or writes the input file.
import {DatabaseSync,backup} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,realpathSync,existsSync,createReadStream,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {openStore} from '../server/store.mjs';
import {indexedCards,hasRetrievalQuery} from '../server/memory-index.mjs';
import {memoryWords} from '../server/memory-ranking.mjs';
import {configuredSemantic} from '../server/local-semantic.mjs';
import {memoryPolicies} from '../server/memory-policy.mjs';
import {embeddingText} from '../server/memory-shadow.mjs';

export const runnerVersion='0.9.0';
export const inputFormat='roche-memory-runner-input-v1',outputFormat='roche-memory-runner-output-v1';
// Policies come from server/memory-policy.mjs: baseline (1849c86), stage1
// (every stage-one feature, for evaluation) and live (what runs in chat).
// Each result names the policy version and its feature switches.
const policies=memoryPolicies;
const modes=['lexical','semantic','hybrid','final','directory'],purposes=['chat','deep-recall'],productionBudget=9000;
const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const root=fileURLToPath(new URL('../',import.meta.url));
const ms=start=>+(performance.now()-start).toFixed(2);

export function validateInput(input){
 if(input?.format!==inputFormat||!Array.isArray(input.cases)||!input.cases.length)throw Error('输入格式应为 '+inputFormat+'，且 cases 非空。');
 const ids=new Set();
 for(const c of input.cases){
  if(typeof c.caseId!=='string'||!c.caseId||c.caseId.length>80||ids.has(c.caseId))throw Error('caseId 缺失、过长或重复。');ids.add(c.caseId);
  if(typeof c.conversation!=='string'||!c.conversation)throw Error('conversation 缺失：'+c.caseId);
  if(typeof c.query!=='string'||!c.query.trim())throw Error('query 为空：'+c.caseId);
  if(c.context!=null&&(typeof c.context!=='object'||(c.context.sceneTurnId!=null&&typeof c.context.sceneTurnId!=='string')||(c.context.previousAssistantTail!=null&&typeof c.context.previousAssistantTail!=='string')))throw Error('context 只能含 sceneTurnId 与 previousAssistantTail 字符串：'+c.caseId);
  if(c.asOf!=null&&(typeof c.asOf!=='object'||!Number.isInteger(c.asOf.turnSeq)||c.asOf.turnSeq<0))throw Error('asOf 只能为 null 或 {turnSeq:非负整数}：'+c.caseId);
  if(c.purpose!=null&&!purposes.includes(c.purpose))throw Error('purpose 只能为 chat 或 deep-recall：'+c.caseId);
  if(c.budget!=null&&!Number.isInteger(c.budget?.characters))throw Error('budget 只能为 null 或 {characters:整数}：'+c.caseId);
 }
 return input;
}

function lifecycleRevision(db,id){return db.prepare('SELECT revision FROM story_card_lifecycle WHERE card_id=?').get(id)?.revision??null;}
function temperature(db,id){const r=db.prepare('SELECT activity FROM story_card_lifecycle WHERE card_id=?').get(id);return r?.activity==='cold'?'cold':r?.activity==='pinned'?'pinned':'normal';}
// CX-005(2): completed/cancelled plans and ended agreements are history;
// needs-check plans are warnings. Read from the lifecycle, not the rendering.
function statusLabel(db,id){const r=db.prepare('SELECT c.kind,m.plan_status,m.agreement_status FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id WHERE c.id=?').get(id);
 return !r?null:r.kind==='plan'&&['completed','cancelled'].includes(r.plan_status)?'history':r.kind==='plan'&&r.plan_status==='needs_review'?'warning':r.kind==='agreement'&&r.agreement_status==='ended'?'history':null;}
function endedAgreement(db,id){return Boolean(db.prepare("SELECT 1 FROM story_cards c JOIN story_card_lifecycle m ON m.card_id=c.id WHERE c.id=? AND c.kind='agreement' AND m.agreement_status='ended'").get(id));}
function sources(db,id){return db.prepare('SELECT s.id,s.fingerprint FROM story_evidence e JOIN story_sources s ON s.id=e.source_id WHERE e.card_id=? AND s.valid=1 ORDER BY s.position,s.id').all(id).map(s=>({id:s.id,fingerprint:s.fingerprint}));}
function cardRef(db,row){const isCard=typeof row?.id==='string'&&db.prepare('SELECT 1 FROM story_cards WHERE id=?').get(row.id);return isCard?{kind:'card',id:row.id,revision:row.revision??db.prepare('SELECT revision FROM story_cards WHERE id=?').get(row.id).revision,lifecycleRevision:lifecycleRevision(db,row.id)}:{kind:'context',id:String(row?.id??'')};}
const empty=(caseId,status,reason)=>({caseId,status,reason,degradations:[],path:null,latencyMs:0,timings:{},raw:[],probe:null,eligible:[],excluded:[],delivered:[],budget:null,semantic:null});

// One case. `semantic` says whether a local embedder is attached to the store.
// Every mode runs the production context() so candidates are the ones it used.
export async function runCase(store,db,item,{mode='final',policy='baseline',semantic=false,components={}}={}){
 if(!policies[policy])return empty(item.caseId,'unsupported','policy_not_implemented');
 if(!modes.includes(mode))return empty(item.caseId,'error','unknown_mode');
 if((mode==='semantic'||mode==='hybrid')&&!semantic)return empty(item.caseId,'unsupported','semantic_not_configured');
 if(item.budget&&item.budget.characters!==productionBudget)return empty(item.caseId,'unsupported','budget_override_not_supported');
 if(!db.prepare('SELECT 1 FROM conversations WHERE id=? AND deleted=0').get(item.conversation))return empty(item.caseId,'error','unknown_conversation');
 const c=item.conversation,P=policies[policy],started=performance.now(),timings={};
 // A scene turn reproduces production (previous reply + bookmark + coverage);
 // a supplied tail is an approximation without coverage.
 const sceneTurnId=item.context?.sceneTurnId||null,sceneTail=sceneTurnId?null:item.context?.previousAssistantTail||null;
 // A scene turn after the cut would bring later story into the query.
 const asOf=item.asOf??null;if(asOf&&sceneTurnId&&(db.prepare('SELECT seq FROM turns WHERE id=?').get(sceneTurnId)?.seq??-1)>asOf.turnSeq)return empty(item.caseId,'error','scene_turn_after_as_of');
 // Directory mode (stage four, S4-4): the story timeline tool's search at the case's cut,
 // under the policy's directory and secret switches. IDs only: which scenes matched, by
 // their title or by the titles of the memories in them, and which cards each holds.
 if(mode==='directory'){
  const t0=performance.now(),cut=asOf?(asOf.turnSeq+1)*10000000:null;
  const r=store.memory.timeline(c,{query:item.query},{directory:Boolean(P.directory),hideSecrets:Boolean(P.directory||P.knowledge),cut,ids:true});
  return {...empty(item.caseId,'ok',null),latencyMs:ms(t0),directory:{totalStages:r.totalStages,matchedStages:r.matchedStages,matches:r.allMatches}};
 }
 const {query:q,path}=store.memory.retrievalQuery(c,item.query,{sceneTurnId,sceneTail});
 if(path==='scene-turn-unavailable')return {...empty(item.caseId,'error','scene_turn_unavailable'),path};
 // Every reason is kept; status is degraded when any component did not run as
 // configured. reason is the first one, for backward compatibility.
 const degradations=[];let hits=null,t;
 if(semantic&&mode!=='lexical'){
  // CX-005(1): an index missing vectors cannot count as "searched, no match".
  const index=store.memorySemantic.status(c,{includeCold:P.cold});if(index.enabled&&index.ready<index.total)degradations.push('semantic_index_incomplete');
  // CX-005(3): a component the configuration asked for but that did not load.
  // A deliberate ablation (--rerank off) is not a failure even if loading failed too.
  for(const [name,x] of Object.entries(components))if(x.requested&&!x.loaded&&!x.disabledBy)degradations.push(name+'_not_loaded');
  // Same raw text production embeds (memoryQuery or the user's words).
  t=performance.now();hits=await store.memorySemantic.search(c,item.query,{policy});timings.semanticMs=ms(t);
  if(!hits&&memoryWords(item.query).length)degradations.unshift('semantic_unavailable');
  else if(hits?.rerank?.state==='unavailable')degradations.unshift('rerank_unavailable');
 }else if(mode==='final')degradations.push('semantic_not_configured');
 const status=degradations.length?'degraded':'ok',reason=degradations[0]||null;
 let trace;t=performance.now();
 const output=store.memory.context(c,item.query,{sceneTurnId,sceneTail,record:false,policy,semantic:hits||undefined,asOf,onTrace:x=>trace=x});timings.assemblyMs=ms(t);
 const raw=[],excluded=[];
 if(mode!=='semantic')raw.push(...trace.candidates.map((r,i)=>({...cardRef(db,r),route:'lexical',rank:i+1})));
 if(hits)raw.push(...hits.candidates.map((r,i)=>({...cardRef(db,r),route:'semantic',rank:i+1})));
 // Baseline hides cold cards inside the index query, so a separate probe with
 // cold included shows what the policy kept out. It is not an assembly input.
 let probe=null;
 // asOf: cards written after the cut are reported, never eligible.
 for(const id of trace.asOf?.excluded||[])excluded.push({id,reason:'after_as_of'});
 if(!P.cold&&mode!=='semantic'&&hasRetrievalQuery(q,{db,conversation:c})){
  t=performance.now();const rows=indexedCards(db,c,q,80,{includeCold:true});timings.probeMs=ms(t);
  probe={includeCold:true,limit:80,candidates:rows.map((r,i)=>({id:r.id,rank:i+1}))};
  const actual=new Set(trace.candidates.map(r=>r.id));
  for(const r of rows)if(!actual.has(r.id)){
   if(temperature(db,r.id)==='cold')excluded.push({id:r.id,reason:'cold_by_policy',via:'probe'});
   else if(endedAgreement(db,r.id))excluded.push({id:r.id,reason:'ended_not_requested',via:'probe'});
  }
 }
 if(hits){const verified=new Set((trace.semantic?.candidates||[]).map(x=>x.id));for(const h of hits.candidates)if(!verified.has(h.id))excluded.push({id:h.id,reason:'stale_version',route:'semantic'});}
 const ranked=mode==='semantic'?trace.semantic?.candidates||[]:trace.ranked;
 const eligible=ranked.map(r=>{const label=statusLabel(db,r.id);return {...cardRef(db,r),temperature:temperature(db,r.id),...(label?{label}:{})};});
 const semanticInfo=hits?{model:hits.model,milliseconds:hits.milliseconds,candidates:hits.candidates.length,
  rerank:hits.rerank?{state:hits.rerank.state,reason:hits.rerank.reason??null,considered:hits.rerank.considered,examined:hits.rerank.examined,calls:hits.rerank.calls??null,
   skipped:hits.rerank.skipped??null,rejected:(hits.rerank.rejected||[]).length,expanded:Boolean(hits.rerank.expanded),expander:hits.rerank.expander??null,milliseconds:hits.rerank.milliseconds??null}:null}:null;
 const result={caseId:item.caseId,status,reason,degradations,path,...(trace.asOf?{asOf:{turnSeq:trace.asOf.turnSeq,excludedAfter:trace.asOf.excluded.length,scene:trace.asOf.scene}}:{}),...(trace.entities?{entityHints:trace.entities.length,entityCandidates:trace.entityCandidates}:{}),...(trace.aliases?{aliasGroups:trace.aliases.groups.length,aliasAmbiguous:trace.aliases.ambiguous,aliasVersion:trace.aliases.version}:{}),
  // Stage two (knowledge switch): IDs, versions and counts only, never names or text.
  ...(trace.knowledge?{knowledge:{people:trace.knowledge.people.length,secrets:trace.knowledge.secrets,claims:trace.knowledge.claims,unrecorded:trace.knowledge.unrecorded,needsReview:trace.knowledge.needsReview,overflow:trace.knowledge.overflow,delivered:trace.decisions.some(d=>d.stage==='knowledge'&&d.reason==='included')}}:{}),latencyMs:0,timings,raw,probe,eligible,excluded,delivered:[],budget:null,semantic:semanticInfo};
 if(mode==='final'){
  const byId=new Map(output.map(o=>[o.id,o]));
  // The commitment hint is one context item; each commitment it names is also
  // listed, so a full line and a recall-only pointer can be scored apart.
  result.delivered=trace.decisions.filter(d=>d.reason==='included').flatMap(d=>{const item=byId.get(d.id),ref=cardRef(db,{id:d.id,revision:d.revision});
   const entry={...ref,stage:d.stage,label:(ref.kind==='card'&&statusLabel(db,d.id))||'current',rendering:d.stage==='commitments'?'lines':'full',cost:d.cost,renderedFingerprint:item?digest(item):null,sources:ref.kind==='card'?sources(db,d.id):[]};
   if(d.stage!=='commitments')return [entry];
   return [entry,...(trace.commitments?.lines||[]).map(l=>({...cardRef(db,{id:l.id,revision:l.revision}),stage:'commitments',label:'current',rendering:l.form,cost:null,renderedFingerprint:null,sources:sources(db,l.id)}))];});
  if(trace.commitments){const c=trace.commitments;result.commitments={total:c.total,asCards:c.cards.length,lines:c.lines.filter(l=>l.form==='line').length,
   recallOnly:c.lines.filter(l=>l.form==='recall-only').length,overflow:c.overflow,delivered:result.delivered.some(x=>x.stage==='commitments')};}
  result.budget={unit:'characters',limit:productionBudget,used:trace.characters,dropped:trace.decisions.filter(d=>d.reason!=='included').map(d=>({id:d.id,stage:d.stage,reason:d.reason}))};
  if((item.purpose||'chat')==='deep-recall')result.toolRecall=store.memory.recall(c,item.query,8,{includeCold:true}).map(r=>cardRef(db,r));
 }
 result.latencyMs=ms(started);
 return result;
}

// Sequential: the local embedding worker serves one request at a time.
export async function runCases(store,db,input,options={}){
 validateInput(input);const results=[];
 for(const item of input.cases){try{results.push(await runCase(store,db,item,options));}catch{results.push(empty(item.caseId,'error','runtime_error'));}}
 const count=s=>results.filter(r=>r.status===s).length;
 return {results,summary:{total:results.length,supported:count('ok')+count('degraded'),unsupported:count('unsupported'),degraded:count('degraded'),errors:count('error')}};
}

function fileDigest(path){return new Promise((ok,fail)=>{const h=createHash('sha256');createReadStream(path).on('data',d=>h.update(d)).on('end',()=>ok('sha256:'+h.digest('hex'))).on('error',fail);});}
function commit(){try{return execFileSync('git',['-c','safe.directory=*','rev-parse','--short','HEAD'],{cwd:root,encoding:'utf8'}).trim();}catch{return null;}}
// Accepts the semantic directory or its config.json. Local workers only.
async function localSemantic(path,rerank){
 const directory=statSync(path).isDirectory()?path:dirname(path),config=join(directory,'config.json');
 const embedder=configuredSemantic(directory);if(!embedder)throw Error('语义配置不存在或未启用：'+config);
 const settings=JSON.parse(readFileSync(config,'utf8')),manifest=join(settings.modelDirectory||join(directory,'model'),'manifest.json');
 // configuredSemantic drops an optional component that fails to load; report
 // requested vs loaded vs active so a load failure is never read as "off".
 const requestedReranker=settings.family==='bge-m3'&&settings.reranker?.enabled===true;
 const components={reranker:{requested:requestedReranker,loaded:Boolean(embedder.reranker),active:Boolean(embedder.reranker)&&rerank!=='off',model:embedder.reranker?.model||null},
  expander:{requested:requestedReranker&&settings.queryExpansion?.enabled===true,loaded:Boolean(embedder.queryExpansion),active:Boolean(embedder.queryExpansion)&&rerank!=='off',model:embedder.queryExpansion?.model||null}};
 if(rerank==='off'){embedder.reranker=null;embedder.queryExpansion=null;for(const x of Object.values(components))if(x.requested||x.loaded)x.disabledBy='runner';}
 // Fixed warm-up text so the first case is not charged model start-up time.
 const warmup={},w=async(name,run)=>{const t=performance.now();try{await run();warmup[name]=ms(t);}catch{warmup[name]='failed';}};
 await w('embedding',()=>embedder.embedChunks(['预热'],{kind:'query'}));
 // Documents use the card text format; a malformed request would trip the
 // reranker's 30-second cooldown and leave the first cases unreviewed.
 if(embedder.reranker)await w('reranker',()=>embedder.reranker.score('预热',[{text:embeddingText({title:'预热',body:''}),chunk:0},{text:embeddingText({title:'备用',body:''}),chunk:0}],{timeoutMs:15000}));
 if(embedder.queryExpansion)await w('expander',()=>embedder.queryExpansion.expand('预热',{timeoutMs:120000}));
 return {embedder,components,environment:{semantic:'configured',components,semanticModel:embedder.model,reranker:embedder.reranker?.model||null,expander:embedder.queryExpansion?.model||null,rerank,
  configFingerprint:await fileDigest(config),modelManifest:existsSync(manifest)?await fileDigest(manifest):null,warmup}};
}

export async function runSnapshot(dbPath,input,{mode='final',policy='baseline',semanticConfig=null,rerank='on',indexMissing=false}={}){
 validateInput(input);
 const source=realpathSync(resolve(dbPath));
 if(existsSync(join(root,'data','roche-limit.sqlite'))&&source===realpathSync(join(root,'data','roche-limit.sqlite')))throw Error('拒绝直接使用正式库；请提供备份快照。');
 const directory=mkdtempSync(join(tmpdir(),'roche-memory-runner-')),clone=join(directory,'clone.sqlite');
 let store,db,local=null;
 try{
  const reader=new DatabaseSync(source,{readOnly:true});
  try{reader.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500');await backup(reader,clone);}finally{reader.close();}
  if(semanticConfig)local=await localSemantic(semanticConfig,rerank);
  store=openStore(clone,{semantic:local?.embedder||null});db=new DatabaseSync(clone);
  const environment=local?{...local.environment,index:{}}:{semantic:'not_configured',semanticModel:null,reranker:null,expander:null};
  if(local)for(const c of new Set(input.cases.map(x=>x.conversation))){
   if(!db.prepare('SELECT 1 FROM conversations WHERE id=? AND deleted=0').get(c))continue;
   // Vectors are written to the temporary clone only.
   const includeCold=Boolean(policies[policy]?.cold),before=store.memorySemantic.status(c,{includeCold});let indexedNow=0;
   if(indexMissing)for(;;){const r=await store.memorySemantic.indexBatch(c,64,{includeCold});if(r.busy||!r.indexed)break;indexedNow+=r.indexed;}
   const after=store.memorySemantic.status(c,{includeCold});
   environment.index[c]={total:after.total,readyBefore:before.ready,ready:after.ready,indexedNow};
  }
  const {results,summary}=await runCases(store,db,input,{mode,policy,semantic:Boolean(local),components:local?.components||{}});
  return {format:outputFormat,
   runner:{version:runnerVersion,codeCommit:commit(),mode,policy,policyVersion:policies[policy]?.name??null,features:policies[policy]?{cold:policies[policy].cold,commitments:policies[policy].commitments,entities:policies[policy].entities,aliases:policies[policy].aliases,participants:policies[policy].participants,knowledge:policies[policy].knowledge,knowledgeProposals:policies[policy].knowledgeProposals,stableCore:policies[policy].stableCore,directory:policies[policy].directory}:null},
   environment:{...environment,budgetUnit:'characters (not tokens)'},
   snapshot:{fingerprint:await fileDigest(source)},summary,results,
   guard:{sourceReadOnly:true,temporaryClone:true,paidCalls:0,modelWorkersStarted:Boolean(local),modelWorkers:local?'local only':'none'}};
 }finally{try{db?.close();}catch{}try{store?.close();}catch{}try{local?.embedder.close();}catch{}rmSync(directory,{recursive:true,force:true});}
}

function args(argv){const out={};for(let i=0;i<argv.length;i+=2){if(!argv[i].startsWith('--'))throw Error('参数格式：--名称 值');out[argv[i].slice(2)]=argv[i+1];}return out;}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const a=args(process.argv.slice(2));
 if(!a.db||!a.cases||!a.out)throw Error('用法：node scripts/memory-runner.mjs --db <快照> --cases <输入.json> --out <输出.json> [--mode final|lexical|semantic|hybrid] [--policy baseline|stage1|live] [--semantic-config <语义目录或 config.json>] [--rerank on|off] [--index-missing on|off]');
 const report=await runSnapshot(a.db,JSON.parse(readFileSync(a.cases,'utf8')),{mode:a.mode||'final',policy:a.policy||'baseline',
  semanticConfig:a['semantic-config']||null,rerank:a.rerank==='off'?'off':'on',indexMissing:a['index-missing']==='on'});
 writeFileSync(a.out,JSON.stringify(report,null,1));
 console.log(JSON.stringify({out:a.out,...report.summary,environment:{semantic:report.environment.semantic,index:report.environment.index}}));
}
