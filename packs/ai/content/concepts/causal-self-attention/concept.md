+++
slug = "causal-self-attention"
tier = "core"
review = "checked"
code = ["causal-self-attention"]

why = "Several small attentions in parallel let different heads track different relationships at the same time."
key_points = ["Query, key and value are split into equal slices, one per head", "Each head runs its own masked attention independently", "The heads' outputs are joined and mixed by one linear layer"]

[pretest]
question = "Does splitting attention into several heads change the shape of the output?"
answer = "No; input and output are both (B, T, C)."

[mistake]
wrong = "Each extra head adds more numbers, so more heads make the output bigger."
right = "Heads share the width, not copy it: C = 4 with 2 heads gives two heads of 2, joined back into 4."

[paper]
title = "Generating Wikipedia by Summarizing Long Sequences"
authors = ["Peter J. Liu", "Mohammad Saleh", "Etienne Pot", "Ben Goodrich", "Ryan Sepassi", "Lukasz Kaiser", "Noam Shazeer"]
venue = "International Conference on Learning Representations (ICLR 2018)"
year = 2018
arxiv = "1801.10198"
doi = ""       # VERIFY: ICLR papers are hosted on OpenReview without a formal DOI; left blank rather than guess.
url = ""

[viz]
bespoke = "attention-explorer"
[viz.params]
text = "To be or not to be"

[[cards]]
id = "name-called-self-attention"
type = "name"
front = "Why is this called *self*-attention?"
back = "Queries and keys come from the same sequence — not a separate one."

[[cards]]
id = "shape-causalselfattention-takes-x-b"
type = "shape"
front = "CausalSelfAttention takes x: (B, T, C). What shape does it return?"
back = "(B, T, C) — the same shape it took in."

[[cards]]
id = "why-run-several-heads-instead"
type = "why"
front = "Why run several heads instead of one attention over the full width?"
back = "So different heads can specialize instead of averaging every relation together."

[[explainers]]
title = "The Illustrated Transformer (The Beast With Many Heads)"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-transformer/#the-beast-with-many-heads"
kind = "article"
note = "Two heads on 'it' attend to different words; shows heads concatenated then projected."

[[explainers]]
title = "Attention in transformers, step-by-step | Deep Learning Chapter 6 (Multiple heads)"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=eMlx5fFNoYc&t=1159s"
kind = "video"
note = "Many heads in parallel, each with its own pattern, summed into one update."

[[explainers]]
title = "The Illustrated GPT-2 (Splitting into attention heads)"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-gpt2/#gpt-2-self-attention-15--splitting-into-attention-heads"
kind = "article"
note = "Shows GPT-2's long q, k, v vectors reshaped into head slices, then merged back."
+++

## In one sentence
Runs several small attentions side by side, each on its own slice of the query, key and value, then mixes their outputs into one.

## Picture it
Like several people reading the same paragraph, each looking for something different — one tracks the previous word, another a name mentioned earlier — then pooling notes. Breaks down where: no head is told what to look for; it just falls out of training.

## How it works
Each token's query, key and value (`C` numbers each) are cut into `nh` (number of heads) equal slices of `hs = C / nh` (head size). Each slice is a head, running its own masked attention, all at once. The heads' outputs are placed side by side again, and one more linear layer, `c_proj` (output projection), mixes them. Input and output are both `(B, T, C)`; the next page shows why that matters.

```python
q = q.view(B, T, nh, hs).transpose(1, 2)          # (B, T, C) -> (B, nh, T, hs): split into heads
y = y.transpose(1, 2).contiguous().view(B, T, C)  # merge heads back: (B, nh, T, hs) -> (B, T, C)
y = self.c_proj(y)                                # (B, T, C): mix the heads together
```

## Worked example
A token's query q = [1, 2, 3, 4] (C = 4) splits into 2 heads of size 2: head 0 gets [1, 2], head 1 gets [3, 4].
Keys and values split the same way; each head runs attention on its own 2 numbers.
Joining the pieces side by side gives [1, 2, 3, 4] again; the heads' outputs are joined the same way, then `c_proj` mixes them.
```python check
x = torch.tensor([1.0, 2.0, 3.0, 4.0])
heads = x.view(2, 2)
assert heads.tolist() == [[1.0, 2.0], [3.0, 4.0]]
merged = heads.reshape(4)
assert torch.equal(merged, x)
```

## The name
- **self**: queries and keys come from the same input, not a separate one.
- **head**: one of several parallel attentions, unrelated to `lm_head` (the output layer).
- **decoder-only**: GPT keeps just the writing half of the 2017 Transformer, which also had an encoder.

## Try it
```python
B, T, C, nh = 1, 4, 8, 2
x = torch.randn(B, T, C)
q_proj, k_proj = nn.Linear(C, C), nn.Linear(C, C)
q = q_proj(x).view(B, T, nh, C // nh).transpose(1, 2)  # (B, nh, T, hs)
k = k_proj(x).view(B, T, nh, C // nh).transpose(1, 2)
scores = q @ k.transpose(-2, -1) / (C // nh) ** 0.5
print("scores shape (B, nh, T, T):", tuple(scores.shape))
print("head 0 row 0:", scores[0, 0, 0].tolist())
print("head 1 row 0:", scores[0, 1, 0].tolist())
```

## Break it
- Set `nh = 1`: one head over all 8 numbers. Predict the scores shape, and what is lost.
- Remove the `/ (C // nh) ** 0.5` scaling — why do scores get more extreme as the head size grows?

## Exercises
### causal-attention-full
Implement single-head causal self-attention end to end: scale, mask, softmax, weight. `q`, `k`, `v` all have shape `(B, T, hs)`.

```python
def causal_attention(q, k, v):
    ...  # (B, T, hs) x 3 -> (B, T, hs); position t may only attend to positions <= t
```
```python solution
import math

def causal_attention(q, k, v):
    B, T, hs = q.size()
    scores = q @ k.transpose(-2, -1) / math.sqrt(hs)   # (B, T, T)
    mask = torch.tril(torch.ones(T, T))
    scores = scores.masked_fill(mask == 0, float("-inf"))
    att = F.softmax(scores, dim=-1)
    return att @ v                                      # (B, T, hs)
```
```python test
# q and k are identical across positions, so every allowed pair scores the
# same -- softmax spreads weight evenly over exactly the allowed positions.
q = torch.tensor([[[1.0, 0.0], [1.0, 0.0], [1.0, 0.0]]])
k = q
v = torch.tensor([[[1.0, 0.0], [0.0, 1.0], [0.0, 0.0]]])
out = causal_attention(q, k, v)
expected = torch.tensor([[[1.0, 0.0], [0.5, 0.5], [1 / 3, 1 / 3]]])
assert torch.allclose(out, expected, atol=1e-4)

# Edge case: a single position can only attend to itself.
q1 = torch.tensor([[[2.0, -1.0]]])
out1 = causal_attention(q1, q1, torch.tensor([[[7.0, 3.0]]]))
assert torch.allclose(out1, torch.tensor([[[7.0, 3.0]]]), atol=1e-4)
```
