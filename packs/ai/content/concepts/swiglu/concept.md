+++
slug = "swiglu"
review = "draft"
name = "A gated MLP: two parallel linear projections of the input — one passed through SiLU and multiplied elementwise into the other — then projected back down. Three matrices and one elementwise gate, in place of GPT-2's MLP block's two matrices and one GELU. \"Swi\" names the gate (SiLU, also called Swish); \"GLU\" (Gated Linear Unit) names the multiply-two-projections-together pattern. This is what replaces GPT-2's MLP block's inner computation in modern models."
roots = "Gated Linear Units for sequence models go back to Dauphin, Fan, Auli, and Grangier (2016), who gate one projection with a sigmoid. Shazeer (2020) tries swapping in other gate nonlinearities inside a Transformer's feed-forward block — ReLU, GELU, SiLU/Swish, and more — and the SiLU-gated variant is the one he names SwiGLU."
code = ["swiglu"]

[paper]
title = "GLU Variants Improve Transformer"
authors = ["Noam Shazeer"]
venue = "arXiv"
year = 2020
arxiv = "2002.05202"
doi = ""
url = ""

[viz]
primitive = "shape"
[viz.params]
op = "matmul"
[[viz.params.tensors]]
name = "x"
shape = ["B", "T", "C"]
dims = ["B", "T", "C"]
[[viz.params.tensors]]
name = "silu(w_gate(x)) * w_up(x)"
shape = ["B", "T", "H"]
dims = ["B", "T", "H"]
[[viz.params.tensors]]
name = "c_proj(...)"
shape = ["B", "T", "C"]
dims = ["B", "T", "C"]

[[cards]]
type = "fact"
front = "Who named this SiLU-gated variant \"SwiGLU\", and when? Where does the underlying gated-multiply pattern (GLU) come from?"
back = "Noam Shazeer, in 2020, trying several gate nonlinearities inside a Transformer's feed-forward block. The gated-multiply pattern itself (GLU) is due to Dauphin et al., 2016."

[[cards]]
type = "name"
front = "\"SwiGLU\" splits into two pieces — what does each one name?"
back = "\"Swi\" is SiLU (also called Swish), the gate's nonlinearity: $\\mathrm{silu}(x) = x \\cdot \\sigma(x)$. \"GLU\" (Gated Linear Unit) is the pattern of multiplying one linear projection, passed through a gate, elementwise into a second, ungated linear projection."

[[cards]]
type = "formula"
front = "SwiGLU(x) = ▢ (in terms of three linear layers `w_gate`, `w_up`, `c_proj`, and `silu`)"
back = "$\\text{c\\_proj}\\big(\\mathrm{silu}(\\text{w\\_gate}(x)) \\odot \\text{w\\_up}(x)\\big)$ — gate one projection through SiLU, multiply it elementwise into the other, project back down."

[[cards]]
type = "shape"
front = "GPT-2's MLP block has 2 matrices at width 4C. SwiGLU has 3 matrices (`w_gate`, `w_up`, `c_proj`) at a narrower hidden width H ≈ (8/3)C. Why shrink H instead of keeping it at 4C?"
back = "To keep the total parameter count about the same: 2 matrices × 4C ≈ 8C \"matrix units\" of parameters, and 3 matrices × (8/3)C ≈ 8C too — the extra matrix is paid for by narrowing all three, not by growing the parameter budget."

[[cards]]
type = "order"
front = "Put one SwiGLU forward pass in order: (a) project x into w_up(x), (b) elementwise multiply the two, (c) apply silu to the gate projection, (d) project x into w_gate(x), (e) project the product back down with c_proj."
back = "(d) w_gate(x) and (a) w_up(x) run independently, in either order (or in parallel) → (c) silu(w_gate(x)) → (b) silu(w_gate(x)) * w_up(x) → (e) c_proj(...)."

[[cards]]
type = "code"
front = "Implement `silu(x)` and `swiglu_forward(x, w_gate, w_up, c_proj)`."
exercise = "swiglu-forward"
back = "`silu(x) = x * torch.sigmoid(x)`; `swiglu_forward` is `c_proj(silu(w_gate(x)) * w_up(x))` — gate, multiply, project."
+++

## Explain

GPT-2's MLP block is a strict widen-activate-narrow recipe: one matrix widens `C` to `4*C`, GELU applies elementwise, a second matrix narrows back to `C`. SwiGLU — a Swish gated linear unit — replaces that entire inner computation with a *gated* recipe instead: two matrices, `w_gate` and `w_up`, both project `x` from `C` up to the same hidden width `H` — independently, in parallel, not one after the other. One of the two, `w_gate(x)`, is passed through `silu` (a smooth activation you'll recognize as close cousin of GELU: `silu(x) = x * sigmoid(x)`, using the sigmoid function you already know). The result is then multiplied *elementwise* into the other projection, `w_up(x)`, and that product is projected back down to `C` by a third matrix, `c_proj`.

