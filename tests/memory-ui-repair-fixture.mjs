// Disposable UI fixture: synthetic records, in-memory database, no model calls.
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
const store=openStore(':memory:');
store.updatePreferences({model:'fixture',connection:'api',eveningWritingEnabled:false,spaceReviewEnabled:false});
store.memory.reconcile('main');
for(let i=1;i<=3;i++)store.memory.put('main',{kind:'event',key:'review.'+i,title:'待确认的测试记忆 '+i,body:'这是可以确认或撤销的虚构测试资料。',status:'review'});
const members=[];
for(let i=1;i<=3;i++)members.push(store.memory.put('main',{kind:'event',key:'long.'+i,title:'第'+i+'次讨论：关于项目会议之后如何安排后续工作并确认所有同事已经收到新的时间安排，保留完整文字的长标题',body:'用于检查手机长标题换行，无真实剧情。'}));
store.memory.groups.create('main',{title:'长标题排版验证',cardIds:members.map(x=>x.id)});
store.memory.put('main',{kind:'detail',key:'character.identity.白棠',title:'白棠',body:'白棠是合成人物。'});
for(const [i,title] of ['白棠滑板练习','白棠滑板：讨论课程结束以后如何安排下一次练习并确认报名与交通信息，让长标题完整换行显示','白棠滑板复盘'].entries())store.memory.put('main',{kind:'event',key:'suggestion.'+i,title,body:'白棠参加滑板课程，这是第'+i+'份合成记录。'});
store.memory.groups.suggest('main');
const t=store.begin(undefined,'测试消息：下午一起去海边。','main');store.complete(t.id,'好的，下午见。','fixture',null);
const server=createApp({store,apiKey:'fixture-only',model:'fixture',modelProvider:async()=>[{id:'fixture',display_name:'界面测试'}],provider:async()=>{throw Error('UI fixture must not generate');}});
server.listen(3215,'127.0.0.1',()=>console.log('Memory repair fixture ready on 3215'));
