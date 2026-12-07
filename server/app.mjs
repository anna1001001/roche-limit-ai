import {createSummaryTranslator} from './summary-translation.mjs';
import {createViewportDiagnostics} from './viewport-diagnostics.mjs';
import {openWechat} from './wechat-store.mjs';
import {createWechat} from './wechat.mjs';
import {uploadLimits} from '../public/upload-limits.js';
import {createPhone} from './phone.mjs';
import {guardBackgroundTask} from './background-task.mjs';
import {toMessageView,attachmentResource,detailView} from './message-view.mjs';
import {createSpaceReview,createReviewSession} from './space-review.mjs';
import {createSubscriptionQuota} from './subscription-quota.mjs';
import {createCurator} from './memory-curator.mjs';
import {cacheMetrics} from './cache-plan.mjs';
import {readOffice} from './office.mjs';
import {thinkingOptions,googleReasoningOptions} from './capabilities.mjs';
import {googleModels,isGoogleModel} from './google-models.mjs';
import {costBreakdown} from './budget.mjs';
import {entryUpdateToken,toolsUpdateToken,memoryUpdateGroups} from './updates.mjs';
import {validateMode,conversationMode,modeChoices} from './modes.mjs';
import {createReverse} from './reverse.mjs';
import {createNearby} from './nearby.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { streamReply, ChatError, listModels } from './anthropic.mjs';
import { validateEntry, converse,toolDefinitions } from './space.mjs';
import {memoryPolicies,livePolicy} from './memory-policy.mjs';
// Vectors must cover whatever the live policy can retrieve (cold cards included).
const liveIndex={includeCold:memoryPolicies[livePolicy].cold};
import { createProactive } from './proactive.mjs';
import {createEveningWriting,eveningWritingTrigger} from './evening-writing.mjs';
import {listOpenaiModels,openaiEffort} from './openai.mjs';
import {checkApipodKey} from './apipod.mjs';
import {dateRange,anniversaryLabel} from '../public/date-utils.js';
import {createAccess} from './access.mjs';
import {validateAttachment} from './attachments.mjs';
import {taskModel,validateTaskSettings,validateWritingSchedule} from './task-policy.mjs';
import {filterArtifactEntries} from './identity.mjs';
import {budgetReport,budgetedProvider,melbourneDay} from './budget.mjs';
import {createWeather} from './weather.mjs';
import {createCameraBroker,homeCameraAvailable,resolveCameraTarget} from './camera.mjs';
import {createSpeech} from './speech.mjs';
import {createVideoTranscription} from './video-transcription.mjs';
import {guardVideoRequest} from './video-attachments.mjs';
import {createSubscriptionHealth} from './subscription-health.mjs';
import {checkAuth} from './subscription.mjs';
import {subscriptionUsageView} from './subscription-usage-view.mjs';
import {burdenKind} from './memory-burden.mjs';

