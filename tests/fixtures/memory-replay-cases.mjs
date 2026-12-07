// Synthetic expected facts, never exported from User's story. Different query
// wording and negative cases are kept visible so misses are not disguised.
const subjects=[['灯塔','观测站'],['白桦','书店'],['银杏','画廊'],['山茶','工作室'],['青屿','实验室'],['云杉','档案馆']];
export const memoryReplayCases=subjects.flatMap(([name,place],n)=>[
 {category:'exact-event',query:`${name}搬迁`,title:`${name}搬迁安排`,body:`${name}将在双方约定的下周一搬到${place}。`,expected:true},
 {category:'negation',query:`${name}取消`,title:`${name}取消搬迁`,body:`${name}明确取消了去${place}的安排，这不是完成。`,expected:true},
 {category:'reschedule',query:`${name}改期`,title:`${name}的改期`,body:`${name}保留参观${place}的计划，日期等待重新商定。`,expected:true},
 {category:'completion',query:`${name}报告`,title:`${name}报告已发布`,body:`${name}的正式报告已发布，不能再当作尚未核实的传闻。`,expected:true},
 {category:'bilingual',query:`PROJECT ${String.fromCharCode(65+n)} REVIEW`,title:`Project ${String.fromCharCode(65+n)} review`,body:`${name}已经完成 Project ${String.fromCharCode(65+n)} review，接下来等待正式审批。`,expected:true},
 {category:'long-query-tail',query:'看着窗外的树影，他停顿了一会儿。'.repeat(20)+`${name}旧信`,title:`${name}保存的旧信`,body:`${name}把给${place}的旧信保存在蓝色抽屉里。`,expected:true},
 {category:'paraphrase',query:'担心被雨淋湿时用什么挡雨',title:`${name}借伞`,body:`${name}把雨伞留在${place}的门边。`,expected:true},
 {category:'archived',query:`${name}失效`,title:`${name}失效安排`,body:`这份关于${place}的旧安排已撤销。`,status:'archived',expected:false},
 {category:'review',query:`${name}猜测`,title:`${name}猜测`,body:`${name}可能去过${place}，还没有获得确认。`,status:'review',expected:false},
 {category:'other-story',query:`${name}私密`,title:`${name}私密往事`,body:`这是另一条故事在${place}发生的事件。`,other:true,expected:false}
].map((c,i)=>({id:`fixture-${n}-${i}`,split:n<3?'development':'holdout',...c})));
