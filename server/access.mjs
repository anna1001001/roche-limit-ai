import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
export function createAccess({code,addresses=[],httpsPort}={}) {
  const sessions=new Map(),failures=new Map(),digest=s=>createHash('sha256').update(s).digest();
  const local=req=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const authenticated=req=>{if(local(req))return true;const cookie=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('roche_session='))?.slice(14);const expiry=sessions.get(cookie);if(expiry && expiry>Date.now())return true;if(cookie)sessions.delete(cookie);return false;};
  return {
    allowed(req,port) {return [`127.0.0.1:${port}`,`localhost:${port}`,...addresses.map(ip=>`${ip}:${port}`)].includes(req.headers.host);},
    authenticated,
    info(req,port){return {authenticated:authenticated(req),local:local(req),enabled:Boolean(code),httpsPort,secure:Boolean(req.socket.encrypted),httpsUrls:httpsPort?addresses.map(ip=>`https://${ip}:${httpsPort}`):[],...(local(req)?{code,urls:addresses.map(ip=>`http://${ip}:3210`)}:{})};},
    async route(req,res,path,json,body) {
      if(path==='/api/access' && req.method==='GET'){json(res,200,this.info(req,req.socket.localPort));return true;}
      if(!['/api/login','/api/logout'].includes(path))return false;
      if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json')||req.headers['sec-fetch-site']==='cross-site'||(req.headers.origin && req.headers.origin!==`${req.socket.encrypted?'https':'http'}://${req.headers.host}`)){json(res,403,{error:'请从应用登录页面操作。'});return true;}
      if(path==='/api/logout'){const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('roche_session='))?.slice(14);sessions.delete(token);res.setHeader('Set-Cookie','roche_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');json(res,200,{ok:true});return true;}
      const ip=req.socket.remoteAddress,now=Date.now(),failure=failures.get(ip);
      if(failure?.until>now && failure.count>=5){json(res,429,{error:'尝试次数较多，请 10 分钟后再试。'});return true;}
      const input=await body(req,1000);
      if(!code || typeof input.code!=='string' || !timingSafeEqual(digest(input.code.trim()),digest(code))){const old=failure?.until>now?failure:{count:0,until:now+600000};failures.set(ip,{count:old.count+1,until:old.until});json(res,401,{error:'配对码不正确。'});return true;}
      failures.delete(ip);for(const [id,expiry]of sessions)if(expiry<now)sessions.delete(id);if(sessions.size>=100)sessions.delete(sessions.keys().next().value);
      const token=randomBytes(32).toString('hex');sessions.set(token,now+7*86400000);res.setHeader('Set-Cookie',`roche_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800`);json(res,200,{ok:true});return true;
    }
  };
}