The multiply is the new idea: `silu(w_gate(x))` acts as a learned, per-channel "how much of this signal should pass through" gate on `w_up(x)` — values near 0 in the gate suppress the corresponding channel of `w_up(x)`, values near 1 let it through. GPT-2's GELU has no equivalent: it transforms one projection's own values, it never gates a *second* projection.

Three matrices cost more than two, so SwiGLU's hidden width `H` shrinks to keep parameter count roughly matched to the plain 4C MLP block: `H ≈ (8/3)C` (rounded to a multiple of 16 in practice), so that `3 * H ≈ 2 * 4C` — the extra matrix is paid for by making all three narrower, not by growing the total budget. Shazeer's 2020 experiments, trying several different gate nonlinearities in this exact position, found the SiLU-gated version among the best at matched compute — which is why SwiGLU, not a plain GELU MLP, is the feed-forward block used throughout the Llama family and most other current large language models.

Nothing about the MLP block's *role* changes: it's still the sub-layer that follows attention inside a transformer block, still wrapped in the same residual connection, still processing every token's vector independently with no mixing across positions. Only the computation inside that sub-layer is different.

## Math

**Definition.** For $x \in \mathbb{R}^C$ and weight matrices $W_g, W_u \in \mathbb{R}^{H \times C}$, $W_p \in \mathbb{R}^{C \times H}$ (all bias-free in modern models):

$$\mathrm{SwiGLU}(x) = W_p\Big(\mathrm{silu}(W_g x) \odot (W_u x)\Big) \in \mathbb{R}^{C}, \qquad \mathrm{silu}(z) = z \cdot \sigma(z)$$

where $\odot$ is elementwise multiplication and $\sigma$ is the sigmoid function.

**Matching parameter count.** GPT-2's MLP block has two matrices of combined size $C \times 4C + 4C \times C$, i.e. $8C^2$ parameters (ignoring biases). SwiGLU has three matrices of combined size $3 \times C \times H$. Setting $H = \tfrac{8}{3}C$ gives $3 \times C \times \tfrac{8}{3}C = 8C^2$ — the same parameter count, exactly. (`modern_swaps.py` rounds $H$ up to the nearest multiple of 16 for hardware efficiency, which only changes the count slightly.)

**Shapes, with batch and time dimensions.** For $x \in \mathbb{R}^{B \times T \times C}$: $W_g x$ and $W_u x$ each have shape $(B, T, H)$; `silu` is elementwise and leaves that shape unchanged; the elementwise product is $(B, T, H)$; $W_p$ projects the last axis back down, giving $(B, T, C)$ — the same shape the block started with, exactly what the residual connection around it requires.

## Try it

```python
# Compare parameter counts at matched channel width C.
import modern_swaps as swaps
import gpt2_reference as ref
for c in (32, 64, 128):
    gelu_params = sum(p.numel() for p in ref.MLP(ref.GPTConfig(n_embd=c)).parameters())
    swiglu_params = sum(p.numel() for p in swaps.SwiGLU(c).parameters())
    print(f"C={c:3d}: GELU MLP={gelu_params:6d} params   SwiGLU={swiglu_params:6d} params")
```

## Exercises

### swiglu-forward
Implement `silu(x)` and `swiglu_forward(x, w_gate, w_up, c_proj)`: gate `w_gate(x)` through `silu`, multiply it elementwise into `w_up(x)`, and project the result back down with `c_proj`.

```python
def silu(x):
    ...  # x * sigmoid(x)

def swiglu_forward(x, w_gate, w_up, c_proj):
    ...  # your code: c_proj(silu(w_gate(x)) * w_up(x))
```
```python solution
def silu(x):
    return x * torch.sigmoid(x)

def swiglu_forward(x, w_gate, w_up, c_proj):
    return c_proj(silu(w_gate(x)) * w_up(x))
```
```python test
import torch.nn as nn

torch.manual_seed(0)
C, H = 8, 6
w_gate = nn.Linear(C, H, bias=False)
w_up = nn.Linear(C, H, bias=False)
c_proj = nn.Linear(H, C, bias=False)

x = torch.randn(2, 3, C)  # (B=2, T=3, C=8)
out = swiglu_forward(x, w_gate, w_up, c_proj)

# Shape is preserved even though the hidden width H differs from GPT-2's 4C rule.
assert out.shape == (2, 3, C)

# Matches the manual computation of the same steps.
expected = c_proj(silu(w_gate(x)) * w_up(x))
assert torch.allclose(out, expected, atol=1e-6)

# Edge case: a single token (T=1) still works.
x1 = torch.randn(1, 1, C)
out1 = swiglu_forward(x1, w_gate, w_up, c_proj)
assert out1.shape == (1, 1, C)
```
