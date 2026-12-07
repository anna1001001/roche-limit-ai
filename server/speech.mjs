import {createHash,randomUUID} from 'node:crypto';
import {ChatError} from './anthropic.mjs';
import {cleanReply} from './reply-clean.mjs';
import {plainReply,splitReply} from '../public/burst.js';
import {artifactBrowseScope} from './identity.mjs';
const clipHash=(id,revision,voice,settings,text,role='assistant')=>createHash('sha256').update(JSON.stringify([id,revision,voice,settings,text,'mp3_44100_128',...(role==='user'?['user']:[])])).digest('hex');

export const speechDefaults={model:'eleven_v4',stability:0.5,similarity:0.75};
export function validateSpeechSettings(input){
 const out={};
 if(!['eleven_v4','eleven_v3','eleven_multilingual_v2'].includes(input.model))throw new ChatError('请选择支持的语音模型。');
 out.model=input.model;
 for(const key of ['stability','similarity']){if(typeof input[key]!=='number'||!Number.isFinite(input[key])||input[key]<0||input[key]>1)throw new ChatError('语音参数应在 0–1 之间。');out[key]=input[key];}
 if(out.model==='eleven_v3'&&![0,0.5,1].includes(out.stability))throw new ChatError('Eleven v3 的稳定性请选择 0、0.5 或 1。');
 return out;
}
export function installSpeech(db){
 db.exec('CREATE TABLE IF NOT EXISTS phone_favorites(id TEXT PRIMARY KEY,line_id TEXT NOT NULL UNIQUE,conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,transcript TEXT NOT NULL,audio BLOB NOT NULL,created_at TEXT NOT NULL)');
 db.exec(`CREATE TABLE IF NOT EXISTS speech_clips (
 id TEXT PRIMARY KEY, cache_key TEXT NOT NULL UNIQUE, turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, model TEXT NOT NULL, chars INTEGER NOT NULL, created_at TEXT NOT NULL,
 credits REAL, audio BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS speech_attempts (id TEXT PRIMARY KEY,created_at TEXT NOT NULL,model TEXT NOT NULL,chars INTEGER NOT NULL,status TEXT NOT NULL,credits REAL);`);
 if(!db.prepare('PRAGMA table_info(speech_clips)').all().some(c=>c.name==='transcript'))db.exec('ALTER TABLE speech_clips ADD COLUMN transcript TEXT');
 if(!db.prepare('PRAGMA table_info(speech_clips)').all().some(c=>c.name==='source_role'))db.exec("ALTER TABLE speech_clips ADD COLUMN source_role TEXT NOT NULL DEFAULT 'assistant'");
 db.exec('CREATE INDEX IF NOT EXISTS speech_clips_created ON speech_clips(created_at DESC,id DESC)');
 return {
  library(offset=0,scope='all'){
   const where=" FROM speech_clips s JOIN turns t ON t.id=s.turn_id JOIN conversations c ON c.id=t.conversation_id WHERE c.deleted=0 AND ((s.source_role='user' AND t.user_deleted=0) OR (s.source_role='assistant' AND t.assistant_deleted=0))";
   const filter=scope==='all'?'':scope==='unassigned'?' WHERE source_conversation IS NULL':' WHERE source_conversation=?';
   const rows=db.prepare('SELECT * FROM (SELECT s.id,s.cache_key,s.turn_id,s.revision,s.model,s.chars,s.created_at,s.credits,s.transcript,s.source_role,t.user_text,t.revision source_revision,t.assistant_text,c.title conversation_title,c.id source_conversation'+where+" UNION ALL SELECT f.id,NULL,NULL,1,'phone',length(f.transcript),f.created_at,NULL,f.transcript,'assistant',NULL,1,NULL,c.title,c.id FROM phone_favorites f JOIN conversations c ON c.id=f.conversation WHERE c.deleted=0)"+filter+' ORDER BY created_at DESC,id DESC LIMIT 31 OFFSET ?').all(...(filter.includes('=?')?[scope,offset]:[offset]));
   return {rows:rows.slice(0,30),hasMore:rows.length>30};
  },
  favoriteAudio(id){return db.prepare('SELECT f.audio FROM phone_favorites f JOIN conversations c ON c.id=f.conversation WHERE f.id=? AND c.deleted=0').get(id)?.audio;},
  recoverTranscript(id,text){db.prepare('UPDATE speech_clips SET transcript=? WHERE id=? AND transcript IS NULL').run(text,id);},
  find:key=>db.prepare('SELECT id,credits FROM speech_clips WHERE cache_key=?').get(key),
  get:id=>db.prepare('SELECT * FROM speech_clips WHERE id=?').get(id),
  list:(id,revision,role='assistant')=>db.prepare('SELECT id,model,chars,created_at,credits FROM speech_clips WHERE turn_id=? AND revision=? AND source_role=? ORDER BY created_at DESC LIMIT 12').all(id,revision,role),
  report(now=new Date()){
   const monthOf=d=>new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Sydney',year:'numeric',month:'2-digit'}).format(d);
   const month=monthOf(now),rows=db.prepare('SELECT created_at,model,status,credits FROM speech_attempts').all().filter(r=>monthOf(new Date(r.created_at))===month);
   return {month,calls:rows.length,credits:rows.reduce((n,r)=>n+(r.credits??0),0),unknown:rows.filter(r=>r.credits===null).length,uncertain:rows.filter(r=>r.status!=='complete').length};
  },
  begin(id,model,chars){db.prepare("INSERT INTO speech_attempts VALUES (?,?,?,?,'pending',NULL)").run(id,new Date().toISOString(),model,chars);},
  finish(id,status,credits=null){db.prepare('UPDATE speech_attempts SET status=?,credits=? WHERE id=?').run(status,credits,id);},
  save(c){db.prepare('INSERT INTO speech_clips(id,cache_key,turn_id,revision,model,chars,created_at,credits,audio,transcript,source_role) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(c.id,c.key,c.turn.id,c.turn.revision,c.model,c.chars,new Date().toISOString(),c.credits,c.audio,c.text??null,c.role??'assistant');},
  summary(){return db.prepare('SELECT status,count(*) calls,sum(chars) characters,sum(credits) credits,sum(CASE WHEN credits IS NULL THEN 1 ELSE 0 END) unknown FROM speech_attempts GROUP BY status').all();}
 };
}
export function createSpeech({store,request=fetch,now=()=>Date.now(),credentials=()=>({key:process.env.ELEVENLABS_API_KEY?.trim(),voice:process.env.ELEVENLABS_VOICE_ID?.trim()})}){
 let busy=false;
 let accountValue=null,accountFlight=null,checkedAt=-Infinity,accountKey;
 async function account(){
  const {key}=credentials();if(key!==accountKey){accountKey=key;accountValue=null;checkedAt=-Infinity;}
  if(!key)return {available:false,error:'尚未配置 ElevenLabs 密钥。'};
  if(accountFlight)return accountFlight;
  if(now()-checkedAt<60000&&accountValue)return accountValue;
  accountFlight=(async()=>{try{
   const response=await request('https://api.elevenlabs.io/v1/user/subscription',{headers:{'xi-api-key':key},redirect:'error',signal:AbortSignal.timeout(15000)});
   if(!response.ok)throw Error(response.status===401||response.status===403?'无法读取余额，请检查密钥的账户读取权限。':'ElevenLabs 余额暂时无法读取。');
   const value=await response.json(),used=value.character_count,limit=value.character_limit;
   if(!Number.isFinite(used)||!Number.isFinite(limit)||used<0||limit<0)throw Error('上游未提供有效余额。');
   accountValue={available:true,used,limit,remaining:Math.max(0,limit-used),updatedAt:new Date(now()).toISOString(),stale:false};
  }catch(e){accountValue={...(accountValue||{available:false}),stale:true,error:e.message?.startsWith('无法读取')||e.message?.startsWith('上游未')?e.message:'ElevenLabs 余额暂时无法读取。'};}
  finally{checkedAt=now();accountFlight=null;}return accountValue;})();return accountFlight;
 }
 const settings=()=>({...speechDefaults,...store.preferences().speech});
 const status=()=>({configured:Boolean(credentials().key&&credentials().voice),voiceConfigured:Boolean(credentials().voice),keyConfigured:Boolean(credentials().key),settings:settings(),usage:store.speech.summary()});
 function turnFor(id,revision,role='assistant'){if(!['user','assistant'].includes(role))throw new ChatError('语音来源无效。');const t=store.get(id);if(!t||!store.hasConversation(t.conversation_id)||(role==='user'?t.user_deleted:(t.assistant_deleted||t.status!=='complete'))||t.revision!==revision)throw new ChatError('这条回复已改变或不可用，请重新打开语音面板。');return t;}
 return {status,account,usage:()=>store.speech.report(new Date(now())),
  library(offset=0,scope='all'){
   if(!Number.isSafeInteger(offset)||offset<0)throw new ChatError('录音分页位置无效。');
   const {rows,hasMore}=store.speech.library(offset,artifactBrowseScope(store,scope)),{voice}=credentials();
   const clips=rows.map(row=>{
    let text=row.transcript;
    if(text===null&&row.revision===row.source_revision&&voice){
     const source=row.source_role==='user'?row.user_text:cleanReply(row.assistant_text),candidates=new Set([plainReply(source),...splitReply(source)].map(t=>t.trim()));
     for(const candidate of candidates){
      for(const s of [{...settings(),model:row.model},{...speechDefaults,model:row.model}]){
       if(clipHash(row.turn_id,row.revision,voice,s,candidate,row.source_role)===row.cache_key){text=candidate;store.speech.recoverTranscript(row.id,text);break;}
      }if(text!==null)break;
     }
    }
    return {id:row.id,model:row.model,characters:row.chars,createdAt:row.created_at,credits:row.credits,sourceConversation:row.source_conversation,conversationTitle:row.conversation_title,role:row.source_role,text,textKind:text!==null?'snapshot':'unavailable'};
   });return {clips,nextOffset:hasMore?offset+clips.length:null};
  },
  clips(id,revision,role='assistant'){turnFor(id,revision,role);return store.speech.list(id,revision,role);},
  settings(input){const s=validateSpeechSettings(input);store.updatePreferences({speech:s});return status();},
  audio(id){const favorite=store.speech.favoriteAudio(id);if(favorite)return favorite;const c=store.speech.get(id);if(!c)throw new ChatError('语音不存在。');const t=store.get(c.turn_id);if(!t||!store.hasConversation(t.conversation_id)||(c.source_role==='user'?t.user_deleted:t.assistant_deleted))throw new ChatError('来源消息已删除或不可用。');return c.audio;},
  async generate(input){
   const role=input.role??'assistant',turn=turnFor(input.turnId,input.revision,role),text=typeof input.text==='string'?input.text.trim():'';
   if(!text||Array.from(text).length>10000)throw new ChatError('请填写 1–10,000 字的朗读内容。');
   const s=validateSpeechSettings(settings()),{key,voice}=credentials(),chars=Array.from(text).length;
   const hash=clipHash(turn.id,turn.revision,voice,s,text,role);
   const found=store.speech.find(hash);if(found)return {id:found.id,cached:true,characters:chars,credits:0,originalCredits:found.credits};
   if(!key||!voice)throw new ChatError('请先在本机 .env 配置 ElevenLabs API Key 和 Love Claude 音色 ID，再重启 Roche。');
   if(!/^[a-zA-Z0-9_-]{1,100}$/.test(voice))throw new ChatError('ElevenLabs 音色 ID 格式不正确。');
   if(busy)throw new ChatError('已有一条语音正在生成，请稍候。');
   busy=true;const id=randomUUID();let credits=null;store.speech.begin(id,s.model,chars);
   try{
    const response=await request('https://api.elevenlabs.io/v1/text-to-speech/'+encodeURIComponent(voice)+'?output_format=mp3_44100_128',{
     method:'POST',redirect:'error',signal:AbortSignal.timeout(120000),headers:{'xi-api-key':key,'content-type':'application/json','accept':'audio/mpeg'},
     body:JSON.stringify({text,model_id:s.model,voice_settings:{stability:s.stability,similarity_boost:s.similarity}})
    });
    if(!response.ok)throw new ChatError(response.status===401||response.status===403?'ElevenLabs 密钥或音色权限不可用。':response.status===429?'ElevenLabs 额度或并发限制，请检查账户后重试。':`ElevenLabs 返回 ${response.status}，未自动重试；请检查模型和服务状态。`);
    const raw=response.headers.get('character-cost');credits=raw!==null&&raw.trim()!==''&&Number.isFinite(Number(raw))&&Number(raw)>=0?Number(raw):null;
    if(!response.headers.get('content-type')?.startsWith('audio/'))throw new ChatError('ElevenLabs 未返回有效音频，未自动重试。');
    const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>30*1024*1024)throw new ChatError('音频过大，未保存；请缩短文本。');chunks.push(chunk);}
    if(!size)throw new ChatError('ElevenLabs 返回了空音频。');
    turnFor(turn.id,turn.revision,role);
    store.speech.save({id,key:hash,turn,model:s.model,chars,credits,text,role,audio:Buffer.concat(chunks)});store.speech.finish(id,'complete',credits);
    return {id,cached:false,characters:chars,credits};
   }catch(e){store.speech.finish(id,'uncertain',credits);if(e instanceof ChatError)throw e;throw new ChatError('语音请求未完成，未自动重试。上游可能已扣费，请先检查 ElevenLabs 历史。');}
   finally{busy=false;checkedAt=-Infinity;}
  }
 };
}
