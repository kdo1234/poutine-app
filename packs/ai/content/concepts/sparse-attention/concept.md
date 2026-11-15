+++
slug = "sparse-attention"
tier = "term"
review = "checked"
code = ["sparse-attention"]

# DeepSeek Sparse Attention's own source: DeepSeek-AI, "DeepSeek-V3.2: Pushing the Frontier of Open Large
# Language Models", arXiv 2512.02556 (Dec 2025) — lightning indexer, top 2048 key-value tokens per query.
why = "Full attention compares every pair of words, so long texts get expensive; reading only the best matches fixes that."
key_points = ["Each query keeps only its top-k keys; the rest get zero weight", "Choosing must be much cheaper than attending", "Missed tokens are invisible, so a good selector matters"]

[pretest]
question = "Double the text length. Roughly how much more work does full attention do?"
answer = "About four times as much."

[mistake]
wrong = "Sparse attention just ignores far-away tokens and reads only the nearby ones."
right = "It keeps the best-scoring tokens wherever they sit: the second \"the\" can still read \"cat\" near the start if it scores high."

[paper]
title = "Native Sparse Attention: Hardware-Aligned and Natively Trainable Sparse Attention"
authors = ["Jingyang Yuan", "Huazuo Gao", "Damai Dai", "Junyu Luo", "Liang Zhao", "Zhengyan Zhang", "Zhenda Xie", "Y. X. Wei", "Lean Wang", "Zhiping Xiao", "Yuqing Wang", "Chong Ruan", "Ming Zhang", "Wenfeng Liang", "Wangding Zeng"]
venue = "ACL 2025"
year = 2025
arxiv = "2502.11089"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [
  [1.0, 0, 0, 0, 0], [0.6, 0.4, 0, 0, 0], [0.7, 0, 0.3, 0, 0], [0, 0.55, 0, 0.45, 0], [0, 0.65, 0, 0, 0.35],
  [1.0, 0, 0, 0, 0], [0.6, 0.4, 0, 0, 0], [0, 0.4, 0.6, 0, 0], [0, 0, 0.3, 0.7, 0], [0, 0, 0, 0.4, 0.6],
]
rowLabels = ["top-2: the", "top-2: cat", "top-2: sat", "top-2: on", "top-2: the", "window 2: the", "window 2: cat", "window 2: sat", "window 2: on", "window 2: the"]
colLabels = ["the", "cat", "sat", "on", "the"]
caption = "Rows read columns. Top 5 rows: top-2 keeps each token's 2 best-scoring keys, so the last \"the\" still reaches \"cat\". Bottom 5: a window of 2 reads only the 2 latest, and can't."

[[cards]]
id = "predict-text-doubles-length-roughly"
type = "predict"
front = "The text doubles in length. Roughly how does the work change for full attention, and for top-k attention?"
back = "Full: about 4 times. Top-k: about 2 times, plus a cheap scan to choose."

[[cards]]
id = "predict-query-s-scores-2"
type = "predict"
front = "One query's scores are [2, 0, 1, -1] and it keeps the top 2. Which weights are exactly zero?"
back = "The keys scoring 0 and -1: dropped keys get weight exactly 0."

[[cards]]
id = "name-sparse-mean-sparse-attention"
type = "name"
front = "What does *sparse* mean in sparse attention?"
back = "Most attention weights are exactly zero, so they are never computed."

[[explainers]]
title = "A Visual Guide to Attention Variants in Modern LLMs — 4. Sliding Window Attention and 5. DeepSeek Sparse Attention"
by = "Sebastian Raschka"
url = "https://magazine.sebastianraschka.com/p/visual-attention-variants"
kind = "article"
note = "Mask diagrams contrast a fixed sliding window with DSA's learned top-k selection."

[[explainers]]
title = "DeepSeek Sparse Attention (LLM Architecture Gallery)"
by = "Sebastian Raschka"
url = "https://sebastianraschka.com/llm-architecture-gallery/deepseek-sparse-attention/"
kind = "article"
note = "Focused page on the lightning indexer and top-2048 token selector, with a diagram."
+++

## In one sentence
Sparse attention lets each token read only the few earlier tokens that score highest, so long texts stop costing every-token-with-every-token work.

## Picture it
Using a thick book's index instead of rereading every page. Breaks down where: the index is a small learned scorer; if it misses the page you need, attention never sees it.

## How it works
Full attention compares every token with every earlier one, so twice the text means twice the tokens each reading twice as many: four times the work. Sparse attention keeps each query's top k keys and gives the rest exactly zero weight. A sliding window (the last few tokens) is simpler but can't reach "cat" from the last "the".

Choosing must be cheaper than attending, or nothing is saved. Native Sparse Attention reads block summaries, every token of the best blocks, and the most recent tokens. In DeepSeek-V3.2 a small, fast "indexer" scores all earlier tokens; attention reads only the top 2,048.

## Worked example
One query's scores for 4 earlier tokens: [2, 0, 1, -1].
Keep the top 2 (scores 2 and 1); set the other two to -inf.
Softmax over the kept pair: 0.73 and 0.27; the dropped tokens get exactly 0.
At 100,000 tokens with the top 2,048 kept, each query reads about 2% of the keys.

```python check
scores = torch.tensor([2.0, 0.0, 1.0, -1.0])
kth = torch.topk(scores, 2)[0][-1]
w = F.softmax(scores.masked_fill(scores < kth, float("-inf")), dim=-1)
assert [round(x, 2) for x in w.tolist()] == [0.73, 0.0, 0.27, 0.0]
assert round(100 * 2048 / 100000) == 2
```

## The name
- **sparse**: mostly zeros: most attention weights are exactly zero, never computed.
- **top-k**: the same idea as in sampling, but it keeps keys to read, not next tokens.

## Try it
```python
import modern_llms as ml
torch.manual_seed(0)
q, k, v = torch.randn(6, 4), torch.randn(6, 4), torch.randn(6, 4)
for top_k in [6, 2]:
    _, w = ml.sparse_attention(q, k, v, top_k)
    print(f"top_k={top_k}: keys read per token", [int((row > 0).float().sum().item()) for row in w])
lab.show(w, "top-2 weights")
# Change: top_k=1. Predict each row's single nonzero weight.
```

## Break it
- Set `top_k=1`. Each token now copies one earlier value exactly. What does it lose compared with a blend of several?
- Keep 2 keys chosen at random instead of the top 2. Which tokens can attention now miss?
