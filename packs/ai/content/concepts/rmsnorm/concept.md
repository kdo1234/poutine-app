+++
slug = "rmsnorm"
review = "draft"
name = "LayerNorm with the re-centering step removed, and no bias: divide each token vector by its root-mean-square (instead of its standard deviation around the mean), then rescale per channel with a learned weight. One reduction instead of two, one learnable parameter (`weight`) instead of two (`weight` and `bias`) — and it trains about as well, at less compute. This is what replaces LayerNorm in modern models."
roots = "LayerNorm (Ba, Kiros, and Hinton, 2016) is the direct predecessor. RMSNorm asks which of LayerNorm's two steps — re-centering (subtract the mean) or re-scaling (divide by a spread measure) — actually does the work, and finds it's mostly the re-scaling."
code = ["rmsnorm"]

[paper]
title = "Root Mean Square Layer Normalization"
authors = ["Biao Zhang", "Rico Sennrich"]
venue = "Advances in Neural Information Processing Systems 32 (NeurIPS 2019)"
year = 2019
arxiv = "1910.07467"
doi = ""       # VERIFY: no DOI confirmed; citing the arXiv/NeurIPS proceedings version.
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "before RMSNorm", x = [0, 1, 2, 3, 4, 5, 6, 7], y = [2, -1, 1, 3, -2, 1, -1, 3] },
  { label = "after RMSNorm", x = [0, 1, 2, 3, 4, 5, 6, 7], y = [1.033, -0.516, 0.516, 1.549, -1.033, 0.516, -0.516, 1.549] },
]

[[cards]]
type = "fact"
front = "Who introduced RMSNorm, and when?"
back = "Biao Zhang and Rico Sennrich, in 2019."

[[cards]]
type = "name"
front = "Why \"RMS\" (root-mean-square) norm — what does it drop compared to LayerNorm's name?"
back = "LayerNorm normalizes by the vector's own mean *and* standard deviation (subtract the mean, divide by the spread around it). RMSNorm skips the \"subtract the mean\" step entirely and divides by the root-mean-square of the raw values instead — no re-centering, just re-scaling."

[[cards]]
type = "formula"
front = "For a token vector x with C channels and learnable per-channel weight γ (no bias): RMSNorm(x)_i = ▢"
back = "$\\gamma_i \\cdot \\dfrac{x_i}{\\sqrt{\\frac{1}{C}\\sum_j x_j^2 + \\epsilon}}$ — divide by the root-mean-square of x, then scale by weight. No mean subtraction, no bias term anywhere."

[[cards]]
type = "shape"
front = "LayerNorm has two learnable parameters, `weight` and `bias`, each shape (C,). What does RMSNorm have?"
back = "Only `weight`, shape (C,) — no `bias` parameter at all. RMSNorm's output is still shape (B, T, C), unchanged from the input, exactly like LayerNorm's."

[[cards]]
type = "predict"
front = "LayerNorm's output always has mean exactly 0 across its channels. Does RMSNorm's output have that same guarantee?"
back = "No. RMSNorm only forces the *mean of the squares* to be about 1 — it never subtracts the mean, so the output vector can have any mean at all, including one far from 0. That's the actual trade made by dropping the re-centering step."

[[cards]]
type = "code"
front = "Implement `rms_norm(x, weight, eps=1e-5)`, normalizing over the last dim."
exercise = "rms-norm"
back = "Mean of the squared values over the last dim (`keepdim=True`), take its square root plus `eps`, divide `x` by that, then scale by `weight` — no mean subtraction anywhere."
+++

## Explain

RMSNorm — root mean square normalization — keeps only half of what LayerNorm does. LayerNorm keeps a token vector's scale in check with two reductions: subtract the mean (re-center to 0), then divide by the standard deviation (re-scale to variance 1). RMSNorm skips computing the mean altogether and divides `x` directly by its root-mean-square — the square root of the average of `x`'s own squared values, `sqrt(mean(x**2) + eps)`. The result isn't forced to have mean 0 the way LayerNorm's is; it's only forced to have a squared magnitude close to 1. A single learnable `weight` per channel then rescales the result, exactly as LayerNorm's `weight` does — but there's no `bias` at all, since there's no shift left to undo.

