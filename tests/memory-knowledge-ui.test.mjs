import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {openStore} from '../server/store.mjs';
import {paintKnowledge,claimSummary,learnedSummary} from '../public/memory-knowledge.js';

// Synthetic story only. The "秘密与知情" view (docs/memory-stage2-design.md §7)
// against a tiny stand-in for the DOM: what User reads and what each button sends.
class Node{
 constructor(tag,cls,text){this.tag=tag;this.className=cls||'';this.children=[];this.dataset={};this.textContent=text??'';this.value='';this.disabled=false;}
 // Like a browser, a select shows its first option until a value is chosen.
 append(...nodes){this.children.push(...nodes);if(this.tag==='select'&&this.value==='')this.value=nodes.find(n=>n.tag==='option')?.value??'';}
 replaceChildren(...nodes){this.children=nodes;}
 setAttribute(){}
}
const el=(tag,cls,text)=>new Node(tag,cls,text);
const texts=n=>[n.textContent,...n.children.flatMap(texts)].filter(Boolean);
const find=(n,label)=>n.textContent===label&&n.tag==='button'?n:n.children.map(c=>find(c,label)).find(Boolean);
function harness(t){
 const store=openStore(':memory:');t.after(()=>store.close());
 const m=store.memory,k=m.knowledge;
 for(const n of ['阿岚','白棠'])m.put('main',{kind:'detail',key:'character.identity.x',title:n,body:n+'是故事里的人物。'});
 const letter=m.put('main',{kind:'event',key:'e.letter',title:'藏起来的旧信',body:'有人把旧信藏进了书架。'});
 const sent=[],dialogs=[];
 const view=()=>{const root=el('div');const snapshot=m.status('main');
  paintKnowledge({root,snapshot,post:async payload=>{sent.push(payload);const action=payload.action;
   if(action==='knowledge-claim-propose')return {result:k.proposeClaim('main',payload,{origin:'anna'})};
   if(action==='knowledge-claim-decide')return {result:k.decideClaim('main',payload)};
   if(action==='knowledge-secret-decide')return {result:k.decideSecret('main',payload)};
   return {result:null};},reload:async()=>{},
   button:(label,fn,parent)=>{const b=el('button','text-button',label);b.onclick=fn;parent.append(b);return b;},
   dialog:title=>{const d={title,closed:false,close(){this.closed=true;}},content=el('div'),actions=el('div');dialogs.push({d,content,actions});return {d,content,actions};},
   field:(parent,label,value)=>{const n=el('input');n.value=value||'';parent.append(n);return n;},el,focusCard:()=>{}});
  return root;};
 return {store,m,k,letter,sent,dialogs,view};
}

test('the queue shows each candidate against the confirmed state, with evidence status, and its buttons send User\'s decision',async t=>{
 const {k,letter,sent,view}=harness(t);
 const s=k.proposeSecret('main',{cardId:letter.id},{origin:'import'});
 let root=view(),shown=texts(root).join('\n');
 assert.match(shown,/待确认 · 秘密 · 导入的候选/);assert.match(shown,/藏起来的旧信/);assert.match(shown,/没有人物的身份卡，就不能在这里选他/);
 await find(root,'确认是秘密').onclick();assert.deepEqual(sent.at(-1),{action:'knowledge-secret-decide',id:s.id,revision:s.revision,decision:'confirm'});
 const c=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'told',from:'阿岚'},{origin:'anna'});
 root=view();shown=texts(root).join('\n');
 assert.match(shown,/白棠：知道（被阿岚告知）/);assert.match(shown,/现在已确认的是：未记录/);assert.match(shown,/获知位置未知/);assert.match(shown,/可信度：你填写的/);
 await find(root,'确认').onclick();assert.deepEqual(sent.at(-1),{action:'knowledge-claim-decide',id:c.id,revision:c.revision,decision:'confirm',current:null});
 shown=texts(view()).join('\n');assert.match(shown,/秘密 · 生效中/);assert.match(shown,/白棠：知道（被阿岚告知）/);assert.match(shown,/没有等你确认的事项/);
});

