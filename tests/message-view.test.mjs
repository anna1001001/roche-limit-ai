import test from 'node:test';
import assert from 'node:assert/strict';
import {toMessageView,attachmentResource,attachmentResources,detailView} from '../server/message-view.mjs';

const image='data:image/jpeg;base64,/9j/AA==';
const pdf=Buffer.from('%PDF-1.4\nsynthetic file').toString('base64');
const turn=(patch={})=>({seq:12,id:'turn/a?b',conversation_id:'story & one',revision:3,
  user_text:'消息原文',assistant_text:'[消息时间：2026-10-08 01:00]\n回复原文',status:'complete',
  created_at:'2026-10-07T14:00:00.000Z',replied_at:'2026-10-07T14:00:01.000Z',
  stop_reason:'end_turn',model:'fixture',error:null,proactive:0,continuation:0,
  user_deleted:0,assistant_deleted:0,regenerating:0,
  persona_json:JSON.stringify({naturalChat:true,persona:'PRIVATE_PERSONA_SNAPSHOT'}),
  attached_image:'',attachment_json:'',
  thinking_json:JSON.stringify({revision:3,blocks:[{round:0,text:'SUMMARY_DETAIL'}]}),
  monologue_json:JSON.stringify({revision:3,blocks:[{round:0,text:'MONOLOGUE_DETAIL',complete:true}]}),...patch});

test('same-revision failed retries have distinct detail cache versions without exposing their text',()=>{
  const first=toMessageView(turn({status:'failed'}));
  const second=toMessageView(turn({status:'failed',thinking_json:JSON.stringify({revision:3,blocks:[{text:'SECOND_ATTEMPT'}]})}));
  assert.equal(first.detailUrl,second.detailUrl);assert.equal(first.status,second.status);
  assert.notEqual(first.detailVersion,second.detailVersion);
  assert.equal(toMessageView(turn({status:'failed'})).detailVersion,first.detailVersion);
  assert.match(first.detailVersion,/^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(second).includes('SECOND_ATTEMPT'));
});

test('browser message keeps display, mutation, reading and speech fields without model snapshots',()=>{
  const source=Object.freeze(turn({unrelated_secret:'DO_NOT_PROJECT',attached_image:image}));
  const view=toMessageView(source);
  for(const key of ['seq','id','conversation_id','revision','user_text','status','model','error',
    'created_at','replied_at','stop_reason','proactive','continuation','user_deleted','assistant_deleted','regenerating'])
    assert.equal(view[key],source[key]);
  assert.equal(view.assistant_text,'回复原文');assert.equal(view.naturalChat,true);
  assert.equal(view.hasThinking,true);assert.equal(view.hasMonologue,true);
  for(const key of ['persona_json','thinking_json','monologue_json','unrelated_secret'])assert.equal(Object.hasOwn(view,key),false);
  const encoded=JSON.stringify(view);
  for(const secret of ['PRIVATE_PERSONA_SNAPSHOT','SUMMARY_DETAIL','MONOLOGUE_DETAIL','DO_NOT_PROJECT','/9j/AA=='])assert.ok(!encoded.includes(secret));
  const url=new URL(view.attached_image,'http://roche.invalid');
  assert.equal(url.origin,'http://roche.invalid');
  assert.equal(url.pathname,'/api/messages/turn%2Fa%3Fb/attachments/legacy');
  assert.equal(url.searchParams.get('revision'),'3');assert.equal(url.searchParams.get('conversation'),source.conversation_id);
  assert.equal(new URL(view.detailUrl,'http://roche.invalid').pathname,'/api/messages/turn%2Fa%3Fb/details');
  assert.equal(source.attached_image,image);
});

test('bundled attachments keep labels and location metadata while full content is fetched on demand',()=>{
  const text='完整文件📝'.repeat(10000);
  const items=[{kind:'image',image,title:'图片标题'},
    {kind:'pdf',name:'source.pdf',title:'原文件',data:pdf},
    {kind:'text',name:'source.txt',title:'文字附件',text},
    {kind:'location',name:'公园',title:'共享地点',address:'用户填写的地址',latitude:0,longitude:0}];
  const source=turn({attachment_json:JSON.stringify({kind:'bundle',items})});
  const meta=JSON.parse(toMessageView(source).attachment_json);
  assert.equal(meta.kind,'bundle');assert.equal(meta.items.length,4);
  assert.equal(meta.items[0].title,'图片标题');assert.ok(meta.items[0].image.startsWith('/api/messages/'));
  assert.equal(meta.items[1].name,'source.pdf');assert.equal(meta.items[1].title,'原文件');assert.equal('data' in meta.items[1],false);
  assert.equal('text' in meta.items[2],false);assert.equal(meta.items[2].characters,text.length);
  assert.equal(meta.items[2].bytes,Buffer.byteLength(text,'utf8'));
  assert.deepEqual(meta.items[3],{...items[3],key:'3',role:'user'});
  const resources=attachmentResources(source);
  assert.deepEqual(resources.map(r=>r.key),['0','1','2']);
  assert.equal(resources[0].body.toString('base64'),image.split(',')[1]);
  assert.equal(resources[0].bytes,4);assert.equal(resources[0].contentType,'image/jpeg');
  assert.equal(resources[1].body.toString('base64'),pdf);assert.equal(resources[1].contentType,'application/pdf');
  assert.equal(resources[2].body.toString('utf8'),text);assert.equal(resources[2].bytes,Buffer.byteLength(text,'utf8'));
  assert.equal(resources[2].contentType,'text/plain; charset=utf-8');
  assert.equal(attachmentResource(source,'3',3),null);
  const serialized=JSON.stringify(meta);assert.ok(!serialized.includes(pdf));assert.ok(!serialized.includes(text));
});

