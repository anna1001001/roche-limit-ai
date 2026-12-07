import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {streamReply} from '../server/anthropic.mjs';
import {thinkingOptions,webTools,sourceLinks} from '../server/capabilities.mjs';
import {costBreakdown,price,budgetReport} from '../server/budget.mjs';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {converse} from '../server/space.mjs';
import {readOffice} from '../server/office.mjs';

test('server tool SSE preserves result blocks, citations and signatures; cumulative costs do not double count thinking',async()=>{
 const events=[{type:'message_start',message:{model:'claude-opus-4-6',usage:{input_tokens:100,output_tokens:0,server_tool_use:{web_search_requests:0}}}},
 {type:'content_block_start',index:0,content_block:{type:'server_tool_use',id:'web1',name:'web_search',input:{}}},
 {type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"query":"public news"}'}},{type:'content_block_stop',index:0},
 {type:'content_block_start',index:1,content_block:{type:'web_search_tool_result',tool_use_id:'web1',content:[{type:'web_search_result',url:'https://example.com/',title:'Source',encrypted_content:'opaque'}]}},{type:'content_block_stop',index:1},
 {type:'content_block_start',index:2,content_block:{type:'text',text:''}},
 {type:'content_block_delta',index:2,delta:{type:'text_delta',text:'Answer'}},
 {type:'content_block_delta',index:2,delta:{type:'citations_delta',citation:{type:'web_search_result_location',url:'https://example.com/',title:'Source',encrypted_index:'keep'}}},
 {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:200,output_tokens_details:{thinking_tokens:150},server_tool_use:{web_search_requests:1}}},{type:'message_stop'}];
 let body,seen=[],usage;
 const result=await streamReply({apiKey:'fake',model:'claude-opus-4-6',messages:[],...thinkingOptions('claude-opus-4-6',true),tools:webTools('chat'),onToolEvent:e=>seen.push(e),onUsage:u=>usage=u,request:async(_,init)=>{body=JSON.parse(init.body);return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));}});
 assert.equal(body.thinking.type,'adaptive');assert.equal(body.max_tokens,64000);assert.equal(result.content[0].input.query,'public news');assert.equal(result.content[1].content[0].encrypted_content,'opaque');assert.equal(result.content[2].citations[0].encrypted_index,'keep');assert.equal(seen.length,2);
 assert.deepEqual(sourceLinks(result.content),[{url:'https://example.com/',title:'Source'}]);assert.equal(usage.output_tokens,200);assert.equal(price(usage,result.model),.0155);assert.equal(costBreakdown(usage,result.model).search,.01);
 assert.equal(price({...usage,output_tokens_details:{thinking_tokens:99999}},result.model),.0155);
 assert.equal(costBreakdown({server_tool_use:{new_paid_tool:1}},result.model).unknown,true);
});

test('pause_turn resumes server-side content, logs costs and renders safe sources without exposing provider internals',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());let n=0;const result=await converse({store,model:'claude-opus-4-6',settings:store.preferences(),messages:[{role:'user',content:'search'}],conversation:'main',sourceTurnId:'source-test',provider:async args=>{
   n++;if(n===1){args.onToolEvent({name:'web_search',outcome:'success'});return{model:'claude-opus-4-6',reason:'pause_turn',text:'',content:[{type:'server_tool_use',id:'w',name:'web_search',input:{query:'public'}},{type:'web_search_tool_result',tool_use_id:'w',content:[]}],usage:{input_tokens:10,output_tokens:5,server_tool_use:{web_search_requests:1}}};}
   assert.equal(args.messages.at(-1).content[1].type,'web_search_tool_result');args.onDelta('Answer');return{model:'claude-opus-4-6',text:'Answer',content:[{type:'text',text:'Answer',citations:[{url:'javascript:alert(1)',title:'Bad'},{url:'https://example.com/',title:'Good'}]}],usage:{input_tokens:20,output_tokens:5}};
 }});
 assert.equal(n,2);assert.match(result.text,/https:\/\/example.com/);assert.ok(!result.text.includes('javascript:'));assert.ok(store.usage().every(c=>c.metadata.turnId==='source-test'));assert.equal(store.activity().length,1);assert.equal(budgetReport(store).components.search,.01);assert.deepEqual(webTools('proactive'),[]);
});

