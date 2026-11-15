+++
slug = "sigmoid"
review = "draft"
name = "\"Sigmoid\" means \"S-shaped\" (from the Greek letter sigma, σ): any smooth, monotonic curve whose graph looks like a stretched S. The logistic function $1/(1+e^{-x})$ is by far the most common sigmoid, so common that in deep learning \"sigmoid\" almost always means this one specific curve rather than the general shape. It squashes any real number into (0, 1) — flat near the extremes, steep through the middle."
code = ["sigmoid"]

[paper]
title = "Notice sur la loi que la population suit dans son accroissement"
authors = ["Pierre François Verhulst"]
venue = "Correspondance mathématique et physique, vol. 10, 1838"
year = 1838
arxiv = ""
doi = ""       # VERIFY: exact page range and any modern DOI for this 1838 journal article not confirmed from primary sources.
url = ""

[viz]
primitive = "line"
[viz.params]
fn = "sigmoid"
xRange = [-8, 8]

[[cards]]
type = "fact"
front = "Who introduced the logistic (sigmoid) curve, and when?"
back = "Pierre François Verhulst, in 1838, modeling population growth that levels off as it approaches a limit."

[[cards]]
type = "name"
front = "Why is it called \"sigmoid\"?"
back = "\"Sigmoid\" means S-shaped (from the Greek letter sigma). The logistic function's graph is a smooth S: flat near the extremes, steep in the middle. \"Sigmoid\" is the general shape; \"logistic function\" is this specific curve."

[[cards]]
type = "formula"
front = "sigmoid(x) = ▢"
back = "$\\dfrac{1}{1+e^{-x}}$"

[[cards]]
type = "formula"
front = "sigmoid(-x) = ▢, in terms of sigmoid(x)"
back = "$1 - \\mathrm{sigmoid}(x)$ — negating the input gives the complementary value."

[[cards]]
type = "predict"
front = "What does sigmoid(x) approach as x -> +∞ and as x -> -∞? What is sigmoid(0) exactly?"
back = "As x -> +∞, sigmoid(x) -> 1. As x -> -∞, sigmoid(x) -> 0. sigmoid(0) = 0.5 exactly (the curve's only fixed point under x -> -x)."

[[cards]]
type = "code"
front = "Implement `sigmoid` so it matches `torch.sigmoid`."
exercise = "sigmoid-fn"
back = "sigmoid(x) = 1 / (1 + e^{-x}), implemented directly with `torch.exp`. Unlike softmax, no shift-by-the-max trick is needed: the expression stays finite in both directions."
+++

## Explain

Sigmoid takes any real number and squashes it into the open interval (0, 1). You've already seen softmax turn a whole vector of scores into a distribution over several outcomes; sigmoid is the two-outcome special case of the same idea, applied whenever a question has exactly two possible answers — "is this the right token?", "is completion A better than completion B?" — rather than many.

The formula is $\mathrm{sigmoid}(x) = 1/(1+e^{-x})$. When $x$ is a large positive number, $e^{-x}$ is tiny, so the fraction is close to $1/(1+0) = 1$. When $x$ is very negative, $e^{-x}$ is huge, so the fraction is close to $1/\infty = 0$. In between, the curve passes smoothly through $(0, 0.5)$. That smoothness (versus a hard 0/1 step) is what makes sigmoid differentiable and usable inside a network trained by gradient descent — the same reason softmax replaced hard arg-max.

One convenient property: sigmoid never needs a numerical-stability trick the way softmax does. Softmax's $e^{z_i}$ terms can overflow before they're divided by anything, which is why you subtracted the row max first. Sigmoid's single $e^{-x}$ term is divided immediately, and whichever direction $x$ grows, the result heads cleanly toward 0 or 1 — no intermediate blow-up.

Sigmoid doesn't appear anywhere inside the GPT-2 forward pass you've built so far (attention uses softmax, over many key positions at once). It shows up starting in this phase of the course, where the network needs to answer yes/no-shaped questions about text rather than "which of these V tokens comes next." The next concept builds directly on it.

