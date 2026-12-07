import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';

function fixture(t){const s=openStore(':memory:');t.after(()=>s.close());let n=0;
 const put=(title,body,extra={})=>s.memory.put('main',{kind:'detail',title,body,key:'fixture.'+n++,...extra});
 const query=text=>{const turn=s.begin(undefined,text);let trace;const output=s.memory.context('main',text,{sceneTurnId:turn.id,onTrace:v=>trace=v});return {output,trace};};
 return {s,put,query};}

// Multi-subject narration, irrelevant dialogue fragments and >80 older matches.
// These are regression fixtures, not a blinded semantic-quality benchmark.
const cases=[
 ['音乐','小提琴','两人以前一起练过小提琴，她还送过他琴弓。','她小时候学过游泳和绘画，不过最爱小提琴。'],
 ['旅行','露营','两人以前一起露营，他负责搭帐篷。','她会骑马，也喜欢摄影，周末常常露营。'],
 ['饮食','咖啡','两人早就一起烘焙咖啡豆，她送过他手磨。','她懂红酒和茶，但是最爱咖啡。'],
 ['运动','攀岩','两人一起攀岩过，他知道她会打保护结。','她会滑雪和跑步，但是她真心爱的是攀岩。'],
 ['工作','论文','两人共同完成过论文，他负责校对附录。','她学过钢琴也参加过竞赛，最难忘的是论文。'],
 ['约定','温室','双方约定下个月参观温室，日期尚未确认。','先去书店再买晚餐，还有温室的事别忘了。'],
 ['礼物','相机','她送过他相机，他收下后两人一起拍照。','她会骑车也会做饭，最喜欢的还是相机。'],
 ['共同经历','游戏','两人早就一起玩过游戏，她送过他主机。','她学过钢琴和小提琴，会骑马滑雪，但真心喜欢的是打游戏。'],
];
for(const [category,topic,body,line] of cases)test('topic coverage: '+category,t=>{
 const f=fixture(t),target=f.put(topic+'经历',body);
 for(let i=0;i<100;i++)f.put('其他旧事 '+i,'朋友擦了擦嘴说，你们在一起半年了吧？据我观察，她小时候被父母送去学了不少东西，盘子里的晚餐已经吃光。编号'+i);
 const {output}=f.query('朋友吃光盘里的晚餐，擦了擦嘴，说：'+line+' 你们在一起半年了吧？怎么这些你要问我呢？');
 assert.ok(output.some(x=>x.id===target.id),category+' target must be injected');assert.ok(JSON.stringify(output).length<=9000);
 assert.equal(output.find(x=>x.id===target.id).text,body);
});
test('budget considers candidates after twelve oversized matches and reserves explicit facts before plans',t=>{
 const f=fixture(t);
 for(let i=0;i<14;i++)f.put('档案预算约定 '+i,'档案预算约定。'+'长篇背景。'.repeat(320));
 const target=f.put('预算','双方确认预算是二十份。');
 for(let i=0;i<16;i++)f.put('待办 '+i,'尚待完成的工作。'.repeat(70),{kind:'plan'});
 const {output,trace}=f.query('档案预算约定');
 assert.ok(trace.candidates.length>12);assert.ok(output.some(x=>x.id===target.id));assert.ok(JSON.stringify(output).length<=9000);
});
test('query-related pinned event survives a directory containing more than 32 unrelated pins',t=>{
 const f=fixture(t),target=f.put('海岛合照','两人曾在海岛拍过合照。',{salience:'core'});
 for(let i=0;i<60;i++)f.put('置顶其他资料 '+i,'不相关资料。'.repeat(45),{salience:'core'});
 assert.ok(f.query('海岛合照').output.some(x=>x.id===target.id));
});
test('cache reflects edits, archive and same-named foreign facts without leaking evidence',t=>{
 const f=fixture(t),target=f.put('蓝桥','双方约好在蓝桥见面。');
 assert.ok(f.query('蓝桥').output.some(x=>x.id===target.id));
 f.s.memory.edit('main',{id:target.id,revision:target.revision,action:'edit',title:'红桥',body:'双方改约红桥，旧地点作废。'});
 assert.ok(!f.query('蓝桥').output.some(x=>x.id===target.id));
 assert.ok(f.query('红桥').output.some(x=>x.id===target.id));
 f.s.memory.edit('main',{id:target.id,revision:target.revision+1,action:'archive'});
 const other=f.s.newConversation('foreign').id;f.s.memory.put(other,{kind:'detail',key:'foreign',title:'蓝桥',body:'外国故事资料。'});
 assert.ok(!f.query('蓝桥').output.some(x=>x.id===target.id||x.text.includes('外国故事')));
});
test('negation and rescheduled state remain intact; matching does not assert completion',t=>{
 const f=fixture(t),target=f.put('参观改期','不是取消参观，而是改期；还没有参观过。');
 const {output}=f.query('参观后来怎么安排？');assert.equal(output.find(x=>x.id===target.id)?.text,target.body);
});
test('separate topics both get a chance amid many near-duplicate cards',t=>{
 const f=fixture(t),music=f.put('音乐习惯','她会小提琴，也常练钢琴。'),sport=f.put('攀岩经历','两人一起攀岩过，她负责保护绳。');
 for(let i=0;i<65;i++)f.put('音乐习惯副本 '+i,'她会小提琴，也常练钢琴。');
 const {output}=f.query('小提琴和钢琴都练过，另外两人也一起攀岩过吧？');
 assert.ok(output.some(x=>x.id===music.id));assert.ok(output.some(x=>x.id===sport.id));
});