test('thinking is manual, conversation scoped, revision protected and independent of natural chat and persona',async t=>{
 const store=openStore(':memory:');let sent;const server=createApp({store,apiKey:'fake',model:'claude-opus-4-6',provider:async args=>{sent=args;return{text:'OK',model:'claude-opus-4-6',usage:{input_tokens:10,output_tokens:10}};}});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
 const base=`http://127.0.0.1:${server.address().port}`,token=(await fetch(base+'/api/status').then(r=>r.json())).csrfToken;
 const post=(path,data)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':token},body:JSON.stringify(data)});
 assert.equal(store.conversationPersona('main').deepThinking,false);
 assert.equal((await post('/api/conversation-thinking',{conversation:'main',enabled:true,revision:0})).status,200);
 assert.equal((await post('/api/conversation-natural',{conversation:'main',enabled:true,revision:1})).status,200);
 assert.equal((await post('/api/conversation-thinking',{conversation:'main',enabled:false,revision:0})).status,409);
 assert.equal(store.conversationPersona(store.newConversation('other').id).deepThinking,false);
 await(await post('/api/chat',{id:randomUUID(),conversation:'main',text:'hello'})).text();assert.equal(sent.thinking.type,'adaptive');assert.match(sent.system,/自然连发已开启/);
 const recent=(await fetch(base+'/api/usage').then(r=>r.json())).recent;assert.equal(recent[0].metadata.thinking,true);assert.ok(recent[0].metadata.turnId);assert.equal(recent[0].cost.unknown,false);
 assert.deepEqual(thinkingOptions('unknown',false),{});assert.throws(()=>thinkingOptions('unknown',true));assert.equal(thinkingOptions('claude-sonnet-4-5',true).thinking.budget_tokens,2048);
 assert.equal((await fetch(base+'/api/attachments/office',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,403);
});

// Minimal standards-compliant stored ZIP fixtures exercise the real parser without dependencies.
function zip(files){let offset=0;const locals=[],central=[];for(const [name,text]of Object.entries(files)){const n=Buffer.from(name),data=Buffer.from(text);let crc=0xffffffff;for(const b of data){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}crc=(crc^0xffffffff)>>>0;const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt32LE(crc,14);h.writeUInt32LE(data.length,18);h.writeUInt32LE(data.length,22);h.writeUInt16LE(n.length,26);locals.push(h,n,data);const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt32LE(crc,16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);central.push(c,n);offset+=h.length+n.length+data.length;}const cd=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...locals,cd,end]).toString('base64');}
test('Office extracts real DOCX/XLSX text locally, states limitations and rejects excessive or hostile XML without truncation',async()=>{
 const doc=text=>zip({'word/document.xml':`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`});
 const word=await readOffice({name:'测试.docx',data:doc('完整文字')});assert.match(word.text,/完整文字/);assert.ok(word.warnings.length);
 const excel=await readOffice({name:'测试.xlsx',data:zip({'xl/workbook.xml':'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="预算" r:id="r1"/></sheets></workbook>','xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>','xl/worksheets/sheet1.xml':'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c r="A1"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>'})});assert.match(excel.text,/预算/);assert.match(excel.text,/A1=3/);assert.match(excel.text,/1\+2/);
 await assert.rejects(readOffice({name:'big.docx',data:doc('长'.repeat(60001))}),/60000/);
 await assert.rejects(readOffice({name:'bad.docx',data:zip({'word/document.xml':'<!DOCTYPE x [<!ENTITY evil "text">]><x>&evil;</x>'})}),/XML/);
});
