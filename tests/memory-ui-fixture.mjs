import {openStore} from '../server/store.mjs';import {createApp} from '../server/app.mjs';
const store=openStore(':memory:');store.updatePreferences({model:'test-memory',connection:'api'});store.memory.reconcile('main');store.newConversation('另一条故事（隔离测试）');
store.memory.put('main',{kind:'canon',title:'这段故事的地点',body:'故事发生在海边的小城。',key:'setting.location'});
const server=createApp({store,apiKey:'fixture-only',model:'test-memory',modelProvider:async()=>[{id:'test-memory',display_name:'测试模型'}],provider:async args=>{
 if(args.system?.includes('记忆整理流程')){const src=JSON.parse(args.messages[0].content).sources[0];return{text:JSON.stringify({cards:[{kind:'plan',key:'weekend.walk',title:'周末散步',body:'约好周末一起到海边散步，还没有发生。',evidence:[{source:src.id,quote:src.text.slice(0,80)}]}]}),model:'test-memory',usage:{input_tokens:120,output_tokens:80}};}
 return{text:'好的，这是一条独立的界面测试回复。',model:'test-memory',usage:{input_tokens:5,output_tokens:5}};
}});server.listen(3215,'127.0.0.1',()=>console.log('Memory fixture ready on 3215'));
