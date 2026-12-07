import {pathToFileURL} from 'node:url';
// Read-only deployment check: catch stale processes that cannot serve newly imported modules.
export async function checkFrontend(base='http://127.0.0.1:3210/',request=fetch){
 const origin=new URL(base);if(!['http:','https:'].includes(origin.protocol)||!['127.0.0.1','localhost','[::1]'].includes(origin.hostname))throw Error('只检查本机 Roche 地址。');
 const visited=new Set(),checked=[];
 async function get(url,type){
  if(url.origin!==origin.origin)throw Error('拒绝检查外部资源。');
  if(visited.has(url.href))return '';visited.add(url.href);
  if(visited.size>200)throw Error('前端资源数量异常。');
  const response=await request(url.href,{signal:AbortSignal.timeout(5000)});
  if(!response.ok||!response.headers.get('content-type')?.includes(type))throw Error(url.pathname+' 加载失败：'+response.status);
  const text=await response.text();checked.push(url.pathname+url.search);
  if(type==='javascript'){
   const refs=[...text.matchAll(/(?:^|[;\r\n])\s*(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/g),...text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)];
   for(const ref of refs){const child=new URL(ref[1],url);if(child.pathname.endsWith('.js'))await get(child,'javascript');}
  }
  return text;
 }
 const html=await get(new URL('/',origin),'text/html');
 for(const tag of html.matchAll(/<(script|link)\b[^>]*>/g)){
  const ref=/(?:src|href)=["']([^"']+)["']/.exec(tag[0]);if(!ref)continue;
  const url=new URL(ref[1],origin);
  if(url.pathname.endsWith('.js'))await get(url,'javascript');else if(url.pathname.endsWith('.css'))await get(url,'text/css');
 }
 return {ok:true,checked};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{console.log(JSON.stringify(await checkFrontend(process.argv[2])));}catch(e){console.error(e.message);process.exitCode=1;}
}