const publicRoot = new URL('../public/', import.meta.url);
const assets = new Map([
 ['/conversation-hub.js',['conversation-hub.js','text/javascript; charset=utf-8']],
 ['/conversation-hub.css',['conversation-hub.css','text/css; charset=utf-8']],
 ['/story-scope.js',['story-scope.js','text/javascript; charset=utf-8']],
 ['/i18n-writing-invitations.js',['i18n-writing-invitations.js','text/javascript; charset=utf-8']],
 ['/i18n.js',['i18n.js','text/javascript; charset=utf-8']],
 ['/i18n-chat.js',['i18n-chat.js','text/javascript; charset=utf-8']],
 ['/i18n-memory.js',['i18n-memory.js','text/javascript; charset=utf-8']],
 ['/i18n-settings.js',['i18n-settings.js','text/javascript; charset=utf-8']],
 ['/i18n-space.js',['i18n-space.js','text/javascript; charset=utf-8']],
 ['/i18n-media.js',['i18n-media.js','text/javascript; charset=utf-8']],
 ['/uuid.js',['uuid.js','text/javascript; charset=utf-8']],
 ['/viewport-diagnostics.js',['viewport-diagnostics.js','text/javascript; charset=utf-8']],
 ['/wechat.js',['wechat.js','text/javascript; charset=utf-8']],
 ['/wechat.css',['wechat.css','text/css; charset=utf-8']],
 ['/call-history.js',['call-history.js','text/javascript; charset=utf-8']],
  ['/phone.js',['phone.js','text/javascript; charset=utf-8']],
  ['/phone-turns.js',['phone-turns.js','text/javascript; charset=utf-8']],
 ['/speech.js',['speech.js','text/javascript; charset=utf-8']],
 ['/speech.css',['speech.css','text/css; charset=utf-8']],
 ['/openai-settings.js',['openai-settings.js','text/javascript; charset=utf-8']],
 ['/google-settings.js',['google-settings.js','text/javascript; charset=utf-8']],
 ['/thinking.js',['thinking.js','text/javascript; charset=utf-8']],
 ['/thinking.css',['thinking.css','text/css; charset=utf-8']],
 ['/statistics.js',['statistics.js','text/javascript; charset=utf-8']],
 ['/statistics.css',['statistics.css','text/css; charset=utf-8']],
 ['/plot-threads.js',['plot-threads.js','text/javascript; charset=utf-8']],
 ['/plot-threads.css',['plot-threads.css','text/css; charset=utf-8']],
 ['/journal.js',['journal.js','text/javascript; charset=utf-8']],
 ['/journal.css',['journal.css','text/css; charset=utf-8']],
 ['/memory-capture.js',['memory-capture.js','text/javascript; charset=utf-8']],
 ['/memory-ui.js',['memory-ui.js','text/javascript; charset=utf-8']],
 ['/memory-identity.js',['memory-identity.js','text/javascript; charset=utf-8']],
 ['/memory-knowledge.js',['memory-knowledge.js','text/javascript; charset=utf-8']],
 ['/memory.css',['memory.css','text/css; charset=utf-8']],

 ['/burst.js',['burst.js','text/javascript; charset=utf-8']],
 ['/modes.js',['modes.js','text/javascript; charset=utf-8']],
 ['/modes.css',['modes.css','text/css; charset=utf-8']],
 ['/polish.css',['polish.css','text/css; charset=utf-8']],
 ['/updates.js',['updates.js','text/javascript; charset=utf-8']],
 ['/location-map.js',['location-map.js','text/javascript; charset=utf-8']],
 ['/location-map.css',['location-map.css','text/css; charset=utf-8']],
 ['/vendor/leaflet.js',['vendor/leaflet.js','text/javascript; charset=utf-8']],
 ['/vendor/leaflet.css',['vendor/leaflet.css','text/css; charset=utf-8']],
  ['/drafts.js', ['drafts.js','text/javascript; charset=utf-8']],
  ['/task-settings.js', ['task-settings.js','text/javascript; charset=utf-8']],
  ['/chat-interaction.js', ['chat-interaction.js','text/javascript; charset=utf-8']],
  ['/chat-interaction.css', ['chat-interaction.css','text/css; charset=utf-8']],
  ['/position.js', ['position.js','text/javascript; charset=utf-8']],
  ['/markdown.js', ['markdown.js','text/javascript; charset=utf-8']],
  ['/markdown.css', ['markdown.css','text/css; charset=utf-8']],
  ['/vendor/marked.js', ['vendor/marked.js','text/javascript; charset=utf-8']],
  ['/vendor/purify.js', ['vendor/purify.js','text/javascript; charset=utf-8']],
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/login', ['login.html', 'text/html; charset=utf-8']],
  ['/mobile.js', ['mobile.js', 'text/javascript; charset=utf-8']],
  ['/mobile.css', ['mobile.css', 'text/css; charset=utf-8']],
  ['/images.js', ['images.js', 'text/javascript; charset=utf-8']],
  ['/sky.js', ['sky.js', 'text/javascript; charset=utf-8']],
  ['/sky.css', ['sky.css', 'text/css; charset=utf-8']],
  ['/backdrop.css', ['backdrop.css', 'text/css; charset=utf-8']],
  ['/galaxy-backdrop.jpg', ['galaxy-backdrop.jpg', 'image/jpeg']],
  ['/chat-extras.js', ['chat-extras.js', 'text/javascript; charset=utf-8']],
  ['/upload-limits.js', ['upload-limits.js','text/javascript; charset=utf-8']],
 ['/videos.js', ['videos.js', 'text/javascript; charset=utf-8']],
 ['/video-policy.js', ['video-policy.js', 'text/javascript; charset=utf-8']],
 ['/subscription-alert.js', ['subscription-alert.js','text/javascript; charset=utf-8']],
 ['/subscription-usage.js', ['subscription-usage.js','text/javascript; charset=utf-8']],
 ['/subscription-alert.css', ['subscription-alert.css','text/css; charset=utf-8']],
  ['/camera.js', ['camera.js', 'text/javascript; charset=utf-8']],
  ['/chat-extras.css', ['chat-extras.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/settings.js', ['settings.js', 'text/javascript; charset=utf-8']],
  ['/avatar-crop.js', ['avatar-crop.js', 'text/javascript; charset=utf-8']],
  ['/space.js', ['space.js', 'text/javascript; charset=utf-8']],
  ['/date-utils.js', ['date-utils.js', 'text/javascript; charset=utf-8']],
  ['/space.css', ['space.css', 'text/css; charset=utf-8']],
  ['/app-logo.png', ['app-logo.png', 'image/png']],
  ['/galaxy.jpg', ['galaxy.jpg', 'image/jpeg']],
  ['/cozy.css', ['cozy.css', 'text/css; charset=utf-8']],
  ['/message-actions.js', ['message-actions.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/customize.css', ['customize.css', 'text/css; charset=utf-8']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/look.js', ['look.js', 'text/javascript; charset=utf-8']],
  ['/look.css', ['look.css', 'text/css; charset=utf-8']],
  ['/look-settings.js', ['look-settings.js', 'text/javascript; charset=utf-8']],
  ['/home.js', ['home.js', 'text/javascript; charset=utf-8']],
  ['/look-chat.js', ['look-chat.js', 'text/javascript; charset=utf-8']],
  ['/look-phono.js', ['look-phono.js', 'text/javascript; charset=utf-8']],
  ['/look-call.js', ['look-call.js', 'text/javascript; charset=utf-8']],
  ['/clawd-scenes.js', ['clawd-scenes.js', 'text/javascript; charset=utf-8']],
  ['/clawd-scene.css', ['clawd-scene.css', 'text/css; charset=utf-8']],
  ['/vendor/cormorant-garamond-italic.woff2', ['vendor/cormorant-garamond-italic.woff2', 'font/woff2']],
  ['/sounds/dialing.mp3', ['sounds/dialing.mp3', 'audio/mpeg']],
]);

export function createApp({ viewportDiagnostics=createViewportDiagnostics(), store, wechatDb=openWechat(), apiKey, apipodCredentials={has:()=>false,get:()=>''},openaiCredentials={has:()=>false,get:()=>''},googleCredentials={has:()=>false,get:()=>'',values:()=>[]},openaiVerifier=listOpenaiModels, model, provider = streamReply, modelProvider = listModels, mobile, speechOptions={}, translationDirectory=null, translateSummary=null, subscriptionAccounts=null,subscriptionVerifier=checkAuth,subscriptionHealth=subscriptionAccounts?.health||createSubscriptionHealth({credentialsPath:null}) }) {
  const speech=createSpeech({store,...speechOptions});
  const videoTranscription=createVideoTranscription({store,...speechOptions});
  const budgetProvider=budgetedProvider(store,provider);provider=async options=>{
    guardVideoRequest(options);const subscribed=options.connection==='subscription',startedAt=Date.now(),lease=subscribed?subscriptionAccounts?.acquire(options.subscriptionAccount):null;let version;
    try{version=subscribed?await subscriptionHealth.checkpoint(lease?.profile.id):null;const result=await budgetProvider({...options,...(lease?{subscriptionAccount:lease.profile.id}:{})});if(subscribed)await subscriptionHealth.recordSuccess({version,startedAt});return result;}
    catch(error){if(subscribed)await subscriptionHealth.recordFailure(error,{version,purpose:options.purpose});throw error;}
    finally{lease?.release();}
  };
  const summaryTranslator=createSummaryTranslator({store,translateBlocks:translateSummary,cacheDirectory:translationDirectory});
  const access=createAccess(mobile);
  const csrfToken = randomBytes(24).toString('hex');
  const browserEpoch = randomUUID();
  let statusBudgetCache, updatesCache;
  const browserVersion = conversation => createHash('sha256').update(JSON.stringify([browserEpoch,conversation,store.changeToken(),activeId])).digest('hex');
  const pageView = result => ({...result,turns:result.turns.map(toMessageView)});
  function statusBudget() {
    const version = store.changeToken()+':'+melbourneDay();
    if(statusBudgetCache?.version!==version)statusBudgetCache={version,report:budgetReport(store)};
    return statusBudgetCache.report;
  }
  const weather=createWeather();const nearby=createNearby();const reverse=createReverse();
  const cameras=createCameraBroker(validateEntry);
  let activeId = null;
  // Weekly digest: refresh stale local suggestions one part of one story at a time, a few
  // seconds apart, and only while no reply or space review is running. The hourly run also
  // waits until the app has been idle for five minutes; opening the home page starts one too.
  let digestScanning=false,lastApiAt=0;
  const later=(fn,ms)=>setTimeout(fn,ms).unref?.();
  const scanSuggestions=({idle=false}={})=>{if(digestScanning||(idle&&Date.now()-lastApiAt<300000))return;let due;try{due=store.memory.staleSuggestions().flatMap(c=>[[c,'merges'],[c,'groups']]);}catch{return;}if(!due.length)return;digestScanning=true;
   const next=()=>{if(!due.length){digestScanning=false;return;}if(activeId||spaceReview?.running){later(next,30000);return;}
    const [c,part]=due.shift();try{store.memory.refreshSuggestions(c,part);}catch(e){store.logActivity('memory_digest','error',String(e?.message||e).slice(0,200),c);}later(next,3000);};
   later(next,1500);};
  let activeController=null;
  for(const c of store.conversations())store.memory.reconcile(c.id);
  const readSubscriptionQuota=createSubscriptionQuota();
  let spaceReview;
  const curator=createCurator({store,provider,apiKey,isChatBusy:()=>Boolean(activeId||spaceReview?.running)});
  const catalogs=new Map();
  async function getModels(connection=store.preferences().connection) {
    if(!['api','subscription','apipod','openai','google'].includes(connection))throw new ChatError('当前版本不支持这个连接方式。');
    // Environment-only Google keys and its fixed route allowlist need no probe.
    if(connection==='google')return googleModels.filter(item=>googleCredentials.has(item.id));
    const catalogKey=connection==='subscription'&&subscriptionAccounts?connection+':'+subscriptionAccounts.current().id:connection;
    let catalog=catalogs.get(catalogKey);
    if(!catalog||Date.now()-catalog.at>300000){const version=connection==='subscription'?await subscriptionHealth.checkpoint():null;try{catalog={at:Date.now(),models:await modelProvider(apiKey,connection)};catalogs.set(catalogKey,catalog);}catch(error){if(connection==='subscription')await subscriptionHealth.recordFailure(error,{version,purpose:'subscription'});throw error;}}
    return catalog.models;
  }
  const googleConfigured=()=>({argon:googleCredentials.has('google/gemini-4-argon'),neon:googleCredentials.has('google/gemini-4-neon')});
  const publicPreferences = () => { const settings = store.preferences(); return { ...settings, model: settings.model || model || '',apipodConfigured:apipodCredentials.has(),openaiConfigured:openaiCredentials.has(),googleConfigured:googleConfigured() }; };
  const connectionReady=(connection,selected=store.preferences().model)=>connection==='google'?isGoogleModel(selected)&&googleCredentials.has(selected):connection==='openai'&&openaiCredentials.has()||connection==='subscription'||connection==='api'&&Boolean(apiKey)||connection==='apipod'&&apipodCredentials.has();
  const phone=createPhone({store,provider,apiKey,settings:publicPreferences,ready:connectionReady,isBusy:()=>Boolean(activeId),summarizeMemory:(...args)=>curator.summarizePhone(...args),...speechOptions});
  const wechat=createWechat({store,db:wechatDb,provider,apiKey,settings:publicPreferences,ready:connectionReady,isBusy:()=>Boolean(activeId||spaceReview?.running),onStart:()=>{activeId='wechat:'+randomUUID();},onEnd:()=>{if(activeId?.startsWith('wechat:'))activeId=null;}});
  const proactive = createProactive({ store,isBusy:() => Boolean(activeId||spaceReview?.running),run:async (settings,signal) => {
    const conversation = settings.proactiveConversation, id = randomUUID(); activeId = id;
    try {
      const current = { seq:Number.MAX_SAFE_INTEGER,conversation_id:conversation,user_text:'（应用后台唤醒，不是用户发来的消息。）判断现在是否有自然、具体的话想对用户说。没有就只输出 NO_MESSAGE。不要固定早晚问候，不因用户未回复施压；如果上一条已经是你主动留言且用户没有回应，输出 NO_MESSAGE。若决定联系，直接输出一条简短留言。' };
      const result = await converse({ store,provider,apiKey,model:settings.model || model,settings,messages:store.context(current,settings.timestamps,{purpose:'proactive',settings}),conversation,purpose:'proactive',signal:AbortSignal.any([signal,AbortSignal.timeout(120000)]),readOnly:true });
      const latest = store.preferences();
      if (signal.aborted || !latest.proactive || latest.proactiveConversation !== conversation || !result.text?.trim() || result.text.trim() === 'NO_MESSAGE') return false;
      store.begin(id,'',conversation,true); store.complete(id,redact(result.text),result.model || model,result.reason || null); return true;
    } finally { activeId = null; }
  } });
  const eveningWriting=createEveningWriting({store,isBusy:()=>Boolean(activeId||curator.running),run:async(conversation,signal,trigger=eveningWritingTrigger)=>{
    const settings=publicPreferences();if(!store.writingSchedule(conversation)?.enabled)return false;settings.model=taskModel(settings,'writing');if(!settings.model||!connectionReady(settings.connection,settings.model))throw new ChatError('尚未配置当前模型连接。');
    await converse({store,provider,apiKey,model:settings.model,settings,conversation,purpose:'writing',writingEvent:trigger,signal:AbortSignal.any([signal,AbortSignal.timeout(120000)])});
  }});
  spaceReview=createSpaceReview({store,isBusy:()=>Boolean(activeId||curator.running),run:async(conversation,signal)=>{
    const settings=publicPreferences();if(!settings.model||!connectionReady(settings.connection))throw new ChatError('连接未就绪');
    const reviewSession=createReviewSession(store,conversation);settings.reviewSession=reviewSession;
    await converse({store,provider,apiKey,model:settings.model,settings,conversation,purpose:'review',readOnly:true,messages:[{role:'user',content:'[Roche 系统后台定期查看事件；不是 User 的消息。按系统规则查看后确认已阅。]'}],signal:AbortSignal.any([signal,AbortSignal.timeout(180000)])});
    return reviewSession.acknowledged;
  }});
  let backgroundRunning=false;
  // Periodic space reviews are paused. Keep their saved history available.
  const backgroundTick=async()=>{if(backgroundRunning||store.recoveryStatus().pending)return;backgroundRunning=true;try{await eveningWriting.tick();}finally{backgroundRunning=false;}};
  const redact = value => [apiKey,apipodCredentials.get(),openaiCredentials.get(),...googleCredentials.values()].filter(Boolean).reduce((text,key)=>text.split(key).join('[已隐藏密钥]'),String(value));
  function json(res, status, data) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  }
  async function body(req, limit = 40000) {
    let bytes = 0, chunks = [];
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > limit) throw new ChatError('内容太大，请缩小后重试。');
      chunks.push(chunk);
    }
    try { const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(); return parsed; }
    catch { throw new ChatError('消息格式不正确。'); }
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    // Local-only release: reject DNS rebinding and cross-site API requests.
    const allowedHost = `127.0.0.1:${req.socket.localPort}`;
    if (!access.allowed(req,req.socket.localPort)) {
      return json(res, 403, { error: '当前版本仅允许本机访问。' });
    }
    const url = new URL(req.url, `http://${allowedHost}`);
    if(url.pathname.startsWith('/api/')&&url.pathname!=='/api/memory-digest'&&url.pathname!=='/api/viewport-diagnostics')lastApiAt=Date.now();
    try {
      if(await access.route(req,res,url.pathname,json,body))return;
      if (req.method === 'GET' && assets.has(url.pathname)) {
        const [file, type] = assets.get(url.pathname);
        const content = await readFile(new URL(file, publicRoot));
        res.writeHead(200, { 'content-type': type });
        return res.end(content);
      }
      if (req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: '请求来源不受支持。' });
      if(!access.authenticated(req))return json(res,401,{error:'请先在手机上输入配对码登录。'});
      if(req.method==='GET'&&url.pathname==='/local-ca.cer'&&mobile?.httpsPort){const cert=await readFile(new URL('../data/tls/roche-limit-ca.cer',import.meta.url));res.writeHead(200,{'content-type':'application/x-x509-ca-cert','content-disposition':'attachment; filename="Roche-Limit-Local-CA.cer"'});return res.end(cert);}
      if (['POST','PATCH'].includes(req.method) && (req.headers['x-csrf-token'] !== csrfToken || !req.headers['content-type']?.startsWith('application/json'))) {
        return json(res, 403, { error: '页面已过期，请刷新后重试。' });
      }
      if(url.pathname==='/api/viewport-diagnostics'){
        if(req.method==='GET'){if(url.searchParams.has('records')){if(!access.info(req,req.socket.localPort).local)return json(res,403,{error:'仅本机读取诊断。'});return json(res,200,viewportDiagnostics.snapshot());}return json(res,200,viewportDiagnostics.status());}
        if(req.method==='POST')return json(res,200,{accepted:viewportDiagnostics.add(await body(req,40000))});
      }
      if(url.pathname.startsWith('/api/wechat/asset/')&&req.method==='GET'){
        const scoped=wechat.scope(url.searchParams.has('conversation')?url.searchParams.get('conversation'):undefined);
        const id=url.pathname.slice('/api/wechat/asset/'.length),a=scoped.asset(id);if(!a)return json(res,404,{error:'文件不存在。'});
        const bytes=scoped.bytes(id),inline=['image','video'].includes(a.kind);res.writeHead(200,{'content-type':a.mime,'content-length':bytes.length,'content-disposition':(inline?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(a.name),'content-security-policy':"default-src 'none'; sandbox"});return res.end(bytes);
      }
      if(url.pathname==='/api/wechat'){
        if(req.method==='GET'){const before=Number(url.searchParams.get('before'))||Number.MAX_SAFE_INTEGER;return json(res,200,wechat.state(before,url.searchParams.has('conversation')?url.searchParams.get('conversation'):undefined));}
        if(req.method==='POST')return json(res,200,wechat.send(await body(req)));
      }
      if(url.pathname==='/api/wechat/upload'&&req.method==='POST')return json(res,200,await wechat.upload(await body(req,62000000)));
      if(url.pathname==='/api/wechat/retry'&&req.method==='POST'){const v=await body(req);return json(res,200,wechat.retry(v.conversation));}
      if(url.pathname==='/api/wechat/stickers'&&req.method==='POST'){const v=await body(req);return json(res,200,wechat.scope(v.conversation).addSticker(v.asset,v.label));}
      if(url.pathname==='/api/wechat/memories'){
        if(req.method==='GET')return json(res,200,{memories:wechat.scope(url.searchParams.has('conversation')?url.searchParams.get('conversation'):undefined).memories()});
        if(req.method==='POST'){const v=await body(req),scoped=wechat.scope(v.conversation);if(v.action==='delete')scoped.forget(v.id);else if(v.action==='edit')scoped.editMemory(v.id,v.text);else throw new ChatError('操作无效。');return json(res,200,{ok:true});}
      }
      if(url.pathname==='/api/attachments/video/transcribe'){
        if(req.method==='GET')return json(res,200,videoTranscription.status());
        if(req.method==='POST')return json(res,200,await videoTranscription.transcribe(await body(req,uploadLimits.officeRequestBytes)));
      }
      if(url.pathname==='/api/phone'){
        if(req.method==='GET')return json(res,200,url.searchParams.has('id')?phone.read(url.searchParams.get('id')):{...phone.status(),calls:phone.list(url.searchParams.get('conversation'),url.searchParams.get('trash')==='1')});
        if(req.method==='POST'){const v=await body(req,7500000);let result;
          if(v.action==='start')result=phone.start(v.conversation);
          else if(v.action==='trash')result=phone.trash(v.id,true);
          else if(v.action==='restore')result=phone.trash(v.id,false);
          else if(v.action==='favorite')result=phone.favorite(v.lineId);
          else if(v.action==='greet')result=phone.greet(v.id);
          else if(v.action==='beat')result=phone.beat(v.id);
          else if(v.action==='end')result=phone.end(v.id,v.reason);
          else if(v.action==='interrupt')result=phone.interrupt(v.id);
          else if(v.action==='speak')result=await phone.speak(v.id,v);
          else if(v.action==='playback')result=phone.playback(v.lineId,v.value);
          else if(v.action==='save')result=await phone.save(v.id,v);
          else throw new ChatError('通话操作无效。');return json(res,200,result||{});
        }
      }
      if(req.method==='GET'&&url.pathname.startsWith('/api/phone/audio/')){const audio=phone.audio(url.pathname.split('/').at(-1));if(!audio)throw new ChatError('声音尚未生成。');res.writeHead(200,{'content-type':'audio/mpeg','cache-control':'private, no-store'});return res.end(Buffer.from(audio));}
      if(req.method==='GET'&&url.pathname==='/api/speech')return json(res,200,speech.status());
      if(req.method==='GET'&&url.pathname==='/api/speech/account')return json(res,200,await speech.account());
      if(req.method==='GET'&&url.pathname==='/api/speech/library')return json(res,200,speech.library(Number(url.searchParams.get('offset')||0),url.searchParams.get('conversation')??'all'));
      if(req.method==='GET'&&url.pathname==='/api/speech/usage')return json(res,200,speech.usage());
      if(req.method==='POST'&&url.pathname==='/api/speech/settings')return json(res,200,speech.settings(await body(req,2000)));
      if(req.method==='POST'&&url.pathname==='/api/speech')return json(res,200,await speech.generate(await body(req,80000)));
      if(req.method==='GET'&&url.pathname==='/api/speech/clips')return json(res,200,{clips:speech.clips(url.searchParams.get('turnId'),Number(url.searchParams.get('revision')),url.searchParams.get('role')||'assistant')});
      if(req.method==='GET'&&url.pathname.startsWith('/api/speech/audio/')){
        const audio=speech.audio(url.pathname.slice('/api/speech/audio/'.length));
        const headers={'content-type':'audio/mpeg','accept-ranges':'bytes'};
        if(req.headers.range){
          const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
          const start=match?(match[1]?Number(match[1]):Math.max(0,audio.length-Number(match[2]))):NaN;
          const end=match?(match[1]&&match[2]?Math.min(Number(match[2]),audio.length-1):audio.length-1):NaN;
          if(!match||(!match[1]&&!match[2])||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=audio.length){res.writeHead(416,{...headers,'content-range':`bytes */${audio.length}`});return res.end();}
          res.writeHead(206,{...headers,'content-range':`bytes ${start}-${end}/${audio.length}`,'content-length':end-start+1});return res.end(audio.subarray(start,end+1));
        }
        res.writeHead(200,{...headers,'content-length':audio.length});return res.end(audio);
      }
      if(req.method==='GET'&&url.pathname==='/api/space-review')return json(res,200,store.spaceReviewStatus());
      if(req.method==='GET'&&url.pathname==='/api/subscription-health'){const settings=publicPreferences();return json(res,200,await subscriptionHealth.status({connection:settings.connection,writingEnabled:store.writingSchedules().some(s=>s.enabled),force:url.searchParams.get('refresh')==='1'}));}
      if (req.method === 'GET' && url.pathname === '/api/status') {
        const settings = publicPreferences();
        const budget=statusBudget();
        return json(res, 200, { configured: Boolean(connectionReady(settings.connection,settings.model) && settings.model), model: redact(settings.model),googleConfigured:googleConfigured(), settingsRevision: settings.revision, csrfToken, activeId,translationBusy:summaryTranslator.running,subscriptionHealth:await subscriptionHealth.status({connection:settings.connection,writingEnabled:store.writingSchedules().some(s=>s.enabled)}),budget:{month:budget.month,limit:budget.limit,enforced:budget.enforced,warning:budget.warning,overBudget:budget.overBudget,spent:budget.spent,remaining:budget.remaining} });
      }
      if (req.method === 'GET' && url.pathname === '/api/settings') return json(res, 200, publicPreferences());
      if(url.pathname==='/api/writing-invitations'){
        if(req.method==='GET')return json(res,200,{schedules:store.writingSchedules()});
        if(req.method==='POST'){
          const v=await body(req,4000);if(typeof v.conversation!=='string'||!store.hasConversation(v.conversation))throw new ChatError('请选择有效故事。');
          return json(res,200,{schedule:store.updateWritingSchedule(v.conversation,validateWritingSchedule(v))});
        }
      }
      if(req.method==='POST'&&url.pathname==='/api/openai/key'){
        if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))throw new ChatError('请在运行 Roche 的电脑上填写 OpenAI Key。');
        if(activeId)throw new ChatError('请等当前回复结束后配置密钥。');
        const {key}=await body(req,1500);
        if(typeof key!=='string'||key.length<12||key.length>512||key.trim()!==key||/[\x00-\x20\x7f]/.test(key))throw new ChatError('OpenAI Key 格式无效。');
        const models=await openaiVerifier(key);if(!models.length)throw new ChatError('此账户未返回 SOL 5.6 或 ASTRA，密钥未保存。');
        openaiCredentials.set(key);catalogs.delete('openai');return json(res,200,{configured:true,models});
      }
      if (req.method === 'POST' && url.pathname === '/api/apipod/key') {
        if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))throw new ChatError('请在这台电脑上打开 Roche 并填写 APIPod Key。');
        if(activeId)throw new ChatError('请等当前回复结束后配置密钥。');
        const input=await body(req,1500),key=input.key;
        if(typeof key!=='string'||key.length<12||key.length>512)throw new ChatError('请填写有效的 APIPod Key。');
        const checked=await checkApipodKey(key);
        apipodCredentials.set(key);
        catalogs.delete('apipod');
        return json(res,200,{configured:true,model:checked.model,usage:checked.usage});
      }
      if(req.method==='GET'&&url.pathname==='/api/modes')return json(res,200,{slots:store.preferences().modeSlots});
      if(req.method==='POST'&&url.pathname==='/api/modes'){
        const slot=validateMode(await body(req,uploadLimits.modeRequestBytes));
        try{return json(res,200,store.saveModeSlot(slot));}catch(e){if(e.message==='REVISION_CONFLICT')return json(res,409,{error:'这一栏已在另一处修改。请读取已保存版本，核对后再保存。'});throw e;}
      }
      if(req.method==='POST'&&url.pathname==='/api/attachments/office')return json(res,200,await readOffice(await body(req,uploadLimits.officeRequestBytes)));
      if(url.pathname==='/api/thinking-translation'&&['GET','POST'].includes(req.method)){
        const input=req.method==='GET'?{id:url.searchParams.get('id'),conversation:url.searchParams.get('conversation'),revision:Number(url.searchParams.get('revision')),target:url.searchParams.get('target')}:await body(req);
        return json(res,200,req.method==='GET'?await summaryTranslator.cached(input):{translation:await summaryTranslator.translate(input)});
      }
      if(req.method==='POST'&&url.pathname==='/api/conversation-thinking'){
        const input=await body(req);if(typeof input.conversation!=='string'||!store.hasConversation(input.conversation))return json(res,404,{error:'聊天窗口不存在。'});
        if(typeof input.enabled!=='boolean'||!Number.isSafeInteger(input.revision))throw new ChatError('无效的开关设置。');
        if(activeId&&store.get(activeId)?.conversation_id===input.conversation)return json(res,409,{error:'请等当前回复结束后切换。'});
        if(store.preferences().connection==='openai')throw new ChatError('GPT 请在模型设置中选择思考强度。');
        if(store.preferences().connection==='google')throw new ChatError('Google 请在模型设置中选择思考强度。');
        thinkingOptions(store.preferences().model||model,input.enabled);
        try{store.setDeepThinking(input.conversation,input.enabled,input.revision);}catch(e){if(e.message==='REVISION_CONFLICT')return json(res,409,{error:'设定已更新，请重试。'});throw e;}
        return json(res,200,modeChoices(store,input.conversation));
      }
      if(req.method==='POST'&&url.pathname==='/api/conversation-natural'){
        const input=await body(req);if(typeof input.conversation!=='string'||!store.hasConversation(input.conversation))return json(res,404,{error:'聊天窗口不存在。'});
        if(typeof input.enabled!=='boolean'||!Number.isSafeInteger(input.revision))throw new ChatError('无效的开关设置。');
        if(activeId&&store.get(activeId)?.conversation_id===input.conversation)return json(res,409,{error:'请等当前回复结束后切换。'});
        try{store.setNaturalChat(input.conversation,input.enabled,input.revision);}catch(e){if(e.message==='REVISION_CONFLICT')return json(res,409,{error:'设定已更新，请重试。'});throw e;}
        return json(res,200,modeChoices(store,input.conversation));
      }
      if(['GET','POST'].includes(req.method)&&url.pathname==='/api/conversation-mode'){
        const input=req.method==='POST'?await body(req):{conversation:url.searchParams.get('conversation')};
        if(typeof input.conversation!=='string'||!store.hasConversation(input.conversation))return json(res,404,{error:'这个聊天窗口不存在。'});
        if(req.method==='POST'){
          if(activeId&&store.get(activeId)?.conversation_id===input.conversation)return json(res,409,{error:'请等这条回复完成后再切换。'});
          if((input.modeId!==null&&(typeof input.modeId!=='string'||!/^mode-[1-5]$/.test(input.modeId)))||!Number.isSafeInteger(input.revision)||input.revision<0)throw new ChatError('请选择日常或一个已填写的栏位。');
          if(input.characterMonologue!==undefined&&typeof input.characterMonologue!=='boolean')throw new ChatError('无效的角色独白设置。');
          try{store.selectMode(input.conversation,input.modeId,input.revision,input.slotRevision,input.characterMonologue);}catch(e){if(e.message==='REVISION_CONFLICT')return json(res,409,{error:'选择或提示词已在另一处更新，请重新打开小心心后再选。'});if(e.message==='MODE_EMPTY')throw new ChatError('这一栏还没有内容，请先在相处设定中填写。');throw e;}
        }
        return json(res,200,modeChoices(store,input.conversation));
      }
      if(url.pathname==='/api/story-statistics'){
        if(req.method==='GET'){
          const c=url.searchParams.get('conversation');
          if(url.searchParams.has('source'))return json(res,200,store.statistics.source(c,url.searchParams.get('source')));
          if(url.searchParams.has('kind')){const rows=store.statistics.entries(c,url.searchParams.get('kind'),Number(url.searchParams.get('before')||Number.MAX_SAFE_INTEGER),url.searchParams.get('order')||'time');return json(res,200,{entries:rows.slice(0,50),hasMore:rows.length>50});}
          return json(res,200,{...store.statistics.summary(c),running:curator.running});
        }
        if(req.method==='POST'){
          const input=await body(req),c=input.conversation;
          if(!store.hasConversation(c))throw new ChatError('请选择有效的故事对话。');
          if(input.action==='run'){store.statistics.retry(c);curator.statistics(c,true).catch(()=>{});return json(res,202,{queued:true});}
          if(input.action==='enable')store.statistics.enable(c,input.enabled);
          else if(input.action==='decide')store.statistics.decide(c,input.id,input.status,input.revision);
          else if(input.action==='correct')store.statistics.correct(c,input.kind,input.total,input.revision);
          else throw new ChatError('未知统计操作。');
          store.logActivity('statistics_manage','success',input.action,c);return json(res,200,store.statistics.summary(c));
        }
      }
      if(req.method==='GET'&&url.pathname==='/api/plot-threads')return json(res,200,store.plotThreads.list(url.searchParams.get('conversation')));
      if(req.method==='PATCH'&&/^\/api\/plot-threads\/[^/]+$/u.test(url.pathname)){
        const c=url.searchParams.get('conversation'),id=url.pathname.slice('/api/plot-threads/'.length),input=await body(req,2000);
        try{return json(res,200,store.plotThreads.setChecked(c,id,input));}
        catch(error){if(error.message==='REVISION_CONFLICT')return json(res,409,{error:'清单已在另一窗口修改，请刷新后重试。'});throw error;}
      }
      if(req.method==='GET'&&url.pathname==='/api/memory-diagnostics'){
        const c=url.searchParams.get('conversation');if(!store.hasConversation(c))throw new ChatError('请选择有效故事。');
        return json(res,200,{...store.memory.diagnostics(c),recovery:store.recoveryStatus(),shadow:store.memoryShadow?.status(c),semantic:store.memorySemantic?.status(c,liveIndex)});
      }
      if(req.method==='GET'&&url.pathname==='/api/story-memory'){
        const conversation=url.searchParams.get('conversation');
        if(url.searchParams.has('context'))return json(res,200,{turns:store.memory.selectionContext(conversation,url.searchParams.get('context'))});
        if(url.searchParams.has('source'))return json(res,200,store.memory.evidence(conversation,url.searchParams.get('source')));
        return json(res,200,{...store.memory.status(conversation),running:curator.running,legacy:store.entries('memory')});
      }
      if(req.method==='GET'&&url.pathname==='/api/story-memory-jobs'){
        const c=url.searchParams.get('conversation');if(!store.hasConversation(c))throw new ChatError('请选择有效故事。');return json(res,200,store.memory.lifecycle.recent(c));
      }
      if(req.method==='POST'&&url.pathname==='/api/story-memory'){
        const input=await body(req,uploadLimits.memoryRequestBytes),c=input.conversation;
        if(!store.hasConversation(c))throw new ChatError('请选择有效的故事对话。');
        const m=store.memory;
        // A decision in one of the 待处理 queues is counted once it succeeds.
        const wasReview=['approve','archive','delete'].includes(input.action)&&m.cardStatus(c,input.id)==='review';
        let result;
        if(input.action==='create')result=m.put(c,input);
        else if(input.action==='burden-time')return json(res,200,{ok:true,result:m.burden.time(c,input)});
        else if(input.action==='reclassify')result=m.reclassify(c,input);
        else if(input.action==='capture-selection')result=await curator.captureSelection(c,input);
        else if(input.action==='enqueue-selection'){result=m.enqueueSelection(c,input);curator.drainSelections().catch(()=>{});}
        else if(input.action==='retry-selection'){result=m.lifecycle.retry(c,input.id);curator.drainSelections().catch(()=>{});}
        else if(input.action?.startsWith('lifecycle-')){m.reconcile(c);m.lifecycle.edit(c,input);}
        else if(['edit','approve','archive','delete','restore','purge','complete-plan','cancel-plan'].includes(input.action))m.edit(c,input);
        else if(['state-edit','state-restore'].includes(input.action))m.editCurrentState(c,input);
        else if(input.action==='enable')m.enable(c,input.enabled);
        else if(input.action==='backfill')m.backfill(c);
        else if(input.action==='checkpoint')m.checkpoint(c,input.sources);
        else if(input.action==='run'){curator.run(c,true).catch(()=>{});return json(res,202,{queued:true});}
        else if(input.action==='preview'){
          const data=input.office?await readOffice({...input.office,memoryImport:true}):{text:input.text,warnings:[]};
          return json(res,200,{...m.preview(c,input.name,data.text),warnings:data.warnings});
        }
        else if(input.action==='remove-import')m.removeImport(c,input.id);
        else if(input.action==='commit'){m.commit(c,input.id);curator.run(c).catch(()=>{});}
        else if(['alias-revoke','alias-restore'].includes(input.action))m.aliases.setState(c,{id:input.id,revision:input.revision,state:input.action==='alias-revoke'?'revoked':'active'});
        else if(input.action==='feedback-report')result=m.feedback.report(c,input.turnId,{revision:input.revision});
        else if(input.action==='feedback-update')result=m.feedback.update(c,input);
        // Stage three, round one: duplicate suggestions, merges User confirms, undo.
        else if(input.action==='merge-detect')result={open:m.merges.detect(c),...m.merges.overview(c)};
        else if(input.action==='merge-decide')result=m.merges.decide(c,input);
        else if(input.action==='merge-undo')result=m.merges.undo(c,input);
        // Stage three, round two: one person's dossier (read-only).
        else if(input.action==='person-dossier')result=m.dossiers.dossier(c,String(input.entityId||''));
        // Stage three, round three: event groups (suggestions need User's confirmation).
        else if(input.action==='group-suggest')result={open:m.groups.suggest(c),...m.groups.overview(c)};
        else if(input.action==='group-decide')result=m.groups.decide(c,input);
        else if(input.action==='group-create')result=m.groups.create(c,input);
        else if(input.action==='conflict-decide')result={...m.conflicts.decide(c,input),conflicts:m.conflicts.groups(c)};
        else if(input.action==='group-update')result=m.groups.update(c,{...input,action:input.op});
        // Stage two: User's own actions on the Memory page (design 4.1, 4.3).
        else if(input.action==='knowledge-person-set')result=m.knowledge.setPerson(c,input,{origin:'anna'});
        else if(input.action==='knowledge-person-decide')result=m.knowledge.decidePerson(c,input);
        else if(input.action==='knowledge-secret-propose')result=m.knowledge.proposeSecret(c,input,{origin:'anna'});
        else if(input.action==='knowledge-secret-decide')result=m.knowledge.decideSecret(c,input);
        else if(input.action==='knowledge-claim-propose')result=m.knowledge.proposeClaim(c,input,{origin:'anna'});
        else if(input.action==='knowledge-claim-decide')result=m.knowledge.decideClaim(c,input);
        // Validated import (spec 9.5): candidates and review items only, never effective.
        else if(input.action==='knowledge-import')result=m.knowledge.importCandidates(c,input.payload,{dryRun:input.dryRun===true});
        else if(input.action==='legacy'){
          const old=store.entry(input.id);if(!old||old.kind!=='memory')throw new ChatError('旧记忆不存在。');
          m.put(c,{kind:old.data.type==='core'?'canon':'detail',title:old.data.title,body:old.data.text,key:'legacy.'+old.id,status:'review'});
        }
        else throw new ChatError('未知记忆操作。');
        const kind=burdenKind(input.action,{wasReview});if(kind)m.burden.decision(c,kind);
        store.logActivity('memory_manage','success',input.action,c);
        return json(res,200,{ok:true,result});
      }
      if(req.method==='GET'&&url.pathname==='/api/memory-digest'){const out=store.memory.digest();scanSuggestions();return json(res,200,out);}
      if(req.method==='GET'&&url.pathname==='/api/activity'){const before=Number(url.searchParams.get('before')||Number.MAX_SAFE_INTEGER);if(!Number.isSafeInteger(before)||before<1)throw new ChatError('记录位置无效。');const q=(url.searchParams.get('q')||'').slice(0,200),outcome=(url.searchParams.get('outcome')||'').slice(0,40);const rows=store.activity(before,{q,outcome});return json(res,200,{entries:rows.slice(0,100),hasMore:rows.length>100});}
      if(req.method==='GET'&&url.pathname==='/api/journal'){
        if(url.searchParams.get('export')==='1')return json(res,200,store.journal.export());
        if(url.searchParams.has('id'))return json(res,200,{revisions:store.journal.history(url.searchParams.get('id'))});
        const before=Number(url.searchParams.get('before')||Number.MAX_SAFE_INTEGER);if(!Number.isSafeInteger(before)||before<1)throw new ChatError('日志位置无效。');
        return json(res,200,store.journal.list({before,q:(url.searchParams.get('q')||'').slice(0,200),kind:(url.searchParams.get('kind')||'').slice(0,40),status:(url.searchParams.get('status')||'').slice(0,40)}));
      }
      if(req.method==='GET'&&url.pathname==='/api/updates'){
        const version=store.changeToken()+':'+toolsUpdateToken(homeCameraAvailable());
        if(updatesCache?.version!==version)updatesCache={version,value:Object.fromEntries([['notes','note'],['diary','diary'],['memory','memory'],['anniversaries','anniversary']].map(([name,kind])=>[name,name==='memory'?JSON.stringify(store.memory.updateToken()):entryUpdateToken(store.entries(kind))]).concat([['tools',toolsUpdateToken(homeCameraAvailable())],['memoryGroups',memoryUpdateGroups(store.entries('memory'))]]))};
        return json(res,200,updatesCache.value);
      }
      if(req.method==='GET'&&url.pathname==='/api/tools')return json(res,200,{tools:toolDefinitions(false,{purpose:'chat'}).map(t=>({name:t.name,description:t.description})),homeCamera:homeCameraAvailable(),updateToken:toolsUpdateToken(homeCameraAvailable())});
      if(req.method==='POST'&&url.pathname==='/api/places/reverse')return json(res,200,await reverse(await body(req,1500)));
      if(req.method==='POST'&&url.pathname==='/api/places/nearby')return json(res,200,await nearby(await body(req,1000)));
      if(req.method==='GET'&&url.pathname==='/api/weather')return json(res,200,await weather());
      if(req.method==='POST'&&url.pathname==='/api/camera/reply')return json(res,200,await cameras.reply(await body(req,uploadLimits.imageRequestBytes)));
      if(req.method==='POST'&&url.pathname==='/api/memory/undo'){
        const input=await body(req),e=store.entry(input.id||'');if(e?.kind!=='memory'||!e.data.automatic)throw new ChatError('请选择自动提交的记忆。');
        try{const entry=store.putEntry('memory',{...e.data,status:'archived',undone:true},e.id,input.revision);return json(res,200,entry);}catch{ return json(res,409,{error:'记忆已被修改，请重新打开 Memory。'});}
      }
      if(req.method==='POST'&&url.pathname==='/api/notes/restore'){
        const input=await body(req),e=store.entry(input.id||'');if(e?.kind!=='note'||!e.data.trashed)throw new ChatError('纸条不在回收站。');
        try{return json(res,200,store.putEntry('note',{...e.data,trashed:false,trashedAt:null},e.id,input.revision));}catch{return json(res,409,{error:'纸条已修改，请刷新。'});}
      }
      if(req.method==='POST'&&url.pathname==='/api/diary/source'){
        const input=await body(req),e=store.entry(input.id||'');if(e?.kind!=='diary'||!store.hasConversation(input.conversation))throw new ChatError('请选择随笔和有效来源对话。');
        try{return json(res,200,store.putEntry('diary',{...e.data,sourceConversation:input.conversation},e.id,input.revision));}catch{return json(res,409,{error:'随笔已修改，请重新打开。'});}
      }
      if (req.method==='POST' && url.pathname==='/api/chat/stop'){
        const input=await body(req),turn=store.get(activeId||'');
        if(!activeController || input.id!==activeId || turn?.conversation_id!==input.conversation)return json(res,409,{error:'这段对话没有正在生成的回复。'});
        activeController.abort();return json(res,200,{stopped:true});
      }
      if(req.method==='GET' && url.pathname==='/api/messages/search'){
        const conversation=url.searchParams.get('conversation'),query=url.searchParams.get('q')?.trim();
        if(!store.hasConversation(conversation)||!query||query.length>100)throw new ChatError('请输入 1–100 字的搜索内容。');
        return json(res,200,pageView({turns:store.searchMessages(conversation,query)}));
      }
      if(req.method==='GET' && url.pathname==='/api/export')return json(res,200,store.exportData());
      if(req.method==='GET' && url.pathname==='/api/reminders'){
        const today=url.searchParams.get('today');try{dateRange(today,today);}catch{throw new ChatError('日期无效。');}
        const upcoming=store.entries('anniversary').filter(e=>!e.data.characterId || e.data.characterId==='original').map(e=>({...e,label:anniversaryLabel(e.data,today)})).filter(e=>e.label.includes('今天') || /(?:下次还有|^还有) ([0-7]) 天/.test(e.label));
        const todos=store.entries('calendar').filter(e=>e.data.date===today && e.data.type==='todo' && !e.data.archived && !e.data.done).map(e=>({...e,label:'今天的待办'}));
        return json(res,200,{entries:[...todos,...upcoming]});
      }
      if (req.method === 'GET' && url.pathname === '/api/conversations') return json(res,200,{ conversations:store.conversations(url.searchParams.get('deleted') === '1').map(c=>{const {modeId,modeName,modeAvatar}=conversationMode(store,c.id);return {...c,modeId,modeName,modeAvatar};}) });
      if (req.method === 'POST' && url.pathname === '/api/conversations/purge') {
        if(activeId||curator.running)return json(res,409,{error:'请等待回复或记忆整理结束后再彻底删除。'});
        const input=await body(req);
        if(typeof input.id!=='string'||input.confirm!==true)throw new ChatError('请确认彻底删除。');
        if(!store.purgeConversation(input.id))return json(res,404,{error:'只能彻底删除“最近删除”中的对话。'});
        return json(res,200,{deleted:true});
      }
      if (req.method === 'POST' && url.pathname === '/api/conversations/rename') {
        const input=await body(req),title=typeof input.title==='string'?input.title.trim():'';
        if(typeof input.id!=='string'||!title||Array.from(title).length>60||/[\r\n]/.test(title))throw new ChatError('对话名称需要 1–60 个字符，不能换行。');
        if(!store.renameConversation(input.id,title))return json(res,404,{error:'会话不存在或已删除。'});
        return json(res,200,{id:input.id,title});
      }
      if (req.method === 'POST' && url.pathname === '/api/conversations/manage') {
        if (activeId) return json(res,409,{error:'请等待当前回复结束后再操作会话。'});
        const input = await body(req);
        if (typeof input.id !== 'string' || !['delete','restore'].includes(input.action)) throw new ChatError('无效的会话操作。');
        if (!store.setConversationDeleted(input.id,input.action === 'delete')) return json(res,404,{error:'会话不存在。'});
        const fallback = store.conversations()[0]?.id || store.newConversation('新聊天').id;
        if (input.action === 'delete' && store.preferences().proactiveConversation === input.id) { store.updatePreferences({proactive:false,proactiveConversation:fallback}); proactive.reset(); }
        return json(res,200,{fallback});
      }
      if (req.method === 'POST' && url.pathname === '/api/conversations') {
        const input = await body(req);
        input.title ??= '新聊天';
        if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 60) throw new ChatError('对话名称需要 1–60 个字符。');
        if (input.personaId) throw new ChatError('当前为单一身份，请刷新页面。');
        return json(res,200,store.newConversation(input.title.trim()));
      }
      if(req.method==='GET'&&url.pathname==='/api/subscription-accounts')return json(res,200,subscriptionAccounts?await subscriptionAccounts.overview():{active:'A',revision:0,accounts:[]});
      if(req.method==='POST'&&url.pathname==='/api/subscription-accounts'){
        if(!subscriptionAccounts)throw new ChatError('此运行实例没有配置订阅账号。');const input=await body(req,1000);
        const result=await subscriptionAccounts.select(input.accountId,input.revision,{verify:subscriptionVerifier,busy:()=>Boolean(activeId||curator.running||backgroundRunning||spaceReview?.running||phone.status().busy)});
        catalogs.clear();store.logActivity('subscription_account','switched','已切换至订阅 '+result.active);return json(res,200,result);
      }
      if(req.method==='GET'&&url.pathname==='/api/subscription-quota')return json(res,200,subscriptionAccounts?(url.searchParams.get('all')==='1'?await subscriptionAccounts.quotas():await subscriptionAccounts.quota(url.searchParams.get('account')||subscriptionAccounts.current().id)):await readSubscriptionQuota());
      if (req.method === 'GET' && url.pathname === '/api/subscription-usage') {
        let text='';try{text=await readFile(new URL('../data/subscription-usage.jsonl',import.meta.url),'utf8');}catch(e){if(e.code!=='ENOENT')throw e;}
        return json(res,200,subscriptionUsageView(text,store.usage()));
      }
      if (req.method === 'GET' && url.pathname === '/api/usage') {
        const rows = store.usage().filter(r=>!['subscription','chatgpt-web'].includes(r.metadata?.connection)), today = new Date(), groups = new Map();
        for (const row of rows) {
          if(row.status==='not_billed')continue;
          const period = melbourneDay(new Date(row.created_at)).slice(0,7) === melbourneDay(today).slice(0,7) ? 'month' : 'older';
          const key = `${period}:${row.model}`;
          if (!groups.has(key)) groups.set(key,{ period,model:row.model,calls:0,unknown:0,input:0,output:0,cacheRead:0,cacheWrite:0,thinking:0,searches:0,fetches:0 });
          const g = groups.get(key); g.calls++; if (!row.usage || row.status !== 'complete') g.unknown++;
          g.input += row.usage?.input_tokens || 0; g.output += row.usage?.output_tokens || 0;
          g.cacheRead += row.usage?.cache_read_input_tokens || 0; g.cacheWrite += row.usage?.cache_creation_input_tokens || 0;
          g.searches+=row.usage?.server_tool_use?.web_search_requests||0;g.fetches+=row.usage?.server_tool_use?.web_fetch_requests||0;
          g.thinking += row.usage?.output_tokens_details?.thinking_tokens || 0;
        }
        const memoryCalls=store.usage().filter(r=>r.purpose.startsWith('memory:')&&r.status!=='not_billed'&&melbourneDay(new Date(r.created_at)).slice(0,7)===melbourneDay(today).slice(0,7));
        return json(res,200,{memory:{apiCalls:memoryCalls.filter(r=>r.metadata?.connection!=='subscription').length,subscriptionCalls:memoryCalls.filter(r=>r.metadata?.connection==='subscription').length}, groups:[...groups.values()],recent:rows.slice(0,30).map(r=>({...r,cost:costBreakdown(r.usage,r.model,r.metadata?.connection||'api',r.metadata?.pricingVersion),cache:cacheMetrics(r.usage)})),since:rows.at(-1)?.created_at || null,schedule:store.schedule(),budget:budgetReport(store) });
      }
      if (url.pathname === '/api/entries' && req.method === 'GET') {
        const kind = url.searchParams.get('kind');
        if (!['note','calendar','memory','diary','photo','anniversary'].includes(kind)) throw new ChatError('无效的分类。');
        const character = 'original';
        const entries=filterArtifactEntries(store,kind,url.searchParams.get('conversation')??'all').filter(e => kind === 'calendar' || ((e.data.characterId || 'original') === character || (kind === 'memory' && e.data.characterId === 'shared')));
        return json(res,200,{updateToken:entryUpdateToken(entries),...(kind==='memory'?{memoryGroups:memoryUpdateGroups(entries)}:{}),entries});
      }
      if (url.pathname === '/api/versions' && req.method === 'GET') return json(res,200,{ versions:store.versions(url.searchParams.get('id') || '') });
      if (url.pathname === '/api/calendar/range' && req.method === 'POST') {
        const input=await body(req); let dates;
        try {dates=dateRange(input.from,input.to);}catch(e){throw new ChatError(e.message);}
        const values=dates.map(date=>validateEntry('calendar',{...input.data,date}));store.putCalendarRange(values);return json(res,200,{created:values.length});
      }
      if (url.pathname === '/api/entries/pin' && req.method === 'POST') {
        const input=await body(req),entry=store.entry(input.id||'');
        if(entry?.kind!=='note'||typeof input.pinned!=='boolean')throw new ChatError('请选择现有纸条。');
        try{return json(res,200,store.putEntry('note',{...entry.data,pinned:input.pinned},entry.id,input.revision));}catch(e){if(e.message==='REVISION_CONFLICT')return json(res,409,{error:'纸条已修改，请重新打开。'});throw e;}
      }
      if (url.pathname === '/api/entries/delete' && req.method === 'POST') {
        const input = await body(req),entry = store.entry(input.id || '');
        if (!entry) return json(res,404,{error:'内容已经不存在，请刷新。'});
        if (!['note','calendar','diary','photo','anniversary'].includes(entry.kind)) throw new ChatError('此分类不支持这个删除入口。');
        try { if(entry.kind==='note'&&!entry.data.trashed){store.putEntry('note',{...entry.data,trashed:true,trashedAt:new Date().toISOString(),trashedBy:'user'},entry.id,input.revision);return json(res,200,{trashed:true});}store.deleteEntry(entry.id,input.revision); return json(res,200,{deleted:true}); }
        catch(e) { if (e.message === 'REVISION_CONFLICT') return json(res,409,{error:'内容已发生变化，请重新打开后再决定是否删除。'}); throw e; }
      }
      if (url.pathname === '/api/entries' && req.method === 'POST') {
        const input = await body(req,uploadLimits.imageRequestBytes), old = input.id ? store.entry(input.id) : null;
        if (input.id && !old) throw new ChatError('这条内容不存在，请刷新。');
        if (old?.data.author === 'claude' && input.kind === 'note') throw new ChatError('对方的小纸条保留原文，你可以写一张回复。');
        const data = validateEntry(input.kind,input.data);
        if(['note','diary'].includes(input.kind)){
          if(old){if(Object.hasOwn(old.data,'sourceConversation'))data.sourceConversation=old.data.sourceConversation;}
          else if(input.conversation!==undefined&&input.conversation!==null&&input.conversation!=='unassigned'){
            if(typeof input.conversation!=='string'||!store.hasConversation(input.conversation))throw new ChatError('请选择有效故事。');
            data.sourceConversation=input.conversation;
          }
        }
        if(input.kind==='note' && old)data.pinned=Boolean(old.data.pinned);
        if (['memory','note','diary','photo','anniversary'].includes(input.kind)) {
          const character = input.data.characterId || 'original';
          if (!['original',...(input.kind === 'memory'?['shared']:[])].includes(character)) throw new ChatError('当前仅保留一个身份。');
          data.characterId = character;
        }
        if (input.kind === 'memory' && data.status === 'approved') {
          const total = store.entries('memory').filter(e => e.id !== input.id && e.data.status === 'approved' && ['original','shared'].includes(e.data.characterId || 'original')).reduce((n,e) => n+e.data.text.length,0)+data.text.length;
          if (total > 16000) throw new ChatError('手工记忆版最多认可 16000 字；大规模历史检索会在后续加入。');
        }
        if(input.kind==='memory'&&old){for(const key of ['automatic','factKey','sourceTurnId','sourceConversation','sourceQuote','sourceInvalidated'])if(key in old.data)data[key]=old.data[key];if(old.data.sourceInvalidated&&data.status==='approved')throw new ChatError('原始消息已修改或删除。请新建一张由你独立确认来源的记忆。');}
        try { return json(res,200,store.putEntry(input.kind,data,input.id,input.revision)); }
        catch (error) { if (error.message === 'REVISION_CONFLICT') return json(res,409,{ error:'内容已在另一窗口修改，请刷新后再编辑。' }); throw error; }
      }
      if (req.method === 'GET' && url.pathname === '/api/models') {
        const connection=url.searchParams.get('connection')||store.preferences().connection;
        if (!(connection==='google'?googleModels.some(item=>googleCredentials.has(item.id)):connectionReady(connection))) return json(res, 503, { error: connection==='google'?'请先在运行 Roche 的电脑上配置此模型的独立 APIPod Key。':connection==='apipod'?'请先在下方配置 APIPod Key。':'请先配置 API Key。' });
        try { return json(res, 200, { models: await getModels(url.searchParams.get('connection')||store.preferences().connection) }); }
        catch { return json(res, 502, { error: '暂时无法读取可用模型，请稍后重试。' }); }
      }
      if (req.method === 'POST' && url.pathname === '/api/settings') {
        const input = await body(req, uploadLimits.settingsRequestBytes), patch = validateTaskSettings(input);
        if('writingConversation' in input){if(input.writingConversation&&!store.hasConversation(input.writingConversation))throw new ChatError('请选择有效故事。');patch.writingConversation=input.writingConversation;}
        const current=store.preferences(),connection=input.connection??current.connection;
        if(!['api','subscription','apipod','openai','google'].includes(connection))throw new ChatError('当前版本不支持这个连接方式。');
        const memoryConnection=patch.memoryConnection??current.memoryConnection??'follow';
        if('connection' in input){
          if(activeId)throw new ChatError('请等当前回复结束后再切换连接。');
          if(typeof input.model!=='string'||!input.model)throw new ChatError('请同时选择该连接可用的模型。');
          await getModels(connection);patch.connection=connection;
          if(connection!==current.connection){if(memoryConnection==='follow')patch.memoryModel='follow';patch.writingModel='follow';}
        }
        if('memoryConnection' in input&&memoryConnection==='follow'&&memoryConnection!==current.memoryConnection)patch.memoryModel='follow';
        for(const key of ['memoryModel','writingModel'])if(key in input){
          if(typeof input[key]!=='string'||!input[key]||input[key].length>150)throw new ChatError('后台模型标识无效。');
          patch[key]=input[key];
        }
        for(const key of ['memoryModel','writingModel']){
          const fixed=key==='memoryModel'&&memoryConnection==='openai';
          if(!(key in patch)&&!(key==='memoryModel'&&'memoryConnection' in input))continue;
          const selected=patch[key]??current[key],target=fixed?'openai':connection;
          if(fixed){
            if(!selected||['follow','legacy'].includes(selected))throw new ChatError('请为官方 OpenAI 记忆整理选择独立模型。');
            if(!openaiCredentials.has())throw new ChatError('请先配置官方 OpenAI API Key，记忆整理不会改走聊天连接。');
          }
          if(!['follow','legacy'].includes(selected)){
            const models=await getModels(target);
            if(!models.some(m=>m.id===selected))throw new ChatError(key==='memoryModel'?'记忆整理模型不属于所选整理连接。':'后台模型不属于当前连接。');
          }
        }

        if ('homeTitle' in input) { if (typeof input.homeTitle !== 'string' || !input.homeTitle.trim() || input.homeTitle.trim().length > 60) throw new ChatError('首页标题需要 1–60 个字符。'); patch.homeTitle = input.homeTitle.trim(); }
        if ('pinnedConversations' in input) { const ids = input.pinnedConversations; if (!Array.isArray(ids) || ids.length > 50 || ids.some(id => typeof id !== 'string' || !store.hasConversation(id))) throw new ChatError('请选择存在的对话。'); patch.pinnedConversations = [...new Set(ids)]; }
        if ('persona' in input) {if(typeof input.persona!=='string'||input.persona.length>8000)throw new ChatError('相处设定最多 8000 字。');patch.persona=input.persona.trim();}
        for (const key of ['timestamps','proactive']) if (key in input) { if (typeof input[key] !== 'boolean') throw new ChatError('开关值无效。'); patch[key] = input[key]; }
        if ('proactiveConversation' in input) { if (!store.hasConversation(input.proactiveConversation)) throw new ChatError('请选择存在的对话。'); patch.proactiveConversation = input.proactiveConversation; }
        for (const key of ['userName', 'companionName']) if (key in input) {
          if (typeof input[key] !== 'string' || !input[key].trim() || input[key].trim().length > 40) throw new ChatError('昵称需要 1–40 个字符。');
          patch[key] = input[key].trim();
        }
        for (const key of ['userAvatar', 'companionAvatar']) if (key in input) {
          const value = input[key];
          if (typeof value !== 'string' || value.length > uploadLimits.avatarChars) throw new ChatError('头像文件太大。');
          if (value) {
            if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new ChatError('请使用图片选择器上传头像。');
            const bytes = Buffer.from(value.split(',')[1], 'base64');
            if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new ChatError('头像格式无效。');
          }
          patch[key] = value;
        }
        if ('model' in input) {
          if (typeof input.model !== 'string' || input.model.length > 150) throw new ChatError('模型标识无效。');
          if ('connection' in input || input.model !== publicPreferences().model) {
            let available;
            try { available = await getModels(connection); } catch { throw new ChatError('无法验证模型，请稍后重试。'); }
            if (!available.some(item => item.id === input.model)) throw new ChatError('请选择账户可用的模型。');
          }
          patch.model = input.model;
        }
        if('openaiEffort' in input){
          if(connection!=='openai')throw new ChatError('请先选择 OpenAI 连接。');
          const selected=input.model||store.preferences().model;
          patch.openaiEfforts={...store.preferences().openaiEfforts,[selected]:openaiEffort(selected,input.openaiEffort)};
        }
        if('googleEffort' in input){
          if(connection!=='google')throw new ChatError('请先选择 Google 连接。');
          const selected=input.model||store.preferences().model;
          patch.googleEfforts={...store.preferences().googleEfforts,[selected]:googleReasoningOptions(selected,input.googleEffort).thinkingEffort};
        }
        if(store.preferences().revision!==current.revision)return json(res,409,{error:'设置已在另一窗口修改，请重新打开后再保存。'});
        store.updatePreferences(patch);
        if ('proactive' in patch || 'proactiveConversation' in patch) proactive.reset();
        return json(res, 200, publicPreferences());
      }
      const messageResource=/^\/api\/messages\/([^/]+)\/(?:attachments\/(legacy|\d{1,2})|(details))$/.exec(url.pathname);
      if(['GET','HEAD'].includes(req.method)&&messageResource){
        const conversation=url.searchParams.get('conversation'),revision=Number(url.searchParams.get('revision'));
        if(!conversation||!store.hasConversation(conversation)||!Number.isSafeInteger(revision)||revision<1)return json(res,404,{error:'消息内容已不存在，请刷新后查看。'});
        const turn=store.get(decodeURIComponent(messageResource[1]));
        if(!turn||turn.conversation_id!==conversation)return json(res,404,{error:'消息内容不属于本对话。'});
        if(turn.revision!==revision)return json(res,409,{error:'消息已修改，请刷新后查看。'});
        const role=url.searchParams.get('role')||'user';
        if(!['user','assistant'].includes(role))return json(res,404,{error:'消息附件角色无效。'});
        const resource=messageResource[3]?detailView(turn,revision):attachmentResource(turn,messageResource[2],revision,role,url.searchParams.get('transcript')==='1');
        if(!resource)return json(res,404,{error:'消息内容已删除或不可查看。'});
        const content=messageResource[3]?Buffer.from(JSON.stringify(resource)):resource.body;
        const etag='"'+createHash('sha256').update(content).digest('hex')+'"';
        res.setHeader('Cache-Control','private, no-cache');res.setHeader('ETag',etag);
        if(req.headers['if-none-match']===etag&&!req.headers.range){res.writeHead(304);return res.end();}
        res.setHeader('Content-Type',messageResource[3]?'application/json; charset=utf-8':resource.contentType);
        res.setHeader('Content-Length',content.length);
        if(!messageResource[3]&&resource.name)res.setHeader('Content-Disposition',"inline; filename*=UTF-8''"+encodeURIComponent(resource.name));
        if(resource.kind==='video'){
          res.setHeader('Accept-Ranges','bytes');
          if(req.headers.range&&(!req.headers['if-range']||req.headers['if-range']===etag)){
            const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
            const suffix=match&&!match[1],start=match?(suffix?Math.max(0,content.length-Number(match[2])):Number(match[1])):NaN;
            const end=match?(suffix||!match[2]?content.length-1:Math.min(content.length-1,Number(match[2]))):NaN;
            if(!match||(!match[1]&&!match[2])||(suffix&&Number(match[2])===0)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=content.length){res.setHeader('Content-Range',`bytes */${content.length}`);res.setHeader('Content-Length','0');res.writeHead(416);return res.end();}
            res.setHeader('Content-Range',`bytes ${start}-${end}/${content.length}`);res.setHeader('Content-Length',end-start+1);res.writeHead(206);return res.end(req.method==='HEAD'?undefined:content.subarray(start,end+1));
          }
        }
        res.writeHead(200);return res.end(req.method==='HEAD'?undefined:content);
      }
      if(req.method==='GET'&&url.pathname==='/api/messages/context'){
        const conversation=url.searchParams.get('conversation')||'main';
        if(!store.hasConversation(conversation))throw new ChatError('对话不存在。');
        const result=store.around(url.searchParams.get('id'),conversation);
        if(!result)return json(res,404,{error:'消息已删除或不属于本对话。'});
        return json(res,200,pageView(result));
      }
      if (req.method === 'GET' && url.pathname === '/api/messages') {
        const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : Number.MAX_SAFE_INTEGER;
        if (!Number.isSafeInteger(before) || before < 1) return json(res, 400, { error: '无效的历史位置。' });
        const conversation = url.searchParams.get('conversation') || 'main';
        if (!store.hasConversation(conversation)) throw new ChatError('对话不存在。');
        const version=browserVersion(conversation);
        if(!url.searchParams.has('before')&&url.searchParams.get('version')===version)return json(res,200,{unchanged:true,version,activeId});
        return json(res, 200, { ...pageView(store.page(before,conversation)),persona:{startSeq:store.conversationPersona(conversation).startSeq},mode:conversationMode(store,conversation),revision:store.conversationRevision(conversation),version,activeId });
      }
      if (req.method === 'POST' && url.pathname === '/api/messages') {
        if (activeId) return json(res,409,{ error:'请等当前回复结束后再修改消息。' });
        const input = await body(req,uploadLimits.chatRequestBytes),turn = typeof input.id === 'string' ? store.get(input.id) : null;
        if (!turn || turn.conversation_id !== input.conversation || !store.hasConversation(input.conversation)) return json(res,404,{ error:'没有找到这条消息。' });
        if (input.action === 'edit' && turn.seq < store.conversationPersona(input.conversation).startSeq) throw new ChatError('这段已归档的历史只供回看，请从新消息继续。');
        if (!['user','assistant'].includes(input.role) || !['edit','delete'].includes(input.action)) throw new ChatError('无效的消息操作。');
        if (input.action === 'edit' && typeof input.text !== 'string') throw new ChatError('消息文字格式无效。');
        if (input.action === 'edit' && input.role === 'user' && input.text.length > 8000) throw new ChatError('我的消息最多 8,000 个字符。');
        try { return json(res,200,{ turn:toMessageView(store.changeMessage(turn.id,input.role,input.action,input.text?.trim(),input.revision,input.segment,input.attachments)) }); }
        catch (e) { if(e.message==='INVALID_SEGMENT')return json(res,400,{error:'无效的消息分条。'}); if (e.message === 'REVISION_CONFLICT') return json(res,409,{ error:'消息已发生变化，请刷新后操作。' }); throw e; }
      }
      if (req.method === 'POST' && url.pathname === '/api/chat') {
        if(store.recoveryStatus().pending){store.recoverResults();if(store.recoveryStatus().pending)return json(res,503,{error:'已有生成结果正在等待补存，请稍后刷新，不必重新生成。'});}
        if (req.headers['x-csrf-token'] !== csrfToken || !req.headers['content-type']?.startsWith('application/json')) {
          return json(res, 403, { error: '页面已过期，请刷新后重试。' });
        }
        const input = await body(req,uploadLimits.chatRequestBytes);
        const settings = publicPreferences();
        const selectedModel = settings.model;
        const conversation = input.conversation || 'main';
        if (!store.hasConversation(conversation)) throw new ChatError('对话不存在。');
        if (typeof input.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.id)) return json(res, 400, { error: '消息标识无效。' });
        if(!['api','subscription','apipod','openai','google'].includes(settings.connection))throw new ChatError('当前版本不支持这个连接方式。');
        if (!connectionReady(settings.connection) || !selectedModel) return json(res, 503, { error: '尚未配置当前连接，请先在模型设置中选择。' });
        let turn = store.get(input.id);
        if (turn && turn.conversation_id !== conversation) return json(res,404,{ error:'当前对话中没有这条消息。' });
        if (turn && (input.regenerate || input.retry) && turn.seq < store.conversationPersona(conversation).startSeq) throw new ChatError('这段已归档的历史只供回看，不能重新生成。');
        if (turn?.status === 'complete' && !input.regenerate) return json(res, 200, { turn:toMessageView(turn) });
        if (activeId) return json(res, 409, { error: '正在回复，请稍等。' });
        if (turn) {
          if (input.regenerate) {
            try { turn = store.regenerate(turn.id,input.revision); }
            catch (e) { if (e.message === 'REVISION_CONFLICT') return json(res,409,{ error:'消息已变化，请刷新后再生成。' }); throw e; }
          } else {
          if (!input.retry || store.latest(conversation)?.id !== turn.id) return json(res, 409, { error: '只能重试最近一条未完成的消息。' });
          turn = store.retry(turn.id);
          }
        } else {
          if(input.continue===true){
            if(input.text||input.image||input.attachment||input.retry||input.regenerate)throw new ChatError('续写不能同时提交消息或附件。');
            try{turn=store.beginContinuation(input.id,conversation,input.anchorId,input.anchorRevision);}catch(e){if(e.message==='CONTINUE_CONFLICT')return json(res,409,{error:'请等待最后一条回复完成，或刷新后再续写。'});throw e;}
          }else{
          if(Array.isArray(input.image)||Array.isArray(input.attachment)){const pictures=input.image===undefined?[]:Array.isArray(input.image)?input.image:[input.image],files=input.attachment===undefined?[]:Array.isArray(input.attachment)?input.attachment:[input.attachment];input.attachment={kind:'bundle',items:[...pictures.map(image=>({kind:'image',image})),...files]};input.image=undefined;}
          let image='';if(input.image){image=validateEntry('photo',{image:input.image,title:'chat',text:''}).image;if(image.length>uploadLimits.chatImageChars)throw new ChatError('聊天图片太大。');}
          const attachment=validateAttachment(input.attachment);
          if(image&&attachment)throw new ChatError('每条消息请选择一份照片、文件或地点。');
          if(input.retry||typeof input.text!=='string'||input.text.length>8000||(!input.text.trim()&&!image&&!attachment))return json(res,400,{error:'请输入 1–8,000 个字，或选择照片、文件或地点。'});
          turn = store.begin(input.id, input.text.trim(),conversation,false,image,attachment);
          }
        }
        activeId = turn.id;
        activeController=new AbortController();let partial='',lastCheckpoint=0;const thinkingBlocks=[];let thinkingCheckpoint=0;
        const monologueEnabled=store.conversationPersona(conversation).characterMonologue,monologueBlocks=[];
        const saveThinking=()=>store.checkpointWrite(()=>{store.saveThinking(turn.id,turn.revision,thinkingBlocks);if(monologueEnabled||monologueBlocks.length)store.saveMonologue(turn.id,turn.revision,monologueBlocks);});
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
        const emit = data => { if (!res.destroyed) res.write(JSON.stringify(data.turn?{...data,turn:toMessageView(data.turn)}:data) + '\n'); };
        saveThinking();turn=store.get(turn.id);
        emit({ type: 'accepted', turn, ...(input.regenerate ? {truncateAfter:turn.seq} : {}) });
        const heartbeat=setInterval(()=>emit({type:'ping'}),15000);
        let cameraUsed=false;const chatSignal=AbortSignal.any([activeController.signal,AbortSignal.timeout(240000)]);
        // Finish and persist even when a browser closes; a refreshed page can recover it.
        try {
          const result = await converse({ store,provider,apiKey, model: selectedModel, settings, conversation,messages: store.context(turn,settings.timestamps,{settings}),
            sourceTurnId:turn.id,continuation:Boolean(turn.continuation),onEvent:emit,
            onThinking:(text,round)=>{const safe=redact(text);const block=thinkingBlocks.at(-1);if(block?.round===round)block.text+=safe;else thinkingBlocks.push({round,text:safe});if(Date.now()-thinkingCheckpoint>1500){saveThinking();thinkingCheckpoint=Date.now();}emit({type:'thinking',text:safe,round});},
            onMonologue:({text,round,complete})=>{const safe=redact(text);let block=monologueBlocks.at(-1);if(block?.round!==round){block={round,text:'',complete:false};monologueBlocks.push(block);}block.text+=safe;if(complete!==undefined)block.complete=complete;if(complete!==undefined||Date.now()-thinkingCheckpoint>1500){saveThinking();thinkingCheckpoint=Date.now();}emit({type:'monologue',text:safe,round,...(complete===undefined?{}:{complete})});},
            camera:target=>{if(cameraUsed)throw new ChatError('本轮已请求过一张照片，不重复拍摄。');cameraUsed=true;if(typeof input.deviceId!=='string'||input.deviceId.length>80)throw new ChatError('请刷新当前设备后再使用相机。');return cameras.request({deviceId:input.deviceId,conversation,target:resolveCameraTarget(target,input.deviceKind,homeCameraAvailable()),emit,signal:chatSignal});},
            readOnly:Boolean(input.regenerate || turn.regenerating),
            onDelta: text => {partial+=text;if(Date.now()-lastCheckpoint>=1500){store.checkpointWrite(()=>store.savePartial(turn.id,redact(partial)));lastCheckpoint=Date.now();}emit({ type: 'delta', text });}, signal: chatSignal });
          if (!result.text?.trim()) throw new ChatError('没有收到文字回复，请重试。');
          saveThinking();
          const saved = await store.commitReply(turn,{...result,text:redact(result.text),model:redact(result.model)},thinkingBlocks,monologueBlocks);
          if(saved?.stale){const current=store.get(turn.id);if(current)emit({type:'failed',turn:{...current,error:'消息已修改，旧回复没有覆盖新版本。'}});return;}
          emit({ type: 'done', turn: saved });
          if(store.memoryShadow?.status().configured)void store.memoryShadow.run(conversation,turn.user_text,{sceneTurnId:turn.id}).catch(()=>{});
        } catch (error) {
          if(error.resultPending){emit({type:'failed',turn:{...store.get(turn.id),error:'回复已生成并暂存，正在等待补存；请勿重新生成。'}});return;}
          saveThinking();
          if(activeController.signal.aborted){
            try{const saved=partial.trim()?await store.commitReply(turn,{text:redact(partial),model:selectedModel,reason:'user_stopped'},thinkingBlocks,monologueBlocks):store.fail(turn.id,'已停止生成，可以重试。');if(!saved?.stale)emit({type:saved.status==='complete'?'done':'failed',turn:saved});}
            catch(saveError){if(!saveError.resultPending)throw saveError;emit({type:'failed',turn:{...store.get(turn.id),error:'已停止，收到的文字已暂存，正在等待补存。'}});}return;
          }
          const message = error instanceof ChatError ? error.message : error.name === 'TimeoutError'
            ? '等待回复超时，请稍后重试。' : '连接中断，请检查网络后重试。';
          if(partial.trim())store.checkpointWrite(()=>store.savePartial(turn.id,redact(partial)));
          emit({ type: 'failed', turn: store.fail(turn.id, message+(partial.trim()?' 已保留生成片段；重试会重新调用模型。':'')) });
        } finally { clearInterval(heartbeat);activeId = null; activeController=null; res.end(); }
        return;
      }
      json(res, 404, { error: '没有找到这个页面。' });
    } catch (error) {
      if (!res.headersSent) json(res, error instanceof ChatError ? 400 : 500, {
        error: error instanceof ChatError ? error.message : '暂时无法完成操作，请稍后重试。',
      });
      else res.end();
    }
  });
  server.requestTimeout = 150000;
  let timer,memoryTimer,selectionTimer,recoveryTimer,semanticTimer,digestTimer,memoryIndex=0,semanticIndex=0;
  server.on('listening',()=>{semanticTimer=setInterval(guardBackgroundTask('semantic_index',async()=>{if(activeId||backgroundRunning||store.recoveryStatus().pending)return;const list=store.conversations();if(list.length){const c=list[(semanticIndex++)%list.length].id;const result=await store.memorySemantic?.indexBatch(c,8,liveIndex);if(!result?.busy&&result?.indexed===0&&!activeId&&!backgroundRunning)await store.writingResearch?.indexBatch(c,4);}}),5000);semanticTimer.unref();});
  server.on('close',()=>clearInterval(semanticTimer));
  server.on('listening',()=>{recoveryTimer=setInterval(guardBackgroundTask('result_recovery',()=>store.recoverResults()),1500);recoveryTimer.unref();});
  server.on('close',()=>clearInterval(recoveryTimer));
  server.on('listening',()=>{digestTimer=setInterval(()=>scanSuggestions({idle:true}),3600000);digestTimer.unref();});
  server.on('close',()=>clearInterval(digestTimer));
  server.on('listening',()=>{selectionTimer=setInterval(guardBackgroundTask('selection_queue',()=>store.recoveryStatus().pending?undefined:curator.drainSelections()),1500);selectionTimer.unref();});
  server.on('close',()=>{clearInterval(selectionTimer);phone.close();});
  server.on('listening',() => {
    const scheduledTick=guardBackgroundTask('background_schedule',async()=>{
      if(store.recoveryStatus().pending)return;
      const ready=connectionReady(store.preferences().connection);
      await Promise.all([ready?proactive.tick():Promise.resolve(),backgroundTick()]);
    });
    timer=setInterval(scheduledTick,60000);timer.unref();
    guardBackgroundTask('background_schedule',backgroundTick)();
    memoryTimer=setInterval(guardBackgroundTask('memory_poll',async()=>{
      if(curator.running||activeId||spaceReview.running)return;
      if(store.recoveryStatus().pending){store.recoverResults();return;}
      const list=store.conversations();
      for(let i=0;i<list.length;i++){
        const c=list[(memoryIndex++)%list.length],status=store.memory.queueStatus(c.id);
        if((status.enabled||status.imports.some(i=>i.status==='queued'))&&status.pending){
          const result=await curator.run(c.id).catch(()=>({error:true}));
          if(!result.queued&&!result.empty&&!result.paused&&!result.unconfigured)return;
        }
      }
      for(const c of list){
        const status=store.statistics.summary(c.id);
        if(status.enabled&&status.coverage.pending&&status.failures<3){
          const result=await curator.statistics(c.id).catch(()=>({error:true}));
          if(!result.queued&&!result.paused&&!result.empty&&!result.unconfigured)break;
        }
      }
    }),15000);memoryTimer.unref();
  });
  server.on('close',() => { wechat.close();wechatDb.close(); clearInterval(timer);clearInterval(memoryTimer);spaceReview.stop();curator.stop(); proactive.stop(); eveningWriting.stop(); });
  return server;
}
