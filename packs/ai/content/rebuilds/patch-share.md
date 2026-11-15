+++
id = "patch-share"
phase = 7
title = "Causal tracing by patching"
pages = ["circuit-tracing"]
hints = [
  "Run the clean input once to get its layer-1 activations, and each input once for its p(answer).",
  "For each position t, run the corrupted input with `patch=(t, clean activation at t)`.",
  "Share restored = (patched p − corrupted p) ÷ (clean p − corrupted p).",
]
+++

From memory, write `patch_shares(X, bad, W1, attn, W, answer=0)`. `X` is the clean input, `bad` a corrupted copy. `ip.run(X, W1, attn, W, patch=None)` returns `(layer-1 activations, probabilities)`. For each position, patch that position's clean activation into the corrupted run and return the share of the answer's lost probability it brings back: 1 all, 0 none.

```python
import interpretability as ip

def patch_shares(X, bad, W1, attn, W, answer=0):
    # Return one share per position, as a list of floats.
    pass
```
```python solution
import interpretability as ip

def patch_shares(X, bad, W1, attn, W, answer=0):
    a_clean, p_clean = ip.run(X, W1, attn, W)
    _, p_bad = ip.run(bad, W1, attn, W)
    lost = p_clean[answer].item() - p_bad[answer].item()
    shares = []
    for t in range(X.shape[0]):
        _, p = ip.run(bad, W1, attn, W, patch=(t, a_clean[t]))
        shares.append((p[answer].item() - p_bad[answer].item()) / lost)
    return shares
```
```python test
import interpretability as ip
X, W1, attn, W = ip.tracing_toy()           # "the cat sat on the"; the last "the" attends to "cat"
bad = ip.corrupt(X, 1)                      # noise on "cat"
got = patch_shares(X, bad, W1, attn, W)
assert got is not None, "return one share per position"
got = [round(v, 4) for v in got]
assert got == [0.0, 1.0, 0.0, 0.0, 0.0], f"patching cat restores all of p(mat), sat none; got {got}"
# Noise on "cat" and "sat", attention split between them: each patch brings back part of it.
bad2 = ip.corrupt(bad, 2, noise=(-1.0, 0.0))
spread = torch.tensor([0.0, 0.5, 0.5, 0.0, 0.0])
got = [round(v, 4) for v in patch_shares(X, bad2, W1, spread, W)]
assert got == [0.0, 0.7727, 0.1646, 0.0, 0.0], \
    f"patch the CLEAN activation into the CORRUPTED run, and divide by the probability lost; got {got}"
got = [round(v, 4) for v in patch_shares(X, bad2, W1, spread, W, answer=1)]
assert got == [0.0, 0.7765, 0.1684, 0.0, 0.0], f"measure the `answer` you are given; got {got}"
```