In the reference code, `sigmoid(x)` accepts a tensor of any shape and applies the formula elementwise — the output has exactly the same shape as the input, with every value mapped independently into (0, 1).

## Math

**Definition.** For any real $x$:

$$\sigma(x) = \frac{1}{1+e^{-x}}$$

**Range.** Since $e^{-x} > 0$ for every real $x$, the denominator $1+e^{-x}$ is always strictly greater than 1, so $0 < \sigma(x) < 1$ for every input — the output can get arbitrarily close to 0 or 1 but never reach them.

**Symmetry.** For any real $x$:

$$\sigma(-x) = \frac{1}{1+e^{x}} = \frac{e^{-x}}{e^{-x}(1+e^{x})} = \frac{e^{-x}}{e^{-x}+1} = 1 - \sigma(x)$$

(multiply numerator and denominator by $e^{-x}$ to get the third form). Negating the input gives the complementary value. Setting $x = -x$ in $\sigma(x) = 1-\sigma(-x)$ shows $\sigma(0) = 1 - \sigma(0)$, so $\sigma(0) = 0.5$ is the only point where this symmetry fixes the value.

**Two-outcome softmax.** For two scores $z_1, z_2$:

$$\mathrm{softmax}(z)_1 = \frac{e^{z_1}}{e^{z_1}+e^{z_2}} = \frac{1}{1+e^{-(z_1-z_2)}} = \sigma(z_1-z_2)$$

(divide numerator and denominator by $e^{z_1}$). Sigmoid is exactly softmax restricted to two options, applied to the *difference* of their scores — which is why it turns up naturally whenever there are only two things to compare.

**Derivative.** Writing $\sigma(x) = (1+e^{-x})^{-1}$ and applying the chain rule:

$$\sigma'(x) = -(1+e^{-x})^{-2}\cdot(-e^{-x}) = \frac{e^{-x}}{(1+e^{-x})^2} = \sigma(x)\cdot\frac{e^{-x}}{1+e^{-x}} = \sigma(x)\,(1-\sigma(x))$$

(the last step uses $\frac{e^{-x}}{1+e^{-x}} = 1-\sigma(x)$ from the symmetry identity). The derivative is largest, $1/4$, at $x=0$, and shrinks toward 0 as $|x|$ grows — the curve is steepest through the middle and flattest at the extremes, exactly where its graph looks flat.

**Shapes.** `sigmoid(x)` applies elementwise: for `x` of any shape, e.g. `(B,)` or `(B, T)`, the output has that same shape, with every entry independently mapped into $(0, 1)$.

## Try it

```python
import lab

xs = torch.linspace(-6, 6, 7)
sig = torch.sigmoid(xs)
lab.plot(sig, xs=xs, label="sigmoid")
print("x:", xs.tolist())
print("sigmoid(x):", [round(v, 4) for v in sig.tolist()])

# The symmetry identity from Math: negating the input flips it around 0.5.
print("sigma(-x) == 1 - sigma(x):", torch.allclose(torch.sigmoid(-xs), 1 - sig, atol=1e-6))
```

## Exercises

### sigmoid-fn
Implement `sigmoid`, matching `torch.sigmoid`.

```python
def sigmoid(x):
    ...  # your code
```
```python solution
def sigmoid(x):
    return 1.0 / (1.0 + torch.exp(-x))
```
```python test
# Large-magnitude inputs: sigmoid must saturate cleanly to 0 or 1, no NaN/Inf.
x = torch.tensor([-1000.0, 0.0, 1000.0])
out = sigmoid(x)
assert torch.allclose(out, torch.tensor([0.0, 0.5, 1.0]), atol=1e-4)
assert not torch.isnan(out).any() and not torch.isinf(out).any()

# Symmetry: sigmoid(-x) == 1 - sigmoid(x).
x2 = torch.tensor([-2.0, 0.5, 3.0])
assert torch.allclose(sigmoid(x2), 1.0 - sigmoid(-x2), atol=1e-5)
```
