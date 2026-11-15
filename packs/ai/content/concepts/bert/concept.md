+++
slug = "bert"
tier = "core"
review = "draft"
code = ["bert"]

why = "Search engines, spam filters and rerankers still run BERT-style models: their job is reading, not writing."
key_points = ["No causal mask: every token sees the whole text", "Trained by hiding 15% of tokens and guessing them", "Encoder-only understands, decoder-only writes, encoder–decoder reads then writes"]

[pretest]
question = "GPT can't look at later words. Why would a model that only has to understand a sentence want to?"
answer = "Meaning often comes later: \"bank\" in \"the bank of the river\"."

[mistake]
wrong = "BERT is an older, smaller GPT."
right = "It's a different shape: it reads the whole text in both directions and can't write. It still powers search, classification and reranking."

[paper]
title = "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding"
authors = ["Jacob Devlin", "Ming-Wei Chang", "Kenton Lee", "Kristina Toutanova"]
venue = "NAACL 2019"
year = 2018
arxiv = "1810.04805"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1]]
rowLabels = ["the", "cat", "sat", "on", "the", "mat"]
colLabels = ["the", "cat", "sat", "on", "the", "mat"]
hidden = [[0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [1, 2], [1, 3], [1, 4], [1, 5], [2, 3], [2, 4], [2, 5], [3, 4], [3, 5], [4, 5]]
showValues = true
caption = "Who each token (row) may look at (column). BERT's mask is all ones: 36 of 36 pairs. The dashed cells are the future, which GPT's causal mask hides: it keeps 21."

[[cards]]
id = "name-bert-called-encoder-only"
type = "name"
front = "Why is BERT called \"encoder-only\"?"
back = "It keeps only the reading half: no causal mask, no writing token by token."

[[cards]]
id = "predict-bert-pre-trained-only"
type = "predict"
front = "BERT is pre-trained only on inputs where every chosen token is [MASK]. Real text has no [MASK]. What goes wrong?"
back = "It learns to work hard only at [MASK] spots, and does worse on real text."

[[cards]]
id = "fact-translation-speech-text-shape"
type = "fact"
front = "Translation and speech-to-text: which shape, encoder-only, decoder-only or encoder–decoder?"
back = "Encoder–decoder: read the whole input first, then write the output token by token."

[[explainers]]
title = "Transformer Architectures"
by = "Hugging Face LLM Course"
url = "https://huggingface.co/learn/llm-course/chapter1/6"
kind = "course"
note = "Encoder-only, decoder-only and encoder-decoder side by side, with which tasks suit each."

[[explainers]]
title = "BERT 101 - State Of The Art NLP Model Explained"
by = "Britney Muller (Hugging Face)"
url = "https://huggingface.co/blog/bert-101"
kind = "article"
note = "Gentle tour of masked-word training, next-sentence prediction and what BERT is used for."
+++

## In one sentence
BERT is a Transformer with no causal mask: every token sees the whole text, so it understands text well but can't write it.

## Picture it
GPT reads a mystery one page at a time; BERT reads the whole book, then answers questions. Breaks down where: BERT reads nothing in order; every word sees every other at once.

## How it works
Delete GPT's causal mask and "bank" can use "river", three words later. But the next token is now visible, so guessing it is cheating. BERT learns by masked-language modeling (MLM) instead: choose 15% of tokens, turn 80% of them into [MASK], 10% into a random token, leave 10% unchanged, and guess the originals. The unchanged ones keep it honest on real text, which has no [MASK]. A second task, "does sentence B follow A?", was later dropped.
Three shapes: encoder-only (BERT) understands; decoder-only (GPT) writes; encoder–decoder (the 2017 Transformer, speech-to-text) reads, then writes.

## Worked example
"the cat sat on the mat": 6 tokens.
GPT's "sat" sees the, cat, sat: 3 tokens. BERT's "sat" sees all 6, including "on the mat".
Over the sentence, GPT's mask allows 1 + 2 + 3 + 4 + 5 + 6 = 21 of the 36 pairs; BERT's allows all 36.
MLM on 1,000 tokens: 15% → 150 chosen; 80% → 120 [MASK], 10% → 15 random, 10% → 15 unchanged.
The loss scores only those 150.

```python check
import model_families as mf
assert mf.sees(mf.attention_mask(6))[2] == 3 and mf.sees(mf.attention_mask(6, causal=False))[2] == 6
assert sum(mf.sees(mf.attention_mask(6))) == 1 + 2 + 3 + 4 + 5 + 6 == 21
assert sum(mf.sees(mf.attention_mask(6, causal=False))) == 36
assert mf.mlm_counts(1000) == {"chosen": 150, "mask": 120, "random": 15, "keep": 15}
assert [mf.mlm_fate(u) for u in (0.5, 0.85, 0.95)] == ["mask", "random", "keep"]
```

## The name
- **encoder-only**: just the reading half; nothing writes tokens out.
- **bidirectional**: each token uses words on both sides.
- **[CLS]**: a "classification" token put first; its last vector sums up the text.

## Try it
```python
import model_families as mf
for causal in (True, False):                     # GPT's mask, then BERT's
    print("GPT " if causal else "BERT", "sees", mf.sees(mf.attention_mask(6, causal)))
print(mf.attention_mask(6, causal=False).int())
torch.manual_seed(0)
ids = torch.arange(20)                           # stand-in token ids 0..19
inputs, chosen = mf.mlm_corrupt(ids, mask_id=99, vocab_size=20, ratio=0.5)
print(inputs.tolist(), chosen.int().tolist())    # 99 = [MASK]
# Change: ratio=0.15 on torch.arange(1000). Predict how many are chosen.
```

## Break it
- Give BERT GPT's mask, `attention_mask(6)`: predict what the first "the" can see, and whether it can tell the sentence mentions a cat.
- Make `mlm_fate` always return "mask": predict what the model learns to ignore, and why real text trips it up.