test('resource lookup binds revision, accepts only a fixed attachment key and hides deleted user content',()=>{
  const source=turn({attached_image:image,attachment_json:JSON.stringify({kind:'pdf',name:'one.pdf',data:pdf})});
  assert.equal(attachmentResource(source,'legacy',3).body.length,4);
  assert.equal(attachmentResource(source,'0',3).body.toString('base64'),pdf);
  for(const key of ['..','../0','/0','0/..','00','01','-1','100','%30','https://example.invalid/0',0,null])
    assert.equal(attachmentResource(source,key,3),null);
  for(const revision of [2,4,'3',null,undefined,NaN])assert.equal(attachmentResource(source,'0',revision),null);
  const deleted={...source,user_deleted:1};
  assert.deepEqual(attachmentResources(deleted),[]);assert.equal(attachmentResource(deleted,'legacy',3),null);
  const view=toMessageView(deleted);assert.equal(view.user_text,'');assert.equal(view.attached_image,'');assert.equal(view.attachment_json,'');
  assert.ok(detailView(deleted,3)); // The surviving assistant side can still show its own detail.
});

test('detail view preserves complete stored snapshots and blocks stale or deleted assistant detail',()=>{
  const source=turn();
  assert.deepEqual(detailView(source,3),{id:source.id,conversation_id:source.conversation_id,revision:3,
    thinking_json:source.thinking_json,monologue_json:source.monologue_json});
  assert.equal(detailView(source,2),null);assert.equal(detailView({...source,assistant_deleted:1},3),null);
  const deleted=toMessageView({...source,assistant_deleted:1});
  assert.equal(deleted.assistant_text,'');assert.equal(deleted.hasThinking,false);assert.equal(deleted.hasMonologue,false);assert.equal(deleted.detailUrl,null);
  const empty=toMessageView(turn({thinking_json:'',monologue_json:'null'}));
  assert.equal(empty.hasThinking,false);assert.equal(empty.hasMonologue,false);assert.equal(empty.detailUrl,null);
});

test('malformed old JSON and external image values do not expose arbitrary URLs or file resources',()=>{
  const bad=turn({persona_json:'{broken',thinking_json:'{broken',monologue_json:'null',attached_image:'https://example.invalid/photo',attachment_json:'{broken'});
  const view=toMessageView(bad);assert.equal(view.naturalChat,false);assert.equal(view.hasThinking,false);
  assert.equal(view.attached_image,'');assert.equal(view.attachment_json,'');assert.deepEqual(attachmentResources(bad),[]);
  const attachment=turn({attachment_json:JSON.stringify({kind:'image',image:'file:///private.png',url:'https://example.invalid/photo'})});
  assert.equal(toMessageView(attachment).attachment_json,'');assert.equal(attachmentResource(attachment,'0',3),null);
  const invalid=turn({revision:0,attached_image:image});assert.equal(toMessageView(invalid).attached_image,'');assert.equal(detailView(invalid),null);
  assert.equal(toMessageView(null),null);
});

test('large synthetic image and persona remain recoverable without enlarging the browser message',()=>{
  const bytes=Buffer.alloc(1000000,7);bytes.set([255,216,255]);
  const large='data:image/jpeg;base64,'+bytes.toString('base64');
  const source=turn({attached_image:large,persona_json:JSON.stringify({naturalChat:false,persona:'x'.repeat(1000000)})});
  const view=toMessageView(source);assert.equal(view.naturalChat,false);
  assert.ok(Buffer.byteLength(JSON.stringify(view),'utf8')<2000);
  assert.deepEqual(attachmentResource(source,'legacy',3).body,bytes);
  assert.equal(attachmentResource(source,'legacy',3).bytes,bytes.length);
});
