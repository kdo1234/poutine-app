+++
slug = "exponential"
review = "draft"
name = "e^x: the function that turns addition into multiplication (e^(a+b) = e^a · e^b) and is always strictly positive, no matter how negative x gets. Softmax (next) leans on both properties — it exponentiates every score so that even a very negative number becomes a small positive weight instead of a negative or zero one."
roots = "The constant e itself shows up earlier than Euler's systematic treatment: implicitly in Napier's 1614 logarithm tables, and explicitly in Jacob Bernoulli's 1683 work on compound interest, where he studied the limit of (1 + 1/n)^n."
code = ["exponential"]

[paper]
title = "Introductio in analysin infinitorum"
authors = ["Leonhard Euler"]
venue = "Book, 2 volumes, Lausanne"
year = 1748
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
fn = "exp"
xRange = [-3, 3]

[[cards]]
type = "fact"
front = "Who gave the exponential function its systematic treatment (and the notation e), and when?"
back = "Leonhard Euler, in his 1748 *Introductio in analysin infinitorum*."

[[cards]]
type = "name"
front = "Why is $e^x$ also written `exp(x)`?"
back = "\"exp\" is short for \"exponential\" — useful when the exponent itself is a complicated expression, so you write `exp((1 + x)^2)` instead of a tiny superscript stacked on top of another expression."

[[cards]]
type = "formula"
front = "$e^{a+b} = ▢$"
back = "$e^a \\cdot e^b$ — the defining property that turns addition into multiplication."

[[cards]]
type = "shape"
front = "`z` has shape `(B, T, V)`. What shape does `torch.exp(z)` have?"
back = "`(B, T, V)` — unchanged. `exp` is applied elementwise: every individual number is exponentiated on its own, so the shape never changes."

[[cards]]
type = "predict"
front = "As $x \\to -\\infty$, what does $e^x$ approach? As $x \\to +\\infty$?"
back = "As $x \\to -\\infty$: $e^x \\to 0$, getting arbitrarily close but never reaching or crossing zero. As $x \\to +\\infty$: $e^x \\to \\infty$. For every real $x$, $e^x$ is strictly positive — it can never be zero or negative."

[[cards]]
type = "code"
front = "Implement `grows_like_e(x)` as PyTorch's elementwise exponential."
exercise = "exp-growth"
back = "`torch.exp(x)` — computes $e^x$ elementwise, matching this concept's algebraic properties exactly."
+++

## Explain

The exponential function, $e^x$, takes any real number $x$ and returns a positive number: $e^0 = 1$, and moving $x$ up or down scales the output up or down by the same fixed factor $e \approx 2.71828$ per unit. Its defining property is that it turns addition in the input into multiplication in the output: $e^{a+b} = e^a \cdot e^b$.

Two facts about $e^x$ matter more than any specific value. First, it's **always strictly positive** — feed in a huge negative number and you get something tiny, not zero and never negative. Second, it's **monotonically increasing** — a bigger input always gives a bigger output, so the *ordering* of a set of numbers is preserved after exponentiating them, even though the *gaps* between them get stretched (bigger numbers get pulled apart more than smaller ones).

Those two facts are exactly why the very next concept, softmax, exponentiates every raw score before doing anything else with it: raw attention scores can be any real number, including negative ones, but you can't build a set of non-negative weights out of numbers that are sometimes negative. Passing them through $e^x$ first fixes that — one sentence of preview, the mechanism itself is next.

On a tensor, $e^x$ is applied elementwise: every individual entry gets exponentiated independently of every other entry, so the shape of the tensor never changes — only the values do. `torch.exp` is this operation, and it works the same way whether the input is a single number or a whole `(B, T, V)` tensor of scores.

The constant $e$ itself also shows up if you compound growth continuously rather than in discrete steps — a quantity growing at a rate proportional to its own current size, at every instant, grows like $e^x$. That framing is why $e$ first turns up historically in a question about compound interest, well before Euler gave the function its modern name and notation.

## Math

**Definition (power series).**

$$e^x = \sum_{n=0}^{\infty} \frac{x^n}{n!} = 1 + x + \frac{x^2}{2} + \frac{x^3}{6} + \cdots, \qquad e = e^1 \approx 2.71828$$

**Multiplicative property.** For any real $a, b$:

$$e^{a+b} = e^a \cdot e^b$$

Multiplying the two series for $e^a$ and $e^b$ and collecting terms by total power of $(a+b)$ reproduces the series for $e^{a+b}$ term by term (a binomial-coefficient identity) — this is why exponentiating turns sums into products.

**Always positive.** Every term of the series is positive when $x \geq 0$, so $e^x > 0$ there; and since $e^{-x} = 1 / e^x$ (from $e^x \cdot e^{-x} = e^0 = 1$), $e^x$ stays positive for negative $x$ too — it's just a small positive number instead of a large one.

**Shape.** Applied to a tensor, $e^{(\cdot)}$ acts entry-by-entry: for $z \in \mathbb{R}^{B \times T \times V}$, `torch.exp(z)` has the identical shape $(B, T, V)$ — a pure elementwise map, not a reduction.

## Try it

```python
import lab
xs = torch.linspace(-3, 3, 13)
ys = torch.exp(xs)
lab.plot(ys, xs, label="exp(x)")
print("exp(0) =", torch.exp(torch.tensor(0.0)).item())

for a, b in [(1.0, 2.0), (-5.0, 5.0)]:
    lhs = torch.exp(torch.tensor(a + b))
    rhs = torch.exp(torch.tensor(a)) * torch.exp(torch.tensor(b))
    print(f"exp({a}+{b}) == exp({a})*exp({b})? {torch.allclose(lhs, rhs)}")
```

## Exercises

### exp-growth
Implement PyTorch's elementwise exponential and confirm it satisfies the properties above, including at an extreme input.

```python
def grows_like_e(x):
    ...  # your code: elementwise e^x
```
```python solution
def grows_like_e(x):
    return torch.exp(x)
```
```python test
# exp(0) == 1
assert torch.allclose(grows_like_e(torch.tensor(0.0)), torch.tensor(1.0), atol=1e-6)

# exp(a + b) == exp(a) * exp(b)
a, b = torch.tensor(1.3), torch.tensor(-0.7)
lhs = grows_like_e(a + b)
rhs = grows_like_e(a) * grows_like_e(b)
assert torch.allclose(lhs, rhs, atol=1e-5)

# Edge case: exp of a very negative number is tiny but strictly positive, never exactly 0.
tiny = grows_like_e(torch.tensor(-100.0))
assert tiny.item() > 0.0
assert tiny.item() < 1e-40
```
