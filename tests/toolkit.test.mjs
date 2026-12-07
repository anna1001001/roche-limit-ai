import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {executeTool,converse,systemPrompt,toolDefinitions,validateEntry} from '../server/space.mjs';
import {createCameraBroker,resolveCameraTarget} from '../server/camera.mjs';
import {createWeather} from '../server/weather.mjs';
import {subscriptionToolContent} from '../server/subscription.mjs';
const setup=t=>{const store=openStore(':memory:');t.after(()=>store.close());const turn=store.begin(undefined,'我的生日是 5 月 12 日。');return{store,turn,settings:{conversation:'main',sourceTurnId:turn.id,purpose:'chat',seenPhotos:new Set()}};};
test('anniversaries support read/create/versioned edit while calendar and delete stay forbidden',t=>{
 const {store,settings}=setup(t);const e=executeTool(store,'write_anniversary',{title:'相遇',date:'2026-09-13',text:'这一天',annual:true},false,settings);
 assert.equal(executeTool(store,'read_anniversaries',{},false,settings)[0].id,e.id);
 executeTool(store,'write_anniversary',{id:e.id,revision:e.revision,title:'相遇纪念',date:'2026-09-13',text:'更新'},false,settings);assert.equal(store.versions(e.id).length,1);
 assert.throws(()=>executeTool(store,'delete_anniversary',{id:e.id},false,settings),/没有授权/);
 assert.throws(()=>executeTool(store,'write_anniversary',{title:'x',date:'2026-09-13'},true,settings),/没有授权/);
});
test('notes ownership, reversible trash and version conflicts are enforced by backend',t=>{
 const {store,settings}=setup(t);const u=store.putEntry('note',{text:'mine',author:'user',color:'rose',sourceConversation:'main'}),c=store.putEntry('note',{text:'his',author:'claude',color:'mint',sourceConversation:'main'});
 for(const name of ['edit_note','trash_note'])assert.throws(()=>executeTool(store,name,{id:u.id,revision:1,text:'no'},false,settings),/自己/);
 executeTool(store,'edit_note',{id:c.id,revision:1,text:'edited'},false,settings);assert.throws(()=>executeTool(store,'trash_note',{id:c.id,revision:1},false,settings),/REVISION/);
 executeTool(store,'trash_note',{id:c.id,revision:2},false,settings);assert.equal(store.entry(c.id).data.trashed,true);assert.equal(store.versions(c.id).length,2);
 assert.ok(!executeTool(store,'read_notes',{},false,settings).notes.some(n=>n.id===c.id));
});
test('writings keep legacy storage while reading only their source conversation',t=>{
 const {store,settings}=setup(t);const other=store.newConversation('other');
 const saved=executeTool(store,'write_piece',{title:'旧场景',text:'expression'},false,settings);store.putEntry('diary',{title:'legacy',text:'must not leak'});
 assert.equal(store.entries('diary').length,2);assert.equal(executeTool(store,'read_writings',{},false,settings).length,1);
 assert.throws(()=>executeTool(store,'read_writings',{id:saved.id},false,{...settings,conversation:other.id}),/本对话/);
 assert.throws(()=>executeTool(store,'read_writings',{},false,{...settings,purpose:'proactive'}),/权限/);
 assert.ok(!systemPrompt(store,store.preferences()).includes('expression'));
});
test('writing material browser samples active memories across the story and stays writing-only',t=>{
 const {store,settings}=setup(t);for(let i=0;i<12;i++)store.memory.put('main',{kind:i%3===0?'feeling':'event',title:'素材'+i,key:'seed.'+i,body:'跨时段故事素材 '+i});
 const result=executeTool(store,'browse_writing_material',{page:0},false,{...settings,purpose:'writing'});
 assert.equal(result.materials.length,6);assert.ok(result.materials.every(x=>!('source_position' in x)&&x.excerpt.startsWith('跨时段')));
 assert.throws(()=>executeTool(store,'browse_writing_material',{},false,settings),/只在系统写作邀请/);
 assert.ok(!toolDefinitions(false,settings).some(x=>x.name==='browse_writing_material'));
 assert.ok(toolDefinitions(false,{...settings,purpose:'writing'}).some(x=>x.name==='browse_writing_material'));
});
test('album returns actual image blocks on demand, deduplicates and limits viewing to two per turn',t=>{
 const {store,settings}=setup(t),image='data:image/jpeg;base64,/9j/';const photos=Array.from({length:3},(_,i)=>store.putEntry('photo',{title:'photo'+i,text:'',image}));
 const list=executeTool(store,'read_album',{query:'photo',reason:'用户请求'},false,settings);assert.equal(list.photos.length,3);assert.equal(list.kind,'directory');assert.ok(!JSON.stringify(list).includes('base64'));
 const pic=executeTool(store,'read_album',{reason:'用户刚上传照片'},false,settings),latest=JSON.parse(pic[0].text).id;assert.equal(pic[1].type,'image');assert.equal(latest,store.entries('photo')[0].id);
 assert.equal(executeTool(store,'read_album',{query:'',reason:'用户刚上传照片'},false,settings).alreadyViewed,true);
 assert.equal(executeTool(store,'read_album',{id:latest,reason:'用户请求'},false,settings).alreadyViewed,true);
 const other=photos.find(p=>p.id!==latest),third=photos.find(p=>p.id!==latest&&p.id!==other.id);
 const first=executeTool(store,'read_album',{id:other.id,reason:'用户请求'},false,settings);assert.equal(first[1].type,'image');
 assert.equal(executeTool(store,'read_album',{id:other.id,reason:'用户请求'},false,settings).alreadyViewed,true);
 assert.throws(()=>executeTool(store,'read_album',{id:third.id,reason:'用户请求'},false,settings),/两张/);
 assert.throws(()=>executeTool(store,'read_album',{reason:'闲逛'},true,{...settings,purpose:'proactive'}),/后台/);
});
test('album image reaches the model as an image block in the API tool continuation',async t=>{
 const {store,settings,turn}=setup(t),image='data:image/jpeg;base64,/9j/';store.putEntry('photo',{title:'latest',text:'',image});let calls=0;
 await converse({store,settings,sourceTurnId:turn.id,conversation:'main',model:'fixture',messages:[{role:'user',content:'刚传的照片是什么？'}],provider:async({messages})=>{
   if(calls++===0)return{content:[{type:'tool_use',id:'album',name:'read_album',input:{reason:'用户刚传的照片'}}]};
   const result=messages.at(-1).content[0];assert.equal(result.content[1].type,'image');assert.equal(result.content[1].source.media_type,'image/jpeg');return{text:'我看到这张图了。'};
 }});
 assert.equal(calls,2);
});
test('subscription bridge forwards the album image as MCP image content',t=>{
 const {store,settings}=setup(t),image='data:image/jpeg;base64,/9j/';store.putEntry('photo',{title:'latest',text:'',image});
 const result=executeTool(store,'read_album',{reason:'看刚传的照片'},false,settings),blocks=subscriptionToolContent(result);
 assert.equal(blocks[0].type,'text');assert.equal(blocks[1].type,'image');assert.equal(blocks[1].mimeType,'image/jpeg');assert.equal(blocks[1].data,'/9j/');
});
test('memory preserves verbatim sources, sends uncertain/conflicting facts to review, supports source invalidation',t=>{
 const {store,turn,settings}=setup(t);let event;settings.onEvent=e=>event=e;
 const args={title:'生日',key:'user.birthday',text:'生日是 5 月 12 日',quote:'我的生日是 5 月 12 日。',certainty:'explicit'};
 const m=executeTool(store,'remember',args,false,settings);assert.equal(m.status,'active');assert.equal(m.text,args.quote);assert.equal(store.memory.evidence('main',m.id).sources[0].quote,args.quote);
 assert.equal(executeTool(store,'remember',args,false,settings).duplicate,true);
 const next=store.begin(undefined,'我的生日是 6 月 12 日。');const pending=executeTool(store,'remember',{...args,text:'生日是6月12日',quote:next.user_text},false,{...settings,sourceTurnId:next.id});assert.equal(pending.status,'review');
 assert.throws(()=>executeTool(store,'remember',{...args,quote:'不在原文'},false,settings),/原话/);
 store.changeMessage(turn.id,'user','edit','这是修改后的话',turn.revision);assert.equal(store.memory.list('main').find(c=>c.id===m.id).status,'invalid');assert.equal(store.memory.list('main').find(c=>c.id===pending.id).status,'invalid');assert.ok(!systemPrompt(store,store.preferences()).includes('5 月 12'));
});
test('camera requires matching request token and originating device; cancellation prevents delivery',async()=>{
 const broker=createCameraBroker(validateEntry),controller=new AbortController();let event;
 const pending=broker.request({deviceId:'A',conversation:'main',target:'current',emit:e=>event=e,signal:controller.signal});
 await assert.rejects(broker.reply({...event,deviceId:'B',image:'data:image/jpeg;base64,/9j/'}),/不属于/);
 await broker.reply({...event,deviceId:'A',image:'data:image/jpeg;base64,/9j/'});assert.equal((await pending)[1].type,'image');
 const cancelled=broker.request({deviceId:'A',conversation:'main',target:'current',emit:e=>event=e,signal:controller.signal});const rejects=assert.rejects(cancelled,/取消/);controller.abort();await rejects;
 await assert.rejects(broker.reply({...event,deviceId:'A',image:'data:image/jpeg;base64,/9j/'}),/失效/);
});
test('weather requests coalesce, reuse cache, retain stale data and back off after failure',async()=>{
 let calls=0,time=0,fail=false;const weather=createWeather(async()=>{calls++;if(fail)throw Error();return Response.json({current:{temperature_2m:16,weather_code:0},daily:{temperature_2m_max:[18],temperature_2m_min:[8],time:['2026-09-13']}});},()=>time);
 await Promise.all([weather(),weather()]);assert.equal(calls,1);await weather();assert.equal(calls,1);time=1900000;fail=true;assert.equal((await weather()).stale,true);await weather();assert.equal(calls,2);
});
test('camera defaults follow device type without routing mobile requests to the home camera',()=>{
 assert.equal(resolveCameraTarget('current','mobile',true),'current');
 assert.equal(resolveCameraTarget('current','desktop',true),'home');
 assert.equal(resolveCameraTarget('current','desktop',false),'current');
 assert.equal(resolveCameraTarget('device','desktop',true),'current');
 assert.equal(resolveCameraTarget('home','mobile',true),'home');
 assert.equal(resolveCameraTarget('current',undefined,true),'current');
});
test('camera hardware failure reaches the model as a technical failure, not user cancellation',async t=>{
 const broker=createCameraBroker(validateEntry);let event,failure;
 const pending=broker.request({deviceId:'A',conversation:'main',target:'current',emit:e=>event=e});
 const rejected=assert.rejects(pending,error=>{failure=error;return /技术失败，不是用户取消/.test(error.message);});
 assert.equal((await broker.reply({...event,deviceId:'A',failure:'NotFoundError'})).failed,true);
 await rejected;
 await assert.rejects(broker.reply({...event,deviceId:'A',image:'data:image/jpeg;base64,/9j/'}),/失效/);
 const {store,settings,turn}=setup(t);let calls=0;
 await converse({store,settings,sourceTurnId:turn.id,conversation:'main',model:'fixture',messages:[{role:'user',content:'拍照'}],camera:async()=>{throw failure;},provider:async({messages})=>{if(calls++===0)return{content:[{type:'tool_use',id:'cam',name:'camera_snapshot',input:{target:'current'}}]};assert.equal(messages.at(-1).content[0].is_error,true);assert.match(messages.at(-1).content[0].content,/技术失败/);return{text:'设备未能拍照。'};}});
 assert.equal(store.activity()[0].outcome,'failed');
});
