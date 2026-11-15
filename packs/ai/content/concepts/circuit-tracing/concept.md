+++
slug = "circuit-tracing"
tier = "core"
review = "checked"
code = ["circuit-tracing"]

why = "Knowing which activation actually carries \"mat\" lets you check, or even edit, what a model relies on."
key_points = ["Run a clean input and a corrupted one that loses the answer", "Copy one activation from the clean run into the corrupted run", "The share of the answer that returns measures that activation's effect"]

[pretest]
question = "Noise on \"cat\" makes the model stop saying \"mat\". How could you find which activation carried the cat?"
answer = "Copy activations back from the clean run, one at a time, and watch."

[mistake]
wrong = "A part that lights up strongly on an input must be what causes the answer."
right = "Strong isn't causal. Only copying it into a broken run, and seeing the answer return, shows it matters."

[paper]
title = "Locating and Editing Factual Associations in GPT"
authors = ["Kevin Meng", "David Bau", "Alex Andonian", "Yonatan Belinkov"]
venue = "NeurIPS 2022"
year = 2022
arxiv = "2202.05262"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["clean", "noise on \"cat\"", "noise, cat's layer 1 patched", "noise, sat's layer 1 patched"]
colLabels = ["mat", "rug", "moon"]
data = [
  [0.66, 0.24, 0.10],
  [0.21, 0.58, 0.21],
  [0.66, 0.24, 0.10],
  [0.21, 0.58, 0.21],
]
caption = "The toy's next-word probabilities after \"the cat sat on the\". Noise on \"cat\" loses \"mat\"; copying cat's clean layer-1 activation back restores all of it, while patching \"sat\" restores nothing."

[[cards]]
id = "predict-activation-identical-clean-corrupted"
type = "predict"
front = "An activation is identical in the clean and corrupted runs. What share does patching it restore?"
back = "0: copying in the same numbers changes nothing."

[[cards]]
id = "why-corrupt-input-all-instead"
type = "why"
front = "Why corrupt the input at all, instead of patching into the clean run?"
back = "The clean run already answers; only a broken run can show what restores it."

[[cards]]
id = "code-write-patch-scan-x"
type = "code"
front = "Write `patch_scan(X, bad, W1, attn, W)`: p(mat) after patching layer 1 at each position in turn."
exercise = "patch-scan"
back = "Take `a_clean` from one clean run; for each t, `ip.run(bad, ..., patch=(t, a_clean[t]))`."

[[explainers]]
title = "Locating and Editing Factual Associations in GPT"
by = "Meng, Bau, Andonian and Belinkov"
url = "https://rome.baulab.info/"
kind = "article"
note = "Project page with an animation of causal tracing: corrupt the subject, restore one state, watch the fact return."

[[explainers]]
title = "How to use and interpret activation patching"
by = "Stefan Heimersheim and Neel Nanda"
url = "https://arxiv.org/abs/2404.15255"
kind = "article"
note = "Practical guide: which runs to patch between, which metric to watch, and how results mislead."

[[explainers]]
title = "Tracing the thoughts of a large language model"
by = "Anthropic"
url = "https://www.anthropic.com/research/tracing-thoughts-language-model"
kind = "article"
note = "Attribution graphs on Claude, with experiments that switch features off to change its plans."
+++

## In one sentence
Causal tracing finds which activations produce an answer: break the input, copy one activation back from an unbroken run, and see if the answer returns.

## Picture it
Finding a blown fuse: swap in good fuses one at a time until the lights return. Breaks down where: an answer often comes back partly, from several places at once.

## How it works
Run the model three ways. Clean: "the cat sat on the" gives "mat". Corrupted: noise added to "cat", so "mat" gets unlikely. Patched: the corrupted run again, with one activation (one layer, one position) copied in from the clean run:

```python
a = torch.relu(X @ W1)          # layer 1, each position on its own
if patch is not None:
    a[patch[0]] = patch[1]      # copy one activation in from the clean run
h = X[-1] + attn @ a            # layer 2, last position: add what it attends to
```

The share of the lost probability that returns measures that activation's effect. Repeat at every layer and position for a map. In GPT, Meng et al. found facts carried by middle-layer MLP blocks at the subject's last token: "Tower" in "the Eiffel Tower is in". Anthropic's 2025 attribution graphs trace features like a sparse autoencoder's, showing which feed which.

