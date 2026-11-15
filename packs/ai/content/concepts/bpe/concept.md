+++
slug = "bpe"
tier = "core"
review = "checked"
code = ["utf8-bytes", "bpe", "vocabulary"]

why = "Before 'the cat sat on the mat' can go in, it must become a list of numbers."
key_points = ["Text is turned into bytes first, so nothing is unknown", "Inside each word-like chunk, the most frequent pair becomes a new token", "Encoding replays the learned merges in the order they were learned"]

[pretest]
question = "Is every word in a GPT's vocabulary a whole English word?"
answer = "No: tokens can be words, word pieces or single bytes."

[mistake]
wrong = "BPE merges letters that belong together in meaning, like word roots and endings."
right = "It only counts: 'a'+'t' merges first because it appears 3 times in 'the cat sat on the mat', not because 'at' means anything."

[paper]
title = "Neural Machine Translation of Rare Words with Subword Units"
authors = ["Rico Sennrich", "Barry Haddow", "Alexandra Birch"]
venue = "arXiv preprint (later published at ACL 2016)"
year = 2015
arxiv = "1508.07909"
doi = "10.18653/v1/p16-1162"
url = "https://arxiv.org/abs/1508.07909"

[viz]
bespoke = "bpe-stepper"
[viz.params]
text = "the cat sat on the mat"
merges = 3
chunks = true

[[cards]]
id = "name-chunk-text-called-token"
type = "name"
front = "Why is a chunk of text called a \"token\" instead of a \"word\"?"
back = "It may be a word, part of one, or one byte — not always a word."

[[cards]]
id = "predict-can-bpe-ever-produce"
type = "predict"
front = "Can BPE ever produce a token id for a character it has never seen before?"
back = "No — every character is bytes first, and every byte value already has an id."

[[cards]]
id = "order-put-bpe-training-order"
type = "order"
front = "Put BPE training in order: merge it everywhere · pick the most frequent pair · count adjacent pairs?"
items = ["count adjacent pairs", "pick the most frequent pair", "merge it everywhere"]
back = "Count adjacent pairs → pick the most frequent pair → merge it everywhere it occurs, then repeat."

[[explainers]]
title = "Let's build the GPT Tokenizer"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=zduSFxRajkE&t=1430s"
kind = "video"
note = "Codes BPE live from byte pairs to merges, then explains tokenizer quirks (spelling, arithmetic)."

[[explainers]]
title = "Tiktokenizer"
by = "dqbd"
url = "https://tiktokenizer.vercel.app/"
kind = "interactive"
note = "Type any text and see GPT tokens and ids coloured live, including leading spaces."

[[explainers]]
title = "Byte-Pair Encoding tokenization"
by = "Hugging Face LLM Course"
url = "https://huggingface.co/learn/llm-course/chapter6/5"
kind = "course"
note = "Small word-count corpus worked by hand, then short Python implementation of training and encoding."
+++

## In one sentence
BPE (byte-pair encoding) turns text into token ids: bytes first, then repeatedly merges the most frequent adjacent pair.

## Picture it
A note-taker's shorthand: the most-written letter pair gets one squiggle, then the next. Breaks down where: BPE picks pairs only by count, not meaning, so odd words split into odd pieces.

## How it works
First, text becomes bytes: numbers from 0 to 255. UTF-8 (Unicode Transformation Format) writes any character as 1–4 bytes, so nothing is unknown; the 256 byte values are the first 256 ids. GPT-2 also cuts text into word-like chunks, each keeping its leading space (`" cat"`). Training repeats one step: count adjacent pairs inside each chunk and merge the most frequent into a new id. Merges never cross chunks, so GPT-2 has separate tokens for `"the"` and `" the"`. Encoding new text replays the merges in learned order. The model rarely sees single letters, one reason GPTs miscount them.

## Worked example
"the cat sat on the mat" is 22 bytes, so 22 ids to start.
Chunks: `the` · ` cat` · ` sat` · ` on` · ` the` · ` mat` (each space rides on the next word).
Most frequent pair inside a chunk: `a`+`t`, 3 times (c**at**, s**at**, m**at**) → new id 256 (0–255 are taken).
After that one merge: 22 − 3 = 19 ids. A pair across chunks, like `e` and the space after it in "the cat", is never counted.
"café" is 5 bytes (é takes 2), so even unseen text has ids.
```python check
import re
from collections import Counter
import gpt2_reference as ref
text = "the cat sat on the mat"
assert len(text.encode("utf-8")) == 22
chunks = re.findall(ref.SPLIT_PATTERN, text)
assert chunks == ["the", " cat", " sat", " on", " the", " mat"]
pairs = Counter(p for c in chunks for p in zip(c.encode(), c.encode()[1:]))
(top, n), = pairs.most_common(1)
assert bytes(top) == b"at" and n == 3
assert (ord("e"), ord(" ")) not in pairs
assert sum(len(ref.merge(list(c.encode()), top, 256)) for c in chunks) == 19
assert len("café".encode("utf-8")) == 5
```

## The name
- **token**: a word, piece, or byte; 1,000 tokens is roughly 750 English words.
- **vocabulary**: the token list (id → bytes), not a word dictionary.
- **encode / decode**: text ↔ ids here — unrelated to a Transformer's "encoder" or "decoder".

## Try it
```python
import re
import gpt2_reference as ref

text = "the cat sat on the mat. " * 30
print("chunks:", re.findall(ref.SPLIT_PATTERN, "the cat sat on the mat."))
tok = ref.train_bpe(text, vocab_size=280)
print("learned merges:", len(tok.merges))
for word in ["the", " the"]:          # same letters, different chunk
    print(repr(word), "->", tok.encode(word))
ids = tok.encode("the cat sat")
print(ids, "->", tok.decode(ids))
# Change: vocab_size=260 (fewer merges). Predict: more ids for "the cat sat", or fewer?
```

## Break it
- Encode a word never seen in training, like "xyzzy" — does it still round-trip through `decode`, and why?
