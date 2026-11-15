+++
slug = "activation-function"
review = "draft"
name = "A function applied elementwise after a linear layer, chosen specifically for being nonlinear. Without one, stacking any number of linear layers is mathematically identical to a single linear layer — the nonlinearity is what lets depth add any extra power at all. \"Activation\" comes from the original biological metaphor: how strongly a unit fires, given its input."
roots = "McCulloch and Pitts's 1943 model used a hard threshold: a unit either fires (outputs 1) or doesn't (outputs 0), with no in-between. Modern networks replace that hard step with a smooth curve, which matters once you need to compute how a tiny change in the input changes the output — a hard step's flat, then vertical, then flat shape doesn't give you that."
code = ["activation-function"]

[paper]
title = "A Logical Calculus of the Ideas Immanent in Nervous Activity"
authors = ["Warren S. McCulloch", "Walter Pitts"]
venue = "Bulletin of Mathematical Biophysics, vol. 5"
year = 1943
arxiv = ""
doi = ""       # VERIFY: exact DOI for this 1943 paper not confirmed from a primary source.
url = ""

[viz]
primitive = "line"
[viz.params]
fn = "relu"
xRange = [-5, 5]

[[cards]]
type = "fact"
front = "Who proposed the first artificial neuron with a firing threshold — the ancestor of today's activation functions — and when?"
back = "Warren McCulloch and Walter Pitts, in 1943: a unit that outputs 1 if its input clears a threshold, 0 otherwise."

[[cards]]
type = "name"
front = "Why does a linear layer need a nonlinear function after it at all?"
back = "Two stacked linear layers collapse into one linear layer (see Math) — depth alone buys nothing without a nonlinearity in between. The activation function is what keeps stacking layers actually more expressive than a single one."

[[cards]]
type = "formula"
front = "Two linear layers with no nonlinearity between them: $y = W_2(W_1 x + b_1) + b_2$. Multiplying out, this equals a single linear layer $y = ▢$"
back = "$(W_2 W_1) x + (W_2 b_1 + b_2)$ — one weight matrix, one bias. No matter how many plain linear layers you stack, the whole thing is still just one affine map."

[[cards]]
type = "shape"
front = "An activation function is applied to a tensor of shape (B, T, C). What shape comes out?"
back = "(B, T, C) — unchanged. Every activation function you'll meet is applied elementwise: one output number per input number, so the shape never changes, only the values do."

[[cards]]
type = "predict"
front = "You build a 10-layer network out of nothing but `nn.Linear` layers, with no activation function anywhere between them. How does its expressiveness compare to a single `nn.Linear` layer?"
back = "Identical. However many linear layers you chain with nothing nonlinear between them, the composition is still just one affine map — 10 layers with no activations can represent exactly the same functions as 1."
+++

## Explain

A linear layer computes $Wx + b$: a fixed set of weighted sums. Chain two of them directly and you get $W_2(W_1x + b_1) + b_2$, which multiplies out to $(W_2W_1)x + (W_2b_1 + b_2)$ — algebraically, still just one weighted sum with a different matrix and a different bias. Stack ten linear layers with nothing else between them and the result is still exactly that: one affine map, no more expressive than a single layer, no matter how deep you go.

An **activation function** breaks that collapse. It's a fixed, nonlinear function applied to every entry of a tensor independently — one number in, one number out, no mixing across entries — inserted right after a linear layer's output. Because it's nonlinear, $W_2 \cdot g(W_1x + b_1) + b_2$ does *not* reduce to a single linear map for any choice of $g$: each added layer can genuinely represent something a shallower network couldn't. This is the entire reason "deep" networks are more capable than "wide-but-shallow" ones — depth only pays off because a nonlinearity sits between every pair of linear layers.

The reference model's code below shows GPT-2's specific activation function, GELU (Gaussian Error Linear Unit — its curve is built from the Gaussian's cumulative distribution function) — you'll take it apart formula and all in two concepts. For now, notice only what's true of *every* activation function, whatever its exact curve: it's applied elementwise (shape in equals shape out), and it's the only thing standing between "many linear layers" and "one linear layer in disguise."

The original idea is older and cruder than any curve you'll actually use: McCulloch and Pitts's 1943 artificial neuron just asked "did the input clear a threshold?" and answered with a hard 0 or 1 — a step function, not the smooth curves you'll see from here on. That switch from a hard step to something smooth turns out to matter for reasons you'll meet once you can compute how outputs change as inputs change, much later.

## Math

**Why linear layers alone collapse.** For weight matrices $W_1, W_2$ and biases $b_1, b_2$:

$$W_2(W_1x + b_1) + b_2 = (W_2 W_1)x + (W_2 b_1 + b_2) = W'x + b'$$

where $W' = W_2 W_1$ and $b' = W_2 b_1 + b_2$ are just another weight matrix and bias — the composition of two affine maps is itself an affine map. This holds for any number of stacked linear layers, by the same argument applied repeatedly.

**Why a nonlinearity breaks the collapse.** If $g$ is any nonlinear function, $W_2 \, g(W_1 x + b_1) + b_2$ cannot in general be rewritten as $W'x + b'$ for fixed $W', b'$ — $g$ mixes the input's entries in a way no single matrix multiply can undo. That's the entire mathematical justification for putting an activation function after every linear layer.

**Shape.** An activation function $g$ is applied elementwise: for $x \in \mathbb{R}^{B \times T \times C}$, $g(x)$ has the identical shape $(B, T, C)$ — same rule as `torch.exp`, applied entry-by-entry with no reduction and no mixing between entries.

## Try it

```python
torch.manual_seed(0)
layers = [nn.Linear(4, 4) for _ in range(5)]
def stack(x, use_activation):
    for lin in layers:
        x = torch.tanh(lin(x)) if use_activation else lin(x)
    return x
x1, x2 = torch.randn(1, 4), torch.randn(1, 4)
a, b = 0.3, 0.7
for use_activation in (False, True):
    lhs = stack(a * x1 + b * x2, use_activation)
    rhs = a * stack(x1, use_activation) + b * stack(x2, use_activation)
    print("use_activation =", use_activation, "-> 5 layers still behave like ONE linear map:", torch.allclose(lhs, rhs, atol=1e-4))
```