RMSNorm is a straight drop-in for LayerNorm everywhere GPT-2 uses it: the two norms wrapped around each transformer block's attention and MLP sub-layers (`ln_1`, `ln_2`), and the final norm before the output head (`ln_f`). Nothing about *where* normalization sits in the network changes — still one norm right before attention, one right before the MLP, one at the very end, all inside the same pre-norm residual structure. Only the formula inside each norm changes.

Why bother removing half of a working computation? Two reasons, both about cost rather than accuracy: one reduction (mean of squares) instead of two (mean, then variance around it) is measurably cheaper to compute, and dropping `bias` removes a per-channel parameter from every norm in the network. Zhang and Sennrich's experiments found this barely moves a trained model's quality — the re-centering step LayerNorm performs turns out not to matter much — while making every forward and backward pass through a norm a little cheaper. That trade is exactly why RMSNorm, not LayerNorm, is the normalization used throughout the Llama family and most other current large language models.

## Math

**Definition.** For a token vector $x \in \mathbb{R}^C$, a learnable per-channel weight $\gamma \in \mathbb{R}^C$, and a small constant $\epsilon$:

$$\mathrm{rms}(x) = \sqrt{\frac{1}{C}\sum_{i=1}^C x_i^2 + \epsilon} \qquad \mathrm{RMSNorm}(x)_i = \gamma_i \cdot \frac{x_i}{\mathrm{rms}(x)}$$

**How this relates to LayerNorm.** LayerNorm's variance is $\sigma^2 = \frac{1}{C}\sum_i (x_i - \mu)^2$, which expands to $\frac{1}{C}\sum_i x_i^2 - \mu^2$ (the mean of the squares, minus the square of the mean). RMSNorm's normalizer uses $\frac{1}{C}\sum_i x_i^2$ directly — the *same* mean-of-squares term, but without subtracting $\mu^2$. When $\mu = 0$ exactly, the two formulas coincide; whenever $\mu \ne 0$, RMSNorm's denominator is larger (it hasn't removed the $\mu^2$ contribution), so RMSNorm shrinks $x$ a bit more than LayerNorm would.

**Shapes.** For a batch $x \in \mathbb{R}^{B\times T \times C}$, the mean of squares is computed per token over the last axis only, with `keepdim=True`: shape $(B, T, 1)$, broadcasting back against $(B, T, C)$ exactly as LayerNorm's mean and variance did. $\gamma$ has shape $(C,)$, broadcasting over the leading $(B, T)$ axes. The output shape is unchanged: $(B, T, C)$.

## Try it

```python
# Same vector through both norms: RMSNorm skips the re-centering step LayerNorm does.
import modern_swaps as swaps
import gpt2_reference as ref
rms, ln = swaps.RMSNorm(4), ref.LayerNorm(4)
for x in ([1.0, 2.0, 3.0, 6.0], [1.0, 2.0, 3.0, 4.0]):   # first has a big mean; second is closer to 0
    xt = torch.tensor([[x]])
    print(f"x={x}")
    print("  RMSNorm  ", [round(v, 4) for v in rms(xt).view(4).tolist()])
    print("  LayerNorm", [round(v, 4) for v in ln(xt).view(4).tolist()])
```

## Exercises

### rms-norm
Implement `rms_norm(x, weight, eps=1e-5)`: normalize `x` over its last dim by its root-mean-square, then scale by `weight`. No mean subtraction, no bias.

```python
def rms_norm(x, weight, eps=1e-5):
    ...  # your code
```
```python solution
def rms_norm(x, weight, eps=1e-5):
    ms = (x * x).mean(dim=-1, keepdim=True)
    return x / torch.sqrt(ms + eps) * weight
```
```python test
x = torch.tensor([[2.0, -1.0, 1.0, 3.0, -2.0, 1.0, -1.0, 3.0]])
weight = torch.ones(8)
out = rms_norm(x, weight)
expected = torch.tensor([[1.033, -0.516, 0.516, 1.549, -1.033, 0.516, -0.516, 1.549]])
assert torch.allclose(out, expected, atol=1e-3)

# The mean of the SQUARES of the output is ~1 -- that's what RMSNorm fixes.
assert torch.allclose((out * out).mean(dim=-1), torch.ones(1), atol=1e-3)

# Edge case: an all-zero vector must not divide by zero -- eps keeps this finite.
x2 = torch.zeros(1, 4)
out2 = rms_norm(x2, torch.ones(4))
assert torch.allclose(out2, torch.zeros(1, 4), atol=1e-3)
assert not torch.isnan(out2).any()
```
