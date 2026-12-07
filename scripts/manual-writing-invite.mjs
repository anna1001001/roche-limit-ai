import {loadEnvFile} from 'node:process';
import {fileURLToPath} from 'node:url';
import {configuredSemantic} from '../server/local-semantic.mjs';
import {taskModel} from '../server/task-policy.mjs';
import {openStore} from '../server/store.mjs';
import {connections} from '../server/connections.mjs';
import {converse} from '../server/space.mjs';
import {manualWritingTrigger,manualNoteTrigger} from '../server/evening-writing.mjs';

const conversation=process.argv[2];
const noteOnly=process.argv[4]==='--note-only';
if(!conversation||process.argv[3]!=='--run'||(process.argv[4]&&!noteOnly))throw Error('用法：node scripts/manual-writing-invite.mjs <conversation-id> --run [--note-only]');
try{loadEnvFile(fileURLToPath(new URL('../.env',import.meta.url)));}catch(error){if(error.code!=='ENOENT')throw error;}
let semantic=null;try{semantic=configuredSemantic(fileURLToPath(new URL('../data/semantic',import.meta.url)));}catch{}
const store=openStore(fileURLToPath(new URL('../data/roche-limit.sqlite',import.meta.url)),{semantic});
try{
  if(!store.hasConversation(conversation))throw Error('目标对话不存在或已删除。');
  const settings=store.preferences();settings.model=taskModel(settings,'writing');
  if(settings.connection!=='subscription'||!settings.model)throw Error('临时邀请只使用当前选定的 Claude 订阅连接，未切换到 API。');
  const before=new Set([...store.entries('diary'),...store.entries('note')].map(e=>e.id));
  const {provider}=connections(store,process.env.ANTHROPIC_API_KEY?.trim());
  await converse({store,provider,model:settings.model,settings,conversation,purpose:'writing',writingEvent:noteOnly?manualNoteTrigger:manualWritingTrigger,signal:AbortSignal.timeout(180000)});
  const created=kind=>store.entries(kind).filter(e=>e.data.sourceConversation===conversation&&e.data.author==='claude'&&!before.has(e.id)).map(e=>({id:e.id,title:e.data.title||null}));
  store.logActivity('writing_invite','complete',noteOnly?'手动临时送达小纸条邀请':'手动临时送达写作邀请',conversation);
  console.log(JSON.stringify({conversation,model:settings.model,writings:created('diary'),note:created('note')}));
}finally{store.close();}
