+++
id = "attention-head"
phase = 1
title = "One causal attention head"
pages = ["dot-product", "softmax", "scaled-dot-product-attention", "causal-mask", "causal-self-attention"]
hints = [
  "Make queries, keys and values first: `x @ Wq`, `x @ Wk`, `x @ Wv`, each (T, H).",
  "Scores are every query dotted with every key, divided by √H. Then set scores for later tokens to −∞ before softmax.",
  "`torch.tril(torch.ones(T, T))` is 1 where a token may look. Softmax each row, then multiply by the values.",
]
+++

From memory, write `attention_head(x, Wq, Wk, Wv)`: one causal self-attention head. `x` holds T token vectors, shape (T, C); each weight matrix is (C, H). Return (T, H): for every token, the attention-weighted average of the values of itself and the tokens before it.

```python
def attention_head(x, Wq, Wk, Wv):
    # x: (T, C), Wq / Wk / Wv: (C, H). Return (T, H).
    pass
```
```python solution
def attention_head(x, Wq, Wk, Wv):
    q, k, v = x @ Wq, x @ Wk, x @ Wv
    T, H = q.shape
    scores = q @ k.transpose(0, 1) / H ** 0.5
    allowed = torch.tril(torch.ones(T, T))
    scores = scores.masked_fill(allowed == 0, float("-inf"))
    weights = torch.softmax(scores, dim=-1)
    return weights @ v
```
```python test
import math
torch.manual_seed(0)
T, C, H = 4, 3, 2
x, Wq, Wk, Wv = torch.randn(T, C), torch.randn(C, H), torch.randn(C, H), torch.randn(C, H)
out = attention_head(x, Wq, Wk, Wv)
assert out is not None and tuple(out.shape) == (T, H), "the result should be (T, H)"
q, k, v = (x @ Wq).tolist(), (x @ Wk).tolist(), (x @ Wv).tolist()
for t in range(T):
    s = [sum(q[t][h] * k[j][h] for h in range(H)) / math.sqrt(H) for j in range(t + 1)]
    e = [math.exp(a - max(s)) for a in s]
    want = [sum(e[j] / sum(e) * v[j][h] for j in range(t + 1)) for h in range(H)]
    got = out[t].tolist()
    assert all(abs(g - w) < 1e-4 for g, w in zip(got, want)), f"row {t} is wrong: {got} vs {want}"
x2 = x.clone()
x2[3] = x2[3] + 5.0
assert torch.allclose(attention_head(x2, Wq, Wk, Wv)[:3], out[:3], atol=1e-5), "earlier tokens must not see later ones"
```
