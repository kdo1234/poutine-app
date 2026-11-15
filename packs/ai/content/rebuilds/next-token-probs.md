+++
id = "next-token-probs"
phase = 2
title = "Temperature and top-k"
pages = ["softmax", "categorical-sampling", "temperature"]
hints = [
  "Order: divide the scores by the temperature, remove all but the top k, then softmax.",
  "`torch.topk(scores, k).values[-1]` is the k-th highest score. Anything below it gets −∞.",
  "Softmax turns −∞ into exactly 0, and shares 1 among the scores that are left.",
]
+++

From memory, write `next_token_probs(logits, temperature=1.0, top_k=None)`. `logits` holds one score per vocabulary token, shape (V,). Apply the temperature, keep only the `top_k` highest scores when `top_k` is given, and return probabilities of shape (V,) that add up to 1.

```python
def next_token_probs(logits, temperature=1.0, top_k=None):
    # logits: (V,). Return (V,) probabilities.
    pass
```
```python solution
def next_token_probs(logits, temperature=1.0, top_k=None):
    scores = logits / temperature
    if top_k is not None:
        kth = torch.topk(scores, top_k).values[-1]
        scores = scores.masked_fill(scores < kth, float("-inf"))
    return torch.softmax(scores, dim=-1)
```
```python test
import math
logits = torch.tensor([2.0, 1.0, 0.1])        # mat, rug, moon
def close(p, want):
    assert p is not None and tuple(p.shape) == (3,), "return a (V,) tensor"
    assert all(abs(a - b) < 1e-3 for a, b in zip(p.tolist(), want)), f"{p.tolist()} vs {want}"
def soft(s):
    e = [math.exp(v) for v in s]
    return [v / sum(e) for v in e]
close(next_token_probs(logits), soft([2.0, 1.0, 0.1]))
close(next_token_probs(logits, temperature=0.5), soft([4.0, 2.0, 0.2]))
close(next_token_probs(logits, temperature=2.0), soft([1.0, 0.5, 0.05]))
close(next_token_probs(logits, top_k=2), soft([2.0, 1.0]) + [0.0])
close(next_token_probs(logits, top_k=1), [1.0, 0.0, 0.0])
close(next_token_probs(logits, temperature=0.5, top_k=2), soft([4.0, 2.0]) + [0.0])
```
