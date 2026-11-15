+++
slug = "normal-distribution"
review = "draft"
name = "The bell-curve distribution: values cluster near a mean and taper off symmetrically the farther you get from it, at a rate set by the standard deviation. Called \"normal\" because it turns up as the typical (normal) pattern behind measurement error and many other real-world quantities. GPT-2 draws every initial weight from one, before training ever starts."
roots = "The bell-curve formula first appears in de Moivre's 1733 work as an approximation to binomial probabilities for large sample sizes. Gauss's 1809 treatment, in the context of astronomical measurement error, is what's usually credited with formalizing it and is why it's also called the Gaussian distribution."
code = ["normal-distribution"]

[paper]
title = "Theoria Motus Corporum Coelestium in Sectionibus Conicis Solem Ambientium"
authors = ["Carl Friedrich Gauss"]
venue = "Book, Hamburg: Friedrich Perthes and I. H. Besser"
year = 1809
arxiv = ""
doi = ""       # historical work: no DOI
url = ""

[viz]
primitive = "line"
[viz.params]
fn = "normal-pdf"
xRange = [-4, 4]
fnParams = { mean = 0, std = 1 }
controls = ["std"]

[[cards]]
type = "fact"
front = "Whose 1809 work is usually credited with formalizing the normal distribution (though the bell-curve formula appeared earlier, in de Moivre's 1733 work on the binomial distribution)?"
back = "Carl Friedrich Gauss, in 1809, studying measurement errors in astronomical observations — hence \"Gaussian distribution\" as an alternate name."

[[cards]]
type = "name"
front = "Why is it called the \"normal\" distribution?"
back = "Because it turned up as the typical (\"normal\") pattern behind so many measured quantities and error terms that it earned the name as a description of how common it is, not because other distributions are somehow abnormal."

[[cards]]
type = "formula"
front = "For mean $\\mu$ and standard deviation $\\sigma$: $p(x) = ▢$"
back = "$\\dfrac{1}{\\sigma\\sqrt{2\\pi}} \\, e^{-\\frac{(x - \\mu)^2}{2\\sigma^2}}$ — a peak at $x = \\mu$, tapering off symmetrically, with $\\sigma$ controlling how fast."

[[cards]]
type = "shape"
front = "`torch.nn.init.normal_(module.weight, mean=0.0, std=0.02)` is applied in place to a weight tensor of shape (768, 768). What shape does the tensor have afterward, and what actually changed?"
back = "Still (768, 768) — `normal_` never touches shape. What changed is every one of the 768×768 values: each was overwritten with an independent sample from Normal(0, 0.02²)."

[[cards]]
type = "predict"
front = "As the standard deviation $\\sigma \\to 0$, what happens to the normal distribution's shape?"
back = "It collapses into a spike at the mean $\\mu$: essentially all the probability concentrates in a shrinking window around $\\mu$, and the curve gets taller and narrower without bound. In the limit, sampling from it always returns exactly $\\mu$."

[[cards]]
type = "code"
front = "Implement `normal_pdf(x, mean, std)`, the Gaussian probability density function, elementwise on a tensor `x`."
exercise = "normal-pdf"
back = "$\\frac{1}{\\sigma\\sqrt{2\\pi}} e^{-(x-\\mu)^2 / (2\\sigma^2)}$ — `torch.exp` for the exponential part, then divide by the normalizing constant `std * sqrt(2*pi)`."
+++

## Explain

The normal (or Gaussian) distribution is the classic bell curve: a probability distribution over real numbers, symmetric around a center value $\mu$ (the mean), with most of its probability mass packed close to $\mu$ and less and less as you move farther away in either direction. How quickly it tapers off is controlled by a second number, $\sigma$ (the standard deviation, the square root of variance from two concepts back) — a small $\sigma$ gives a tall, narrow spike near $\mu$; a large $\sigma$ gives a wide, flat curve spread over a bigger range.

Unlike a distribution over a handful of labeled outcomes (sunny/rainy/cloudy), the normal distribution is over the entire real line: infinitely many possible values, so instead of one weight per outcome, it hands you a *density* — a curve you can evaluate at any $x$ — where the total area under the curve, across all of $x$, is exactly 1 (the same "sums to 1" rule from probability distributions, just as an integral instead of a sum).

