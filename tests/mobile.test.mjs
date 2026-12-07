import test from 'node:test';import assert from 'node:assert/strict';import {createAccess} from '../server/access.mjs';import {dateRange,anniversaryLabel} from '../public/date-utils.js';
test('pairing denies unpaired remote devices, keeps code local, enforces origin and supports logout',async()=>{
 const a=createAccess({code:'test-secret-code',addresses:['192.168.0.91']}),remote={socket:{remoteAddress:'192.168.0.20',localPort:3210},method:'POST',headers:{host:'192.168.0.91:3210','content-type':'application/json',origin:'http://192.168.0.91:3210'}};
 assert.equal(a.authenticated(remote),false);assert.equal(a.info(remote,3210).code,undefined);assert.equal(a.allowed({...remote,headers:{host:'evil.test:3210'}},3210),false);
 let status,result,cookie;const res={setHeader:(k,v)=>cookie=v};const json=(r,s,d)=>{status=s;result=d;};
 await a.route({...remote,headers:{...remote.headers,origin:'http://evil.test'}},res,'/api/login',json,async()=>({code:'test-secret-code'}));assert.equal(status,403);
 await a.route(remote,res,'/api/login',json,async()=>({code:'wrong'}));assert.equal(status,401);
 await a.route(remote,res,'/api/login',json,async()=>({code:'test-secret-code'}));assert.equal(status,200);assert.ok(cookie.includes('HttpOnly')&&cookie.includes('SameSite=Strict'));
 const paired={...remote,headers:{...remote.headers,cookie:cookie.split(';')[0]}};assert.equal(a.authenticated(paired),true);await a.route(paired,res,'/api/logout',json,async()=>({}));assert.equal(a.authenticated(paired),false);
 for(let i=0;i<6;i++)await a.route(remote,res,'/api/login',json,async()=>({code:'wrong'}));assert.equal(status,429);
 assert.equal(a.info({...remote,socket:{remoteAddress:'127.0.0.1'}},3210).code,'test-secret-code');
});
test('date range crosses months and leap days with a bounded length; anniversaries handle leap birthdays',()=>{
 assert.deepEqual(dateRange('2028-02-28','2028-03-01'),['2028-02-28','2028-02-29','2028-03-01']);assert.throws(()=>dateRange('2026-02-29','2026-03-01'));assert.throws(()=>dateRange('2026-01-01','2026-12-31'));assert.throws(()=>dateRange('2026-10-05','2026-10-01'));
 assert.equal(anniversaryLabel({date:'2024-02-29',annual:true},'2026-02-28'),'今天是纪念日 💗');assert.equal(anniversaryLabel({date:'2026-10-01',annual:false},'2026-09-30'),'还有 1 天');
});
