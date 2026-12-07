// Memory read policies: one switch per stage-one feature, so the live app can
// enable only what evaluation supports.
//  cold        spec 5.2/6.1: cold cards and ended agreements stay retrievable
//              (lexical and semantic), with a lower prior.
//  commitments spec 6.3: active commitments as one-line hints.
//  entities    spec 6.2: people present or mentioned join the scene query.
//  aliases     spec 3.1: aliases User stated expand the query by one hop.
// Stage two (docs/memory-stage2-design.md §2):
//  participants spec 3.2: a person hint also finds cards that person is
//              linked to with a participation role (needs entities).
//  knowledge   spec 3.3/6.2: confirmed secret knowledge of the people present
//              or mentioned joins the daily read; secret cards carry a notice.
//  knowledgeProposals: the chat model may propose secret-knowledge candidates
//              (only User's confirmation makes them effective).
// Stage three (docs/memory-stage3-design.md §4):
//  personView  Claude may look up a person's timeline with recall_person (a tool,
//              never part of the daily context). Off until ASTRA6 evaluates it.
//  eventGroups a delivered card that belongs to a confirmed event group adds one
//              neutral line: how many related records can be looked up (D36).
// Stage four (docs/memory-stage4-design.md):
//  stableCore  the core share is the same every turn: pinned and core cards in a fixed
//              order (locked core canon, then pinned, then canon; oldest first), not
//              reshuffled by this turn's question; pinned cards that match the question
//              lead the retrieval share instead (S4-1).
//  directory   the story timeline tool (get_story_timeline) also finds scenes by the
//              titles of the memories in them, to locate where something happened;
//              navigation only, never a source of facts (S4-4).
// baseline = 1849c86; stage1 = everything, for evaluation; stage4 = stage1 plus the
// stage-four switches, for evaluation; live = what runs in
// chat. People hints stay off live until evaluation shows a gain (ASTRA CX-015);
// stage-two switches stay off live until local evaluation.
export const memoryPolicies=Object.freeze({
 baseline:Object.freeze({name:'baseline-1849c86',cold:false,commitments:false,entities:false,aliases:false,participants:false,knowledge:false,knowledgeProposals:false,personView:false,eventGroups:false,stableCore:false,directory:false}),
 stage1:Object.freeze({name:'stage1-q4-r1-k1',cold:true,commitments:true,entities:true,aliases:true,participants:true,knowledge:true,knowledgeProposals:true,personView:false,eventGroups:false,stableCore:false,directory:false}),
 stage4:Object.freeze({name:'stage4-c1',cold:true,commitments:true,entities:true,aliases:true,participants:true,knowledge:true,knowledgeProposals:true,personView:false,eventGroups:false,stableCore:true,directory:true}),
 live:Object.freeze({name:'live-20261028',cold:true,commitments:true,entities:false,aliases:true,participants:false,knowledge:false,knowledgeProposals:false,personView:false,eventGroups:true,stableCore:false,directory:false})
});
export const livePolicy='live';
export function resolvePolicy(policy='baseline'){
 const resolved=typeof policy==='string'?memoryPolicies[policy]:policy;
 if(!resolved)throw Error('Unknown memory policy: '+policy);
 return resolved;
}
