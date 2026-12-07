"""Offline pair scoring, bounded to eight already-scoped candidate chunks."""
import sys, json, os
sys.path.insert(0, sys.argv[1])
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TOKENIZERS_PARALLELISM'] = 'false'
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

tokenizer = Tokenizer.from_file(os.path.join(sys.argv[2], 'tokenizer.json'))
source_tokenizer = Tokenizer.from_file(os.path.join(sys.argv[3], 'tokenizer.json'))
for t in [tokenizer, source_tokenizer]:
    t.no_truncation()
    t.no_padding()
options = ort.SessionOptions()
options.intra_op_num_threads = min(4, max(1, (os.cpu_count() or 2)//2))
options.inter_op_num_threads = 1
options.log_severity_level = 3
session = ort.InferenceSession(os.path.join(sys.argv[2], 'onnx-model_quantized.onnx'), options, providers=['CPUExecutionProvider'])
inputs = {v.name for v in session.get_inputs()}
pad = tokenizer.token_to_id('<pad>')

def score(query, documents):
    if not isinstance(query, str) or len(query) > 5001 or not 1 <= len(documents) <= 8:
        raise ValueError('input size')
    q = tokenizer.encode(query, add_special_tokens=False).ids
    if len(q) > 96:
        # An incomplete query cannot safely correct a candidate. Report the
        # skip before expensive inference instead of timing out on long scenes.
        return {'scores': [0.0]*len(documents), 'queryComplete': False, 'documentsComplete': [False]*len(documents)}
    sequences = []
    complete = []
    for doc in documents:
        if not isinstance(doc['text'], str) or len(doc['text']) > 24000 or not isinstance(doc['chunk'], int) or not 0 <= doc['chunk'] < 64:
            raise ValueError('document size')
        # Same tokenizer and windows as the installed embedding index. Inspect
        # the actual best-matching window, including late facts in long cards.
        tokens = source_tokenizer.encode(doc['text'], add_special_tokens=False).ids
        start = doc['chunk'] * 384
        if start >= max(1, len(tokens)):
            raise ValueError('stale window')
        passage = source_tokenizer.decode(tokens[start:start+448])
        # Short cards fit in one window. Remove storage serialization, keeping
        # exactly the title, body and effective text (no generated explanation).
        if start == 0 and len(tokens) <= 448:
            fields = json.loads(doc['text'])
            if isinstance(fields, list) and all(isinstance(v, str) for v in fields):
                passage = '\n'.join(v for v in fields if v)
        complete.append(start == 0 and len(tokens) <= 448)
        sequence = tokenizer.encode(query, passage).ids
        if len(sequence) > 640:
            raise ValueError('pair token limit')
        sequences.append(sequence)
    # Length buckets avoid padding a short fact to a long card's window.
    scores = [None] * len(sequences)
    buckets = {}
    for i, seq in enumerate(sequences):
        buckets.setdefault((len(seq)+63)//64, []).append((i, seq))
    batches = [items[start:start+4] for items in buckets.values() for start in range(0,len(items),4)]
    for batch in batches:
        length = max(len(seq) for _, seq in batch)
        ids = np.array([seq+[pad]*(length-len(seq)) for _, seq in batch], dtype=np.int64)
        feed = {'input_ids': ids, 'attention_mask': (ids != pad).astype(np.int64)}
        if 'token_type_ids' in inputs:
            feed['token_type_ids'] = np.zeros_like(ids)
        logits = session.run(None, feed)[0].reshape(-1).tolist()
        for (i, _), value in zip(batch, logits):
            scores[i] = value
    return {'scores': scores, 'queryComplete': len(q) <= 96, 'documentsComplete': complete}

for line in sys.stdin:
    request = {}
    try:
        request = json.loads(line)
        result = {'id': request['id'], **score(request['query'], request['documents'])}
    except Exception:
        result = {'id': request.get('id'), 'error': 'LOCAL_RERANK_FAILED'}
    print(json.dumps(result, separators=(',', ':')), flush=True)
