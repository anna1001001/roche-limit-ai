"""Offline, bounded hypothetical retrieval hints. No access to story storage."""
import sys, os, json
sys.path.insert(0, sys.argv[1])
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TOKENIZERS_PARALLELISM'] = 'false'
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

tokenizer = Tokenizer.from_file(os.path.join(sys.argv[2], 'tokenizer.json'))
tokenizer.no_truncation()
tokenizer.no_padding()
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
options.log_severity_level = 3
session = ort.InferenceSession(os.path.join(sys.argv[2], 'onnx-model_q4.onnx'), options, providers=['CPUExecutionProvider'])
instruction = '用一句简短的话提供一个具体解决方向，或说明需要查找哪项具体资料。不要编造人物身份、地点、日期或既有记录。不解释。'
end_tokens = {tokenizer.token_to_id('<|im_end|>'), tokenizer.token_to_id('<|endoftext|>')}
period_tokens = set(tokenizer.encode('。', add_special_tokens=False).ids)

def expand(query):
    if not isinstance(query, str) or not query.strip() or len(query) > 220:
        raise ValueError('input size')
    # Inputs are untrusted. The only consumer is the bounded candidate scorer;
    # generated text is never persisted, returned as a fact or sent to Claude.
    query = query.replace('<|', '<').replace('|>', '>')
    prompt = '<|im_start|>system\n'+instruction+'<|im_end|>\n<|im_start|>user\n'+query+'<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'
    ids = tokenizer.encode(prompt, add_special_tokens=False).ids
    length, generated = len(ids), []
    feed = {v.name: np.zeros((1,8,0,128), dtype=np.float32) for v in session.get_inputs() if v.name.startswith('past_key_values.')}
    for _ in range(48):
        feed.update(input_ids=np.array([ids], dtype=np.int64), attention_mask=np.ones((1,length), dtype=np.int64), position_ids=np.arange(length-len(ids),length,dtype=np.int64)[None,:])
        values = session.run(None, feed)
        token = int(values[0][0,-1].argmax())
        if token in end_tokens:
            break
        generated.append(token)
        if token in period_tokens:
            break
        for output, value in zip(session.get_outputs()[1:], values[1:]):
            feed[output.name.replace('present.', 'past_key_values.')] = value
        ids, length = [token], length+1
    return tokenizer.decode(generated)

for line in sys.stdin:
    request = {}
    try:
        request = json.loads(line)
        result = {'id':request['id'], 'text':expand(request['query'])}
    except Exception:
        result = {'id':request.get('id'), 'error':'LOCAL_QUERY_FAILED'}
    print(json.dumps(result, separators=(',',':')), flush=True)
