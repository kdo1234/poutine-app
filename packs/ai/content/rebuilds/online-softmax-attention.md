+++
id = "online-softmax-attention"
phase = 7
title = "Attention one tile at a time"
pages = ["flash-attention"]
hints = [
  "Per query keep three things: the running max m (start at −inf), the running sum s and the running output o (start at 0).",
  "For each tile: new max = max(m, the tile's max score). Multiply s and o by exp(old max − new max) before adding the tile.",
  "Add exp(score − new max) to s, and exp(score − new max) @ values to o. Divide o by s only at the end.",
]
+++

From memory, write `flash_attention(q, k, v, tile)`: exact softmax attention that reads the keys `tile` at a time and never builds the whole score table. `q` is (Tq, d), `k` is (T, d), `v` is (T, dv); scores are `q @ k.T / √d`. Return (Tq, dv), the same as ordinary attention.

```python
def flash_attention(q, k, v, tile):
    # q: (Tq, d), k: (T, d), v: (T, dv). Return (Tq, dv).
    pass
```
```python solution
def flash_attention(q, k, v, tile):
    d = q.shape[-1]
    m = torch.full((q.shape[0], 1), float("-inf"))
    s = torch.zeros(q.shape[0], 1)
    o = torch.zeros(q.shape[0], v.shape[-1])
    for start in range(0, k.shape[0], tile):
        scores = q @ k[start:start + tile].T / d ** 0.5
        new_m = torch.maximum(m, scores.max(dim=-1, keepdim=True).values)
        scale, w = torch.exp(m - new_m), torch.exp(scores - new_m)
        s = s * scale + w.sum(dim=-1, keepdim=True)
        o = o * scale + w @ v[start:start + tile]
        m = new_m
    return o / s
```
```python test
torch.manual_seed(0)
q, k, v = torch.randn(3, 4), torch.randn(7, 4), torch.randn(7, 2)
want = torch.softmax(q @ k.T / 2.0, dim=-1) @ v
for tile in (1, 2, 3, 7):
    got = flash_attention(q, k, v, tile)
    assert got is not None and tuple(got.shape) == (3, 2), "return (Tq, dv)"
    assert torch.allclose(got, want, atol=1e-5), f"tile={tile}: must equal ordinary attention (rescale the sum AND the output when the max grows)"
big = flash_attention(q * 100, k, v, 2)
assert not torch.isnan(big).any(), "subtract the running max before exp, or large scores overflow"
assert torch.allclose(big, torch.softmax(q * 100 @ k.T / 2.0, dim=-1) @ v, atol=1e-4)
# The running example: scores moon 0.1, rug 1, mat 2 → 0.10, 0.24, 0.66.
qk = torch.tensor([[1.0]])
out = flash_attention(qk, torch.tensor([[0.1], [1.0], [2.0]]), torch.eye(3), 2)
assert [round(x, 2) for x in out[0].tolist()] == [0.1, 0.24, 0.66], f"got {out[0].tolist()}"
```