## Worked example
lm_head rows: mat [1, 0], rug [0, 1], moon [0.05, 0]. The last "the" attends only to "cat"; layer 1 keeps each vector's first number, then ReLU.
Clean: "cat" [2, 0.5] → layer 1 [2, 0]; added to the last "the" [0, 1]: h = [2, 1] → mat 0.66.
Corrupted: [2, 0.5] + noise [−3, 0.2] = [−1, 0.7] → ReLU gives [0, 0]; h = [0, 1] → mat 1 ÷ (1 + e + 1) ≈ 0.21.
Patch cat's clean [2, 0] in: h = [2, 1], mat 0.66 again: (0.66 − 0.21) ÷ (0.66 − 0.21) = 100% back.
Patch "sat": the noise never touched it, so nothing changes: 0% back. The answer runs through "cat" at layer 1.

```python check
import math
import interpretability as ip
X, W1, attn, W = ip.tracing_toy()
a, p = ip.run(X, W1, attn, W)
assert a[1].tolist() == [2.0, 0.0] and [round(v, 2) for v in p.tolist()] == [0.66, 0.24, 0.1]
bad = ip.corrupt(X, 1)
a_bad, p_bad = ip.run(bad, W1, attn, W)
assert [round(v, 2) for v in bad[1].tolist()] == [-1.0, 0.7] and a_bad[1].tolist() == [0.0, 0.0]
assert round(1 / (2 + math.e), 2) == 0.21 and round(p_bad[0].item(), 2) == 0.21
assert [round(v, 6) for v in ip.trace(X, bad, W1, attn, W)] == [0.0, 1.0, 0.0, 0.0, 0.0]
```

## The name
- **causal tracing**: tracing what *causes* an output, not just what lights up.
- **activation patching**: pasting one activation from another run, like a patch on a tyre.

## Try it
```python
import interpretability as ip
X, W1, attn, W = ip.tracing_toy()              # "the cat sat on the" as 2-number vectors
bad = ip.corrupt(X, 1)                          # noise on "cat"
print("clean (mat, rug, moon):", ip.run(X, W1, attn, W)[1])
print("corrupted:", ip.run(bad, W1, attn, W)[1])
print("share back, patching each position:", ip.trace(X, bad, W1, attn, W))
a_clean, _ = ip.run(X, W1, attn, W)
print("half of cat's activation back:", ip.run(bad, W1, attn, W, patch=(1, 0.5 * a_clean[1]))[1])
# Change: weaker noise, ip.corrupt(X, 1, noise=(-1.0, 0.0)). Predict p(mat) when corrupted.
```

## Break it
- Corrupt "sat" instead of "cat" (`ip.corrupt(X, 2)`): predict what the corrupted run says, and why there is nothing to trace.

## Exercises
### patch-scan
Write `patch_scan(X, bad, W1, attn, W)`: for each position t, run the corrupted input `bad` with layer 1 at t patched from the clean run, and return the list of p(mat) (index 0), rounded to 2 places. Use `ip.run`.

```python
import interpretability as ip

def patch_scan(X, bad, W1, attn, W):
    ...
```
```python solution
import interpretability as ip

def patch_scan(X, bad, W1, attn, W):
    a_clean, _ = ip.run(X, W1, attn, W)            # the clean activations, once
    out = []
    for t in range(X.shape[0]):
        _, p = ip.run(bad, W1, attn, W, patch=(t, a_clean[t]))
        out.append(round(p[0].item(), 2))
    return out
```
```python test
import interpretability as ip
X, W1, attn, W = ip.tracing_toy()
bad = ip.corrupt(X, 1)
assert patch_scan(X, bad, W1, attn, W) is not None
assert patch_scan(X, bad, W1, attn, W) == [0.21, 0.66, 0.21, 0.21, 0.21], "only cat's activation brings mat back"
spread = torch.tensor([0.0, 0.5, 0.5, 0.0, 0.0])                # half on "cat", half on "sat"
got = patch_scan(X, bad, W1, spread, W)
assert got.index(max(got)) == 1 and got[2] == got[0], "patch the clean activation into the corrupted run"
assert patch_scan(X, X, W1, attn, W) == [0.66] * 5, "nothing corrupted: every patch keeps mat"
```