GPT-2 uses this distribution once, before any training happens at all: every weight in every `nn.Linear` and `nn.Embedding` layer starts as an independent draw from Normal(0, 0.02²) — mean 0, standard deviation 0.02, a narrow spread of small values clustered tightly around zero. Starting weights this way, rather than all-zero or wildly large, is what lets training begin from a reasonable place instead of either doing nothing (all-zero weights, symmetric and stuck) or exploding immediately (huge random weights).

You'll put this exact distribution to direct use in two concepts, inside a smooth activation function whose formula is built around it.

## Math

**Definition (probability density function).** For mean $\mu \in \mathbb{R}$ and standard deviation $\sigma > 0$:

$$p(x) = \frac{1}{\sigma\sqrt{2\pi}} \, e^{-\frac{(x - \mu)^2}{2\sigma^2}}$$

**Reading the shape off the formula.** The exponent $-\frac{(x-\mu)^2}{2\sigma^2}$ is always $\leq 0$, and equals exactly $0$ only at $x = \mu$ — so $p(x)$ is maximized at $x = \mu$, where $e^0 = 1$ gives the peak height $\frac{1}{\sigma\sqrt{2\pi}}$. Moving $x$ away from $\mu$ in either direction makes $(x-\mu)^2$ grow identically, so $p$ is exactly symmetric around $\mu$. A smaller $\sigma$ divides a bigger number into the exponent, driving it toward $-\infty$ faster as $x$ moves away from $\mu$ — the curve falls off sharply, and the $\frac{1}{\sigma}$ out front grows to compensate, keeping the total area equal to 1.

**Standard normal.** With $\mu = 0, \sigma = 1$: $p(x) = \frac{1}{\sqrt{2\pi}} e^{-x^2/2}$, the reference curve every other normal distribution is a shifted, rescaled copy of.

**Shape (tensor sense).** Sampling a normal distribution to fill a weight tensor doesn't touch that tensor's shape at all: `torch.nn.init.normal_(w, mean=0.0, std=0.02)` on a `(768, 768)` tensor overwrites all $768 \times 768$ entries in place, each an independent draw, and the tensor is still `(768, 768)` afterward.

## Try it

```python
C = 128  # this model's n_embd -- nn.Linear(C, C).weight has shape (C, C)
for std in (0.02, 0.2, 1.0):
    lin = nn.Linear(C, C)
    torch.nn.init.normal_(lin.weight, mean=0.0, std=std)
    frac_beyond_2std = (lin.weight.abs() > 2 * std).float().mean().item()
    print(f"std={std}: sample std={lin.weight.std().item():.4f}, fraction |w|>2*std={frac_beyond_2std:.3f}")
```

## Exercises

### normal-pdf
Implement the Gaussian probability density function, applied elementwise to a tensor of inputs.

```python
def normal_pdf(x, mean, std):
    ...  # your code: the Gaussian density at x
```
```python solution
import math

def normal_pdf(x, mean, std):
    coeff = 1.0 / (std * math.sqrt(2 * math.pi))
    return coeff * torch.exp(-0.5 * ((x - mean) / std) ** 2)
```
```python test
# Peak value at x == mean, for the standard normal.
peak = normal_pdf(torch.tensor(0.0), 0.0, 1.0)
assert torch.allclose(peak, torch.tensor(0.39894228), atol=1e-4)

# Symmetric around the mean.
left = normal_pdf(torch.tensor(-1.0), 0.0, 1.0)
right = normal_pdf(torch.tensor(1.0), 0.0, 1.0)
assert torch.allclose(left, right, atol=1e-6)
assert torch.allclose(right, torch.tensor(0.24197072), atol=1e-4)

# A different mean/std: peak still sits at x == mean, value is 1 / (std * sqrt(2*pi)).
peak2 = normal_pdf(torch.tensor(2.0), 2.0, 0.5)
assert torch.allclose(peak2, torch.tensor(0.79788456), atol=1e-4)

# Edge case: far from the mean, density is tiny but never negative or zero.
tail = normal_pdf(torch.tensor(10.0), 0.0, 1.0)
assert tail.item() > 0.0
assert tail.item() < 1e-15
```