test('recording from a secret sends a candidate with the state User saw, then confirms it; retract asks first',async t=>{
 const {k,letter,sent,dialogs,view}=harness(t);
 const s0=k.proposeSecret('main',{cardId:letter.id});k.decideSecret('main',{id:s0.id,revision:s0.revision,decision:'confirm'});
 let root=view();await find(root,'为某人记录').onclick();
 const {content,actions,d}=dialogs.at(-1),selects=[];(function walk(n){if(n.tag==='select')selects.push(n);n.children.forEach(walk);})(content);
 const [kind,who,value]=selects;assert.equal(kind.value,'knowledge');
 who.value=k.people('main').find(p=>p.name==='阿岚').id;value.value='suspects';selects[3].value='inferred';
 await find(actions,'保存并确认').onclick();
 const [propose,decide]=sent.slice(-2);assert.equal(propose.action,'knowledge-claim-propose');assert.equal(propose.base,null);assert.equal(propose.confidence,'author');assert.deepEqual(propose.learned,{mode:'unknown'});
 assert.equal(decide.decision,'confirm');assert.equal(d.closed,true);
 root=view();assert.match(texts(root).join('\n'),/阿岚：怀疑（自己推断）/);
 globalThis.confirm=()=>false;await find(root,'撤回这条').onclick();assert.notEqual(sent.at(-1).decision,'retract','nothing is sent without confirmation');
 globalThis.confirm=()=>true;await find(root,'撤回这条').onclick();assert.equal(sent.at(-1).decision,'retract');delete globalThis.confirm;
});

test('summaries keep the meaning: misbelief content, sources, positions, and "not recorded" is never "unaware"',()=>{
 assert.equal(claimSummary(null),'未记录');
 assert.equal(claimSummary({type:'knowledge',value:'misbelieves',detail:'信被烧了',via:'heard',counterpartName:'阿岚'}),'误信：信被烧了（从阿岚那里听说）');
 assert.equal(claimSummary({type:'promise',value:'active',counterpartName:'白棠',detail:'不告诉别人'}),'答应保密（对白棠）：不告诉别人');
 assert.equal(learnedSummary({type:'knowledge',learned:{mode:'before'},learnedScene:'雨夜'}),'获知：早于「雨夜」');
 assert.equal(learnedSummary({type:'knowledge',learned:{mode:'unknown',lost:true}}),'获知位置的原文已失效');
});

test('memory-ui.js only hooks the view in; the server serves the new module',()=>{
 const ui=readFileSync(new URL('../public/memory-ui.js',import.meta.url),'utf8'),view=readFileSync(new URL('../public/memory-knowledge.js',import.meta.url),'utf8');
 assert.match(ui,/import \{paintKnowledge\} from '\.\/memory-knowledge\.js';/);assert.match(ui,/\['knowledge','秘密与知情'\]/);assert.match(ui,/if\(tab==='knowledge'\)\{paintKnowledge\(/);
 assert.ok(!/innerHTML|insertAdjacentHTML/.test(view),'text is set with textContent only');
 assert.ok(!/fetch\(|\/api\//.test(view),'the view talks to the server only through memory-ui\'s post');
 assert.match(readFileSync(new URL('../server/app.mjs',import.meta.url),'utf8'),/\['\/memory-knowledge\.js',\['memory-knowledge\.js'/);
});

test('K-CAS/K-REV on the page: confirm sends the record shown next to the candidate; a candidate about changed secret text cannot be confirmed',async t=>{
 const {m,k,letter,sent,view}=harness(t);
 const s=k.proposeSecret('main',{cardId:letter.id});k.decideSecret('main',{id:s.id,revision:s.revision,decision:'confirm'});
 const first=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'suspects',via:'inferred'},{origin:'anna'});
 k.decideClaim('main',{id:first.id,revision:first.revision,decision:'confirm',current:null});
 const cur=k.overview('main').secrets[0].people[0].knowledge.current;
 const next=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'白棠',value:'knows',via:'told',from:'阿岚'},{origin:'anna'});
 let root=view();await find(root,'确认').onclick();
 assert.deepEqual(sent.at(-1),{action:'knowledge-claim-decide',id:next.id,revision:next.revision,decision:'confirm',current:{id:cur.id,revision:cur.revision}});
 const later=k.proposeClaim('main',{secretId:s.id,type:'knowledge',person:'阿岚',value:'knows',via:'experienced'},{origin:'anna'});
 const card=m.list('main').find(c=>c.id===letter.id);m.edit('main',{id:card.id,revision:card.revision,action:'edit',title:card.title,body:'有人把一张旧照片藏进了书架。'});
 root=view();const shown=texts(root).join('\n');
 assert.match(shown,/秘密卡的内容在提出之后改过了，不能确认/);assert.match(shown,/白棠：知道（被阿岚告知）（秘密的内容改过了，待复核：按未知处理）/);
 const box=root.children.find(n=>n.dataset?.id===later.id);assert.equal(find(box,'确认').disabled,true);
});
