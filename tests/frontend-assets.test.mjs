import test from 'node:test';
import assert from 'node:assert/strict';
import {checkFrontend} from '../scripts/check-frontend.mjs';
function fixture(missing=false){const paths={
 '/':['text/html','<link rel="stylesheet" href="/theme.css"><script src="/app.js?v=1" type="module"></script>'],
 '/theme.css':['text/css',':root {color: white}'],
 '/app.js':['text/javascript',"import {a} from './extras.js';\nimport {b} from './images.js';"],
 '/extras.js':['text/javascript',"import {v} from './videos.js';"],
 '/images.js':['text/javascript','export const b=1;'],
 '/videos.js':['text/javascript',"import './extras.js';\nexport const v=1;"]
 };return async href=>{const key=new URL(href).pathname,a=missing&&key==='/videos.js'?undefined:paths[key];return new Response(a?.[1]||'missing',{status:a?200:404,headers:{'content-type':a?.[0]||'application/json'}});};}
test('frontend deployment check walks transitive imports, stylesheet and cycles without API calls',async()=>{
 const result=await checkFrontend('http://127.0.0.1:3210/',fixture());assert.equal(result.ok,true);assert.equal(result.checked.length,6);assert.ok(result.checked.includes('/videos.js'));assert.ok(result.checked.every(p=>!p.startsWith('/api/')));
});
test('stale server missing a new indirect module fails deployment check',async()=>{
 await assert.rejects(checkFrontend('http://127.0.0.1:3210/',fixture(true)),/videos.js 加载失败：404/);
});
test('deployment checker refuses external origins',async()=>{await assert.rejects(checkFrontend('https://external.invalid/',fixture()),/本机/);});

