import {configuredTranslation} from './local-translation.mjs';
import {openWechat} from './wechat-store.mjs';
import {configuredSemantic} from './local-semantic.mjs';
import {localEmbedder} from './memory-shadow.mjs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { mkdirSync,readFileSync,writeFileSync,existsSync } from 'node:fs';
import {randomBytes} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import {connections} from './connections.mjs';
import {createOpenaiCredentials} from './openai.mjs';
import {createGoogleCredentials} from './google-credentials.mjs';
import {createApipodCredentials} from './apipod.mjs';
import {createServer as createHttpsServer} from 'node:https';
import {defaultSubscriptionAccounts} from './subscription-accounts.mjs';

try { loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); }
catch (error) { if (error.code !== 'ENOENT') { console.error('无法读取 .env，请检查本地文件。'); process.exit(1); } }
const dataDirectory = new URL('../data/', import.meta.url);
mkdirSync(dataDirectory, { recursive: true });
let embedding=null;
try{embedding=localEmbedder({url:process.env.ROCHE_LOCAL_EMBEDDING_URL,model:process.env.ROCHE_LOCAL_EMBEDDING_MODEL});}
catch{console.warn('本地语义检索配置无效，保持关闭；聊天检索照常运行。');}
let semantic=null;try{semantic=configuredSemantic(fileURLToPath(new URL('semantic',dataDirectory)));}catch{console.warn('本地语义检索配置不可用，保留关键词检索。');}
const store = openStore(fileURLToPath(new URL('roche-limit.sqlite', dataDirectory)),{embedding,semantic});
// Warm only the offline encoder. No story text or provider call is needed.
semantic?.embedChunks('检索准备',{kind:'query'}).catch(()=>{});
semantic?.reranker?.score('照明',[{text:'["测试","手电筒",""]',chunk:0}],{timeoutMs:15000}).catch(()=>{});
semantic?.queryExpansion?.expand('测试检索准备',{timeoutMs:15000}).catch(()=>{});
let mobile;
if(process.argv.includes('--lan')){
  const path=new URL('mobile-access.json',dataDirectory);
  if(!existsSync(path))writeFileSync(path,JSON.stringify({code:randomBytes(12).toString('base64url')}),{mode:0o600});
  const {code}=JSON.parse(readFileSync(path,'utf8'));
  const addresses=Object.values(networkInterfaces()).flat().filter(v=>v.family==='IPv4'&&!v.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(v.address)).map(v=>v.address);
  mobile={code,addresses,...(existsSync(new URL('tls/server-cert.pem',dataDirectory))?{httpsPort:3443}:{})};
}
const apipodCredentials=createApipodCredentials(),openaiCredentials=createOpenaiCredentials(),googleCredentials=createGoogleCredentials();
const routes=connections(store,process.env.ANTHROPIC_API_KEY?.trim(),{apipodCredentials,openaiCredentials,googleCredentials,accounts:defaultSubscriptionAccounts});
const wechatDb=openWechat(fileURLToPath(new URL('wechat/wechat.sqlite',dataDirectory)));
const server = createApp({ store, wechatDb, mobile, translateSummary:configuredTranslation(fileURLToPath(new URL('translation-local.json',dataDirectory))),translationDirectory:fileURLToPath(new URL('thinking-translations',dataDirectory)),provider:routes.provider,modelProvider:routes.catalog,apiKey: process.env.ANTHROPIC_API_KEY?.trim(),apipodCredentials,openaiCredentials,googleCredentials, model: process.env.ANTHROPIC_MODEL?.trim(),subscriptionAccounts:defaultSubscriptionAccounts });
const port = Number(process.env.PORT || 3210);
let secureServer;
if(mobile?.httpsPort){
 secureServer=createHttpsServer({key:readFileSync(new URL('tls/server-key.pem',dataDirectory)),cert:readFileSync(new URL('tls/server-cert.pem',dataDirectory))},server.listeners('request')[0]);
 secureServer.on('error',()=>console.error('HTTPS 未能启动，请检查 3443 端口。'));
 // Connection diagnostics contain no URLs, cookies, chat text or credentials.
 if(existsSync(new URL('https-diagnostics.enabled',dataDirectory))){
  secureServer.on('connection',socket=>console.log(JSON.stringify({at:new Date().toISOString(),https:'tcp',peer:socket.remoteAddress})));
  secureServer.on('secureConnection',socket=>console.log(JSON.stringify({at:new Date().toISOString(),https:'tls-ready',peer:socket.remoteAddress,protocol:socket.getProtocol()})));
  secureServer.on('tlsClientError',(error,socket)=>console.error(JSON.stringify({at:new Date().toISOString(),https:'tls-error',peer:socket.remoteAddress,code:error.code})));
 }
 secureServer.listen(mobile.httpsPort,'0.0.0.0',()=>console.log('本地 HTTPS 已启动：3443'));
}
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? '端口已被占用，请关闭旧实例或设置 PORT 后重试。' : '启动失败，请检查本地运行环境。');
  store.close(); process.exitCode = 1;
});
server.listen(port, mobile ? '0.0.0.0' : '127.0.0.1', () => console.log(`Roche Limit 已启动：http://127.0.0.1:${server.address().port}${mobile?'（手机测试已开启）':''}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {secureServer?.close();server.close(() => { store.close(); process.exit(0); });});
