"""One offline request per process. No text is written to disk or logs."""
import json, sys, re
from pathlib import Path
import torch
from transformers import MarianTokenizer, MarianMTModel

def run(request, directory):
    target = request['target']
    if target not in ('zh', 'en'):
        raise ValueError('target')
    blocks = request['blocks']
    if not isinstance(blocks, list) or not blocks or any(not isinstance(x, str) for x in blocks) or sum(map(len, blocks)) > 60000:
        raise ValueError('blocks')
    torch.set_num_threads(2)
    model_dir = Path(directory) / ('en-zh' if target == 'zh' else 'zh-en')
    tokenizer = MarianTokenizer.from_pretrained(model_dir, local_files_only=True)
    model = MarianMTModel.from_pretrained(model_dir, local_files_only=True).eval()
    def translate_line(line):
        if not line.strip():
            return line
        han = len(re.findall(r'[\u3400-\u9fff]', line))
        letters = len(re.findall(r'[a-zA-Z]', line))
        if (target == 'en' and han == 0) or (target == 'zh' and han > letters):
            return line
        # Bounded token windows: never truncate the source to the model limit.
        tokens = tokenizer.encode(line, add_special_tokens=False)
        output = []
        while tokens:
            take = min(240, len(tokens))
            if take < len(tokens):
                for n in range(take, max(1, take - 80), -1):
                    if tokenizer.convert_ids_to_tokens(tokens[n]).startswith('▁'):
                        take = n
                        break
            chunk, tokens = tokens[:take], tokens[take:]
            ids = torch.tensor([chunk + [tokenizer.eos_token_id]])
            with torch.inference_mode():
                result = model.generate(input_ids=ids, attention_mask=torch.ones_like(ids), max_new_tokens=512, num_beams=4)
            if result[0, -1].item() != tokenizer.eos_token_id:
                raise ValueError('incomplete')
            text = tokenizer.decode(result[0], skip_special_tokens=True).strip()
            if not text:
                raise ValueError('empty')
            output.append(text)
        return (' ' if target == 'en' else '').join(output)
    return {'blocks': [{'text': '\n'.join(translate_line(line) for line in block.split('\n'))} for block in blocks]}

if __name__ == '__main__':
    try:
        print(json.dumps(run(json.load(sys.stdin), sys.argv[1]), ensure_ascii=False))
    except Exception:
        print('Local translation failed', file=sys.stderr)
        sys.exit(1)
