+++
slug = "mean-variance"
review = "draft"
name = "\"Mean\" is just the ordinary average. \"Variance\" is R. A. Fisher's 1918 name for how much a set of numbers varies around that average — the average squared distance from the mean, chosen so the word itself describes what the number measures."
roots = "The arithmetic mean predates any single inventor by millennia (used in trade and astronomy since antiquity); Fisher's contribution in 1918 was naming and formalizing *variance* as a quantity worth tracking on its own."
code = ["mean-variance"]

[paper]
title = "The Correlation Between Relatives on the Supposition of Mendelian Inheritance"
authors = ["Ronald A. Fisher"]
venue = "Transactions of the Royal Society of Edinburgh"
year = 1918
arxiv = ""
doi = "10.1017/S0080456800012163"
url = "https://doi.org/10.1017/S0080456800012163"

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "one token vector (8 channels)", x = [0, 1, 2, 3, 4, 5, 6, 7], y = [2, -1, 1, 3, -2, 1, -1, 3] },
  { label = "mean", x = [0, 1, 2, 3, 4, 5, 6, 7], y = [0.75, 0.75, 0.75, 0.75, 0.75, 0.75, 0.75, 0.75] },
]

[[cards]]
type = "fact"
front = "Who gave the name *variance* to this quantity, and when?"
back = "Ronald A. Fisher, in 1918, in a paper on inheritance — the mean and the idea of averaging squared deviations were already old, but Fisher was the first to name and formalize variance as a quantity in its own right."

[[cards]]
type = "name"
front = "Why call the spread statistic \"variance\" instead of, say, \"spread\"?"
back = "Fisher wanted a word for exactly what the number measures: how much a set of values *varies* from its average. \"Variance\" literally means \"the state of varying.\""

[[cards]]
type = "formula"
front = "For a vector $x = (x_1, \\ldots, x_n)$ with mean $\\mu(x)$: $\\sigma^2(x) = ▢$"
back = "$\\dfrac{1}{n}\\sum_{i=1}^n (x_i - \\mu(x))^2$ — the average squared distance of each entry from the mean."

[[cards]]
type = "shape"
front = "A batch has shape (B, T, C): B sequences, T tokens each, C channels per token vector. If you compute the mean of every token vector *separately* (one mean per token, over its C channels), how many mean values do you get?"
back = "B×T mean values — one per token. Each summarizes only that token's own C channels, never mixing across tokens or across the batch."

[[cards]]
type = "order"
front = "Put these steps in order to compute the variance of a vector: (a) square each deviation, (b) subtract the mean from every entry, (c) average the squared values, (d) compute the mean."
back = "(d) compute the mean → (b) subtract it from every entry → (a) square each deviation → (c) average the squared values."

[[cards]]
type = "code"
front = "Implement `mean_and_variance` from scratch: return the mean and the *population* variance (divide by $n$, not $n-1$) of a list of numbers."
exercise = "mean-variance"
back = "Compute the mean first — variance is defined relative to it — then average the squared deviations from that mean. No shortcuts, no `n-1`."
+++

## Explain

Every token in GPT-2 is represented as a vector of C numbers, one activation per channel. Two simple statistics summarize that vector at a glance: the **mean**, its average value, and the **variance**, how spread out its values are around that average.

The mean of a vector $x = (x_1, \ldots, x_n)$ is the ordinary average: add up the entries, divide by how many there are. It answers "what's the typical value here?" On its own, though, the mean says nothing about spread — the very different vectors $(5, 5, 5)$ and $(0, 5, 10)$ share the same mean, $5$.

Variance fills that gap. For each entry, measure how far it is from the mean, square that distance (so positive and negative deviations don't cancel each other out), then average the squares. A vector whose entries all sit close to the mean has small variance; one with entries scattered far from the mean has large variance. Squaring also means variance comes out in "squared units" — one reason people often take its square root, the *standard deviation*, when they want a number back in the original units.

You'll see this exact pair — the mean and variance of one token vector, computed independently for every token — as the very first step inside Layer Normalization, coming up next: it recenters and rescales each token vector using precisely these two numbers.

There are two common conventions for variance, differing only in whether you divide by $n$ or by $n - 1$ (see Math for why). GPT-2 always uses the $n$ version: it's summarizing the vector it actually has, not estimating the variance of some larger population that vector was sampled from.

## Math

**Mean.** For a vector $x = (x_1, \ldots, x_n)$:

$$\mu(x) = \frac{1}{n}\sum_{i=1}^n x_i$$

**Variance (population form).** Using that mean:

$$\sigma^2(x) = \frac{1}{n}\sum_{i=1}^n (x_i - \mu(x))^2$$

**An equivalent, useful identity.** Expanding the square:

$$\sigma^2(x) = \frac{1}{n}\sum_i (x_i^2 - 2 x_i \mu + \mu^2) = \left(\frac{1}{n}\sum_i x_i^2\right) - 2\mu \cdot \mu + \mu^2 = \overline{x^2} - \mu^2$$

Variance equals "the mean of the squares minus the square of the mean." Both forms give the same number; this one is sometimes handier algebraically.

**Population vs. sample variance.** If $x$ is the *entire* thing you care about (as it is here — one token's own channel values), divide by $n$, as above. If $x$ is instead a small *sample* standing in for a larger, unobserved population, dividing by $n$ systematically underestimates that population's true variance; dividing by $n - 1$ (Bessel's correction) corrects for it. GPT-2's LayerNorm is always in the first case — normalizing the vector it has, not estimating a population — so it uses the $n$ form.

**Shape.** For a vector, $x$ has shape `(n,)` and both $\mu(x)$ and $\sigma^2(x)$ are single numbers, shape `()`. Applied independently to every token vector in a `(B, T, C)` batch, you get one mean and one variance per token: conceptually `(B, T)` of each, one pair summarizing each length-`C` vector on its own.

## Try it

```python
# Three "token vectors" with the same length but very different spread.
rows = torch.tensor([[5.0, 5.0, 5.0, 5.0], [2.0, 8.0, 2.0, 8.0], [-3.0, 0.0, 3.0, 6.0]])
mean = rows.mean(dim=-1, keepdim=True)  # keepdim ("keep dimension"): keeps the reduced axis as size 1 instead of dropping it, so the result still broadcasts against `rows`
var = rows.var(dim=-1, keepdim=True, unbiased=False)
print("mean per row:\n", mean)
print("variance per row:\n", var)
```

## Exercises

### mean-variance
Implement `mean_and_variance`, returning the mean and the population variance of a list of numbers.

```python
def mean_and_variance(xs):
    ...  # your code
```
```python solution
def mean_and_variance(xs):
    n = len(xs)
    mean = sum(xs) / n
    var = sum((x - mean) ** 2 for x in xs) / n
    return mean, var
```
```python test
mean, var = mean_and_variance([2.0, 4.0, 4.0, 4.0, 5.0, 5.0, 7.0, 9.0])
assert abs(mean - 5.0) < 1e-6
assert abs(var - 4.0) < 1e-6

# Edge case: a constant vector has zero variance.
mean2, var2 = mean_and_variance([3.0, 3.0, 3.0])
assert abs(mean2 - 3.0) < 1e-6
assert abs(var2 - 0.0) < 1e-9
```
