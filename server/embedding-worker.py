"""Offline CPU embedding worker. JSON-lines over parent-owned pipes; no network."""
import sys, json, os
sys.path.insert(0, sys.argv[1])
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TOKENIZERS_PARALLELISM'] = 'false'
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

root = sys.argv[2]
family = sys.argv[3]
tokenizer = Tokenizer.from_file(os.path.join(root, 'tokenizer.json'))
tokenizer.no_truncation()
tokenizer.no_padding()
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
options.log_severity_level = 3
session = ort.InferenceSession(os.path.join(root, 'onnx-model_quantized.onnx'), options, providers=['CPUExecutionProvider'])
inputs = {v.name for v in session.get_inputs()}
bos, eos, pad = (tokenizer.token_to_id(v) for v in ['<s>', '</s>', '<pad>'])

def embed(text, kind):
    texts = text if isinstance(text, list) else [text]
    if not texts or len(texts) > 10 or any(not isinstance(t, str) for t in texts) or sum(map(len, texts)) > 24000:
        raise ValueError('input size')
    prefix = [] if family == 'bge-m3' else tokenizer.encode('query: ' if kind == 'query' else 'passage: ', add_special_tokens=False).ids
    # Overlapping windows preserve late facts; max similarity is used downstream.
    chunks = []
    for part in texts:
        tokens = tokenizer.encode(part, add_special_tokens=False).ids
        chunks.extend(tokens[i:i+448] for i in range(0, max(1, len(tokens)), 384))
    if len(chunks) > 64:
        raise ValueError('chunk limit')
    vectors = [None] * len(chunks)
    buckets = {}
    for i, chunk in enumerate(chunks):
        sequence = [bos] + prefix + chunk + [eos]
        # Query views vary greatly in length. Do not pad a tiny topic phrase to
        # the length of an entire paragraph. Passage indexing stays unchanged.
        bucket = (len(sequence)+63)//64 if kind == 'query' else 0
        buckets.setdefault(bucket, []).append((i, sequence))
    for items in buckets.values():
        for start in range(0, len(items), 4):
            batch = items[start:start+4]
            length = max(len(c) for _, c in batch)
            ids = np.array([c + [pad] * (length-len(c)) for _, c in batch], dtype=np.int64)
            mask = (ids != pad).astype(np.int64)
            feed = {'input_ids': ids, 'attention_mask': mask}
            if 'token_type_ids' in inputs:
                feed['token_type_ids'] = np.zeros_like(ids)
            hidden = session.run(None, feed)[0]
            pooled = hidden[:, 0] if family == 'bge-m3' else (hidden * mask[..., None]).sum(axis=1) / mask.sum(axis=1)[:, None]
            pooled /= np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-12)
            for (i, _), vector in zip(batch, pooled.tolist()):
                vectors[i] = vector
    return vectors

for line in sys.stdin:
    request = {}
    try:
        request = json.loads(line)
        result = {'id': request['id'], 'vectors': embed(request['text'], request.get('kind', 'passage'))}
    except Exception:
        result = {'id': request.get('id'), 'error': 'LOCAL_EMBEDDING_FAILED'}
    print(json.dumps(result, separators=(',', ':')), flush=True)
