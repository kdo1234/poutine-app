+++
slug = "logarithm"
review = "draft"
name = "The logarithm undoes exponentiation: $\\log_b(x)$ is the power you have to raise $b$ to in order to get $x$. Napier coined the word from Greek roots meaning \"ratio number\" (logos + arithmos), for the tables he built to turn slow multiplication into fast addition."
roots = "Napier's 1614 tables predate a clean algebraic definition of exponents; the modern view of log as the inverse of $e^x$ only came together once Euler's 18th-century work (previous concept) had fixed what $e^x$ meant for any real exponent."
code = []

[paper]
title = "Mirifici Logarithmorum Canonis Descriptio"
authors = ["John Napier"]
venue = "Book, Edinburgh"
year = 1614
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
fn = "log"
xRange = [0.05, 5]

[[cards]]
type = "fact"
front = "Who published the first logarithm tables, and when?"
back = "John Napier, in 1614, in Mirifici Logarithmorum Canonis Descriptio (\"Description of the Wonderful Table of Logarithms\")."

[[cards]]
type = "name"
front = "Where does the word \"logarithm\" come from?"
back = "Napier coined it from Greek logos (ratio, proportion) and arithmos (number) — a \"ratio number\": the tables were built around ratios between terms of a sequence."

[[cards]]
type = "formula"
front = "$\\ln(ab) = ▢$, and $\\ln(1/x) = ▢$"
back = "$\\ln(a) + \\ln(b)$ — logs turn multiplication into addition. $\\ln(1/x) = -\\ln(x)$ — a special case, since $\\ln(1) = 0$."

[[cards]]
type = "shape"
front = "`p` is a tensor of probabilities with shape `(B, V)`. What shape is `torch.log(p)`?"
back = "`(B, V)` — logarithm is applied element-wise, so the shape never changes, exactly like `torch.exp`."

[[cards]]
type = "code"
front = "Complete `log_ratio(a, b)` so it computes $\\ln(a/b)$ using only $\\ln(a)$ and $\\ln(b)$."
exercise = "log-ratio"
back = "$\\ln(a/b) = \\ln(a) - \\ln(b)$: `torch.log(a) - torch.log(b)`, no division needed after the logs are taken."
+++

## Explain

You already know that $e^x$ turns addition into multiplication: $e^{a+b} = e^a \cdot e^b$. The logarithm is the function that undoes $e^x$ — it turns multiplication back into addition. Concretely, $\ln(x)$ (the *natural* logarithm, base $e$) answers the question "what power do I raise $e$ to, to get $x$?" So $\ln(e^3) = 3$, and $e^{\ln(x)} = x$ for any $x > 0$: applying one function then the other gets you back where you started.

Because $\ln$ is exponentiation's inverse, every property of $e^x$ has a mirror-image property for $\ln$. Multiplying two numbers and taking the log gives the same result as taking their logs and adding: $\ln(ab) = \ln(a) + \ln(b)$. A useful special case follows immediately: $\ln(1) = 0$ (since $e^0 = 1$), so $\ln(1/x) = \ln(1) - \ln(x) = -\ln(x)$ — the log of a reciprocal is just the negative of the original log. Hang on to that one; it's about to matter a lot for scoring how confident a model is in a prediction.

The domain matters too: $\ln(x)$ is only defined for $x > 0$. As $x$ shrinks toward 0 from the positive side, $\ln(x)$ plunges toward $-\infty$ — a number extremely close to (but not exactly) 0 has a very large negative logarithm. That behavior is exactly why probabilities, which live between 0 and 1, produce interestingly-scaled logarithms: $\ln(1) = 0$ (certainty, no surprise), while $\ln(0.001) \approx -6.9$ (rare, and increasingly negative the rarer it gets).

In the reference model, `logarithm` has no code region of its own — it shows up only inside `F.cross_entropy`, computing the log of a predicted probability, a few concepts from now.

## Math

**Definition.** For $x > 0$, $\ln(x)$ is the unique real number $y$ such that $e^y = x$. Equivalently, $\ln$ and $\exp$ are inverse functions:

$$e^{\ln(x)} = x \quad (x > 0), \qquad \ln(e^x) = x \quad (\text{any } x)$$

**Product rule.** For $a, b > 0$:

$$\ln(ab) = \ln(a) + \ln(b)$$

This follows directly from $e^x$'s own product rule: let $a = e^{\ln a}$ and $b = e^{\ln b}$, so $ab = e^{\ln a} \cdot e^{\ln b} = e^{\ln a + \ln b}$. Taking $\ln$ of both sides gives $\ln(ab) = \ln a + \ln b$.

**Reciprocal rule.** Setting $b = 1/a$ in the product rule: $\ln(a \cdot 1/a) = \ln(1) = 0$, so

$$\ln(1/a) = -\ln(a)$$

**Monotonicity.** $\ln$ is strictly increasing: if $0 < a < b$ then $\ln(a) < \ln(b)$. This matters later — it means maximizing a quantity and maximizing its logarithm always agree on which choice is best.

**Shapes.** `torch.log` is element-wise, exactly like `torch.exp`: applied to a tensor of any shape, it returns a tensor of the same shape, one logarithm per entry.

## Try it

```python
xs = torch.tensor([0.001, 0.01, 0.1, 0.5, 1.0, 2.0, 10.0])
print("x:     ", xs.tolist())
print("ln(x): ", torch.log(xs).tolist())

# Product rule: ln(a*b) == ln(a) + ln(b), for any positive a, b -- try other values.
a, b = torch.tensor(3.0), torch.tensor(7.0)
print("ln(a*b)      =", torch.log(a * b).item())
print("ln(a)+ln(b)  =", (torch.log(a) + torch.log(b)).item())
```

## Exercises

### log-ratio
Complete `log_ratio(a, b)`: compute $\ln(a/b)$ for element-wise positive tensors `a` and `b`, using only `torch.log` on `a` and `b` separately (never divide first).

```python
def log_ratio(a, b):
    ...  # your code
```
```python solution
def log_ratio(a, b):
    return torch.log(a) - torch.log(b)
```
```python test
a = torch.tensor([1.0, 4.0, 10.0])
b = torch.tensor([1.0, 2.0, 5.0])
out = log_ratio(a, b)
expected = torch.log(a / b)
assert torch.allclose(out, expected, atol=1e-5)

# Boundary case: a == b everywhere means the ratio is 1, so log_ratio must be exactly 0.
same = torch.tensor([3.0, 3.0])
assert torch.allclose(log_ratio(same, same), torch.tensor([0.0, 0.0]), atol=1e-6)

# A very small ratio (a much smaller than b) gives a large negative result, not -inf or nan.
tiny = torch.tensor([1e-6])
big = torch.tensor([1.0])
out2 = log_ratio(tiny, big)
assert out2.item() < -10.0
assert not torch.isnan(out2).any()
```
