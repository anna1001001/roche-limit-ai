import {openStore} from '../server/store.mjs';import {createApp} from '../server/app.mjs';
const store=openStore(':memory:');store.updatePreferences({model:'test',connection:'api'});
for(let i=0;i<125;i++){const t=store.begin(undefined,`TEST user ${i}`);store.complete(t.id,`TEST old reply ${i}`,'test',null);}
const server=createApp({store,apiKey:'fixture',model:'test',provider:async()=>{await new Promise(r=>setTimeout(r,1500));return{text:'NEW BRANCH reply',model:'test'};},modelProvider:async()=>[{id:'test',display_name:'test'}]});server.listen(3215,'127.0.0.1',()=>console.log('Regeneration fixture ready'));
