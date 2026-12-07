import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { openStore } from '../server/store.mjs';

export const story = {
  title: 'The Night Observatory',
  opening: 'Before we lock up the dome: I tucked the brass key inside the blue star atlas. The fog is rolling in.',
  quote: 'I tucked the brass key inside the blue star atlas.',
  question: 'We are back at the dome. Where did I leave the brass key?',
  cardTitle: 'Where we left the brass key',
  fact: 'The brass key is inside the blue star atlas.',
};

// Script the dialogue so the example is repeatable without a model account.
// Storage, quote validation, lookup and the link to the turn use Roche itself.
export function observatory() {
  const store = openStore(':memory:');
  const conversation = 'main';
  store.memory.reconcile(conversation);
  const first = store.begin(undefined, story.opening, conversation);
  store.complete(first.id, 'Safe between the stars. I will close the shutters.', 'fixture', null);
  store.renameConversation(conversation, story.title);
  const sources = store.memory.batch(conversation);
  const source = sources.find(row => row.turn_id === first.id && row.role === 'user');
  assert.ok(source);
  const card = store.memory.put(conversation, {
    kind: 'detail', title: story.cardTitle, body: story.fact,
    evidence: [{ source: source.id, quote: story.quote }],
  }, { automatic: true, allowed: sources.map(row => row.id) });
  const remembered = store.memory.recall(conversation, 'brass key').find(row => row.id === card.id);
  assert.ok(remembered);
  const evidence = store.memory.evidence(conversation, card.id).sources[0];
  assert.equal(evidence.quote, story.quote);
  assert.equal(evidence.turn_id, first.id);
  const next = store.begin(undefined, story.question, conversation);
  store.complete(next.id, remembered.body, 'fixture', null);
  return { store, conversation, card, evidence, reply: remembered.body };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { store, card, evidence, reply } = observatory();
  try {
    console.log(story.question, '\n' + reply);
    console.log('\nMemory card:', card.title);
    console.log('Source quote:', evidence.quote);
    console.log('Full original message:', evidence.body);
  } finally {
    store.close();
  }
}
