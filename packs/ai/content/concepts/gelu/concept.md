+++
slug = "gelu"
review = "draft"
name = "Gaussian Error Linear Unit: GELU(x) = x times the probability that a standard normal random variable falls below x. Instead of a hard cutoff at 0 like a step function, it gates x by a smooth, probabilistic weight — near 1 for large positive x, near 0 for large negative x, and something in between close to 0. GPT-2 uses a fast tanh-based approximation to this exact formula."
roots = "The formula compares naturally to ReLU (x if x > 0, else 0), which gates x by a hard 0-or-1 decision instead of a smooth probability. Replacing that hard cutoff with the normal distribution's CDF is exactly what makes GELU's curve smooth everywhere, including right at 0."
code = ["gelu"]

[paper]
title = "Gaussian Error Linear Units (GELUs)"
authors = ["Dan Hendrycks", "Kevin Gimpel"]
venue = "arXiv"
year = 2016
arxiv = "1606.08415"
doi = ""       # VERIFY: no DOI confirmed; released as an arXiv preprint.
url = ""

[viz]
primitive = "line"
[viz.params]
fn = "gelu"
xRange = [-5, 5]

[[cards]]
type = "fact"
front = "Who introduced GELU, and when?"
back = "Dan Hendrycks and Kevin Gimpel, in 2016."

[[cards]]
type = "name"
front = "Why \"Gaussian Error\" Linear Unit?"
back = "It gates x by $\\Phi(x)$, the cumulative distribution function of the standard normal (Gaussian) distribution — the probability that a standard normal sample falls below x. $\\Phi$ is defined in terms of the Gauss error function, erf, which is where the \"error\" in the name comes from."

[[cards]]
type = "formula"
front = "GELU(x) = ▢ (exact definition, in terms of the standard normal CDF $\\Phi$)"
back = "$x \\cdot \\Phi(x)$ — x scaled by the probability that a standard normal random variable is less than x."

[[cards]]
type = "shape"
front = "Inside the MLP block (coming up next), GELU is applied to a tensor of shape (B, T, 4C) — the widened hidden layer. What shape comes out?"
back = "(B, T, 4C) — unchanged. GELU, like every activation function, is applied elementwise: it never reduces or reshapes a tensor, only transforms its values."

[[cards]]
type = "order"
front = "In `gelu`'s formula, `0.5 * x * (1.0 + torch.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))`, which happens first: computing `x ** 3`, or applying `torch.tanh`?"
back = "`x ** 3` first — it's needed to build tanh's argument. Order: cube x → scale and combine with x inside the parentheses → apply tanh → combine with the leading `0.5 * x * (1.0 + ...)`."

[[cards]]
type = "code"
front = "Implement `gelu(x)` using GPT-2's tanh approximation (the exact formula in the reference code)."
exercise = "gelu-tanh"
back = "`0.5 * x * (1.0 + torch.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))` — a fast numerical fit to `x * Phi(x)` that avoids computing the normal CDF directly."
+++

## Explain

GELU's exact definition is $x \cdot \Phi(x)$, where $\Phi$ is the cumulative distribution function of the standard normal distribution you just met: $\Phi(x)$ is the probability that a standard-normal random sample lands below $x$. Read it as a smooth gate: for large positive $x$, $\Phi(x)$ is close to 1, so GELU passes $x$ through almost unchanged. For large negative $x$, $\Phi(x)$ is close to 0, so GELU crushes it toward 0. Near $x = 0$, $\Phi(x) \approx 0.5$, so the gate is roughly "half open" — and because $\Phi$ is smooth everywhere (unlike a hard 0/1 cutoff), GELU's curve has no sharp corner at 0.

That smoothness is also what makes GELU dip slightly negative for small negative $x$ — a property a hard cutoff can't have, since it's stuck at exactly 0. You can see the curve's shape in the viz above: it looks close to a straight line for large $|x|$, but curves smoothly through a small negative bump before flattening near 0 for negative inputs.

Computing $\Phi$ exactly requires the Gauss error function (erf), which is comparatively expensive. GPT-2 instead uses the fast, close numerical fit that gives GELU its name recognition in code:

```
GELU(x) ≈ 0.5 · x · (1 + tanh(√(2/π) · (x + 0.044715 x³)))
```

`tanh` (hyperbolic tangent) is a smooth S-shaped function ranging from $-1$ to $1$; feeding it a scaled, cubic-adjusted version of $x$ and rescaling the result is what reproduces $\Phi$'s shape closely enough that the difference from the exact formula is negligible in practice. This is the version implemented in the reference code, and the one your exercise below reproduces exactly.

Like every activation function, GELU is applied elementwise — a tensor's shape never changes, only its values. You'll see it plugged into the network in the very next concept: sandwiched between the two linear layers of the feed-forward block, right after the hidden vector gets widened to four times its usual size.

## Math

**Exact definition.** With $\varphi$ the standard normal density (previous concept) and $\Phi$ its cumulative distribution function:

$$\Phi(x) = \int_{-\infty}^{x} \varphi(t)\, dt, \qquad \mathrm{GELU}(x) = x \cdot \Phi(x)$$

**Limits.** As $x \to +\infty$, $\Phi(x) \to 1$, so $\mathrm{GELU}(x) \to x$ — GELU behaves like the identity for large positive inputs, the same asymptotic behavior as ReLU. As $x \to -\infty$, $\Phi(x) \to 0$, so $\mathrm{GELU}(x) \to 0$ — also matching ReLU's asymptotic behavior. The two functions differ mainly in the middle: unlike ReLU's sharp corner and flat-zero for all negative $x$, GELU is smooth everywhere and takes small negative values for some negative $x$, since $x \cdot \Phi(x)$ can be negative when $x < 0$ and $\Phi(x) \in (0, 1)$.

**The tanh approximation actually implemented:**

$$\mathrm{GELU}(x) \approx \tfrac{1}{2} x \left(1 + \tanh\!\left(\sqrt{\tfrac{2}{\pi}} \left(x + 0.044715\, x^3\right)\right)\right)$$

This avoids computing $\Phi$ (which needs the error function, `erf`) and instead uses `tanh`, built entirely from elementary operations. The constant $0.044715$ and the $x^3$ term are a fitted correction that makes the approximation track $x \cdot \Phi(x)$ closely across the whole range, not just near 0.

**Shape.** GELU acts entrywise: for $x \in \mathbb{R}^{B \times T \times C}$, $\mathrm{GELU}(x)$ has the identical shape $(B, T, C)$ — no reduction, no reshaping, just one number transformed into another, independently, per entry.

## Try it

```python
import gpt2_reference as ref
xs = torch.linspace(-3, 3, 7)
g = ref.gelu(xs)
r = torch.relu(xs)
for x, gv, rv in zip(xs.tolist(), g.tolist(), r.tolist()):
    print(f"x={x:+.2f}  gelu={gv:+.4f}  relu={rv:+.4f}")
print("gelu dips below 0 for small negative x (relu never does):", (g < 0).any().item())
```

## Exercises

### gelu-tanh
Implement GELU using GPT-2's tanh approximation, matching the reference model's formula exactly.

```python
def gelu(x):
    ...  # your code: the tanh approximation to GELU
```
```python solution
import math

def gelu(x):
    return 0.5 * x * (1.0 + torch.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))
```
```python test
# GELU(0) == 0 exactly.
assert torch.allclose(gelu(torch.tensor(0.0)), torch.tensor(0.0), atol=1e-6)

# Matches known reference values.
assert torch.allclose(gelu(torch.tensor(1.0)), torch.tensor(0.8412), atol=1e-3)

# For large |x|, GELU behaves like ReLU: identity for positive, ~0 for negative.
assert torch.allclose(gelu(torch.tensor(10.0)), torch.tensor(10.0), atol=1e-3)
assert torch.allclose(gelu(torch.tensor(-10.0)), torch.tensor(0.0), atol=1e-3)

# Edge case: small negative inputs dip slightly negative, unlike ReLU's flat 0.
dip = gelu(torch.tensor(-1.0))
assert dip.item() < 0.0
assert torch.allclose(dip, torch.tensor(-0.1588), atol=1e-3)
```
