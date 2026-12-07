import {createInterface} from 'node:readline';
const send=x=>process.stdout.write(JSON.stringify(x)+'\n');
for await(const line of createInterface({input:process.stdin})){
 let request;try{request=JSON.parse(line);}catch{continue;}if(request.id===undefined)continue;
 try{
  let result;
  if(request.method==='initialize')result={protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'roche-lab',version:'1.0'}};
  else if(request.method==='ping')result={};
  else if(['tools/list','tools/call'].includes(request.method)){
   const response=await fetch(process.env.ROCHE_BRIDGE,{method:'POST',headers:{authorization:`Bearer ${process.env.ROCHE_BRIDGE_TOKEN}`,'content-type':'application/json'},body:JSON.stringify(request.method==='tools/list'?{method:'list'}:{method:'call',...request.params}),signal:AbortSignal.timeout(120000)});
   if(!response.ok)throw Error('工具桥未授权');const data=await response.json();result=request.method==='tools/list'?{tools:data}:data;
  }else throw Error('Unsupported method');
  send({jsonrpc:'2.0',id:request.id,result});
 }catch(e){send({jsonrpc:'2.0',id:request.id,error:{code:-32603,message:e.message}});}
}
