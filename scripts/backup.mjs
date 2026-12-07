import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,cpSync,existsSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
try{
 const response=await fetch('http://127.0.0.1:3210/api/status',{signal:AbortSignal.timeout(2000)});
 if(!response.ok)throw Error('无法确认服务状态');
 if((await response.json()).activeId)throw Error('回复正在生成，请完成或停止后再备份。');
}catch(e){if(e.message?.includes('正在生成')||e.message==='无法确认服务状态')throw e;if(e.cause?.code!=='ECONNREFUSED')throw e;}
const label=new Date().toISOString().replace(/[:.]/g,'-');
const destination=join(dirname(root.replace(/[\\/]$/,'')),'roche-backups',label);
mkdirSync(destination,{recursive:true});
for(const name of ['server','public','scripts','tests','package.json','.env','.env.example','README.md','WORK-TRACKER.md','IPHONE-HTTPS.md','启动手机测试.cmd','手机测试说明.md']){
 const source=join(root,name);if(existsSync(source))cpSync(source,join(destination,name),{recursive:true});
}
mkdirSync(join(destination,'data'),{recursive:true});
cpSync(join(root,'data'),join(destination,'data'),{recursive:true,filter:path=>!(/\.sqlite(?:-wal|-shm)?$|\.log$/i.test(path))});
const db=new DatabaseSync(join(root,'data','roche-limit.sqlite'),{readOnly:true});
const target=join(destination,'data','roche-limit.sqlite');
try{db.exec("VACUUM INTO '"+target.replaceAll("'","''")+"'");}finally{db.close();}
const copy=new DatabaseSync(target,{readOnly:true});
let result;try{result=copy.prepare('PRAGMA quick_check').get();if(Object.values(result)[0]!=='ok')throw Error('备份检查失败');}finally{copy.close();}
const wechatSource=join(root,'data','wechat','wechat.sqlite');
if(existsSync(wechatSource)){
 const folder=join(destination,'data','wechat');mkdirSync(folder,{recursive:true});
 const sourceDb=new DatabaseSync(wechatSource,{readOnly:true});
 try{sourceDb.exec("VACUUM INTO '"+join(folder,'wechat.sqlite').replaceAll("'","''")+"'");}finally{sourceDb.close();}
 // Copy immutable attachments after the snapshot, so every referenced upload
 // is included even if an upload finished while the initial data copy ran.
 const media=join(root,'data','wechat','attachments');
 if(existsSync(media))cpSync(media,join(folder,'attachments'),{recursive:true});
 const verify=new DatabaseSync(join(folder,'wechat.sqlite'),{readOnly:true});
 try{if(Object.values(verify.prepare('PRAGMA quick_check').get())[0]!=='ok')throw Error('微信备份检查失败');}finally{verify.close();}
}
writeFileSync(join(destination,'BACKUP-INFO.txt'),'完整本地备份，数据库 quick_check: ok。包含私人内容、API Key 和本地证书，勿公开分享。\n恢复前先停止 Roche，再恢复到单独目录；不要覆盖运行中的数据库。\n');
console.log(JSON.stringify({backup:destination,databaseCheck:'ok'}));
