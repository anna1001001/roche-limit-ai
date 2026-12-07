import test from 'node:test';import assert from 'node:assert/strict';
import {referencedMemorySources,referencedMemorySchema,resolveMemoryEvidence} from '../server/memory-evidence.mjs';
import {memorySchema} from '../server/memory-curator.mjs';
test('reference spans cover the entire source and restore exact quotes including punctuation and emoji',()=>{
 const body=('"原话"\r\n不同的“引号”😀。').repeat(100),sources=[{id:'real-a',body,role:'user'},{id:'real-b',body:'另一条原文',role:'assistant'}],payload=referencedMemorySources(sources);
 assert.equal(payload[0].spans.map(s=>s.text).join(''),body);
 const last=payload[0].spans.at(-1),cards=[{evidence:[{source:'s1',quote_id:last.id},{source:'s2',quote_id:'q1'}]}];
 resolveMemoryEvidence(cards,payload,sources);
 assert.deepEqual(cards[0].evidence,[{source:'real-a',quote:last.text},{source:'real-b',quote:'另一条原文'}]);
 assert.throws(()=>resolveMemoryEvidence([{evidence:[{source:'s3',quote_id:'q1'}]}],payload,sources),/不存在/);
 assert.throws(()=>resolveMemoryEvidence([{evidence:[{source:'s2',quote_id:'q99'}]}],payload,sources),/不存在/);
 const schema=referencedMemorySchema(memorySchema);assert.deepEqual(schema.properties.cards.items.properties.evidence.items.required,['source','quote_id']);
 assert.deepEqual(memorySchema.properties.cards.items.properties.evidence.items.required,['source','quote']);
});
