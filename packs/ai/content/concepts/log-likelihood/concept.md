+++
slug = "log-likelihood"
review = "draft"
name = "Likelihood is the probability a model assigns to data that actually happened, read as a score for the model rather than the data: high likelihood means \"this model made the real outcome look plausible.\" Log-likelihood is just its logarithm — same ranking, but sums replace products, which is what makes it usable in practice."
roots = "Fisher's 1922 paper is where 'likelihood' was first pulled apart from 'probability' as a distinct concept, though the arithmetic idea of picking parameters that best fit observed data (maximum likelihood, in essence) appears in earlier work by Gauss and Laplace on least squares and error theory."
code = []

[paper]
title = "On the Mathematical Foundations of Theoretical Statistics"
authors = ["Ronald A. Fisher"]
venue = "Philosophical Transactions of the Royal Society A, vol. 222, pp. 309-368"
year = 1922
arxiv = ""
doi = "10.1098/rsta.1922.0009"
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["mat", "chair", "roof", "moon", "floor"]
probs = [0.45, 0.25, 0.10, 0.05, 0.15]
highlight = 0

[[cards]]
type = "fact"
front = "Who first drew a formal distinction between \"probability\" and \"likelihood\", and when?"
back = "Ronald A. Fisher, in his 1922 paper on the foundations of theoretical statistics."

[[cards]]
type = "name"
front = "Probability and likelihood use the exact same formula. Why does Fisher's distinction matter?"
back = "Probability asks: fixing the model, how likely is this data? Likelihood asks the flipped question: fixing the data (it already happened), how well does this model explain it? Same number, opposite thing held constant."

[[cards]]
type = "formula"
front = "For $N$ independent observations, each assigned probability $p_i$ by the model, the log-likelihood of the whole batch is $▢$"
back = "$\\sum_{i=1}^N \\ln(p_i)$ — the log turns the product of probabilities, $\\prod_i p_i$, into a sum, which is what makes it computable without underflowing to 0."

[[cards]]
type = "shape"
front = "A batch assigns the true next token a probability `p_correct` with shape `(N,)`, one per position. What shape is the total log-likelihood of the batch?"
back = "A single scalar (0-d): `torch.log(p_correct).sum(dim=-1)` reduces the whole `(N,)` vector down to one number, summing every position's contribution."

[[cards]]
type = "code"
front = "Complete `log_likelihood`: the total log-likelihood of a batch, given the probability the model assigned to each true outcome."
exercise = "log-likelihood"
back = "Take the log of every probability, then sum: `torch.log(probs).sum(dim=-1)`."
+++

## Explain

Take the predicted distribution from next-token-prediction's example — the model puts 0.45 on "mat", 0.25 on "chair", and smaller amounts elsewhere, and the true next word actually is "mat". The **likelihood** of the model, given that this outcome happened, is exactly that number: 0.45. It's the same arithmetic as a probability, but read in the opposite direction — instead of "given the model, how likely is this outcome," it's "given that this outcome happened, how much does the model support it."

Multiplying likelihoods across many predictions is how you'd score a model over a whole dataset: if it assigns probabilities $p_1, p_2, \dots, p_N$ to the true outcomes at $N$ different positions, its overall likelihood is the product $p_1 \cdot p_2 \cdots p_N$. That product is a real problem in practice — multiply enough numbers between 0 and 1 together and the result underflows to 0 in floating point long before you've covered a realistic dataset.

This is exactly where the logarithm earns its place. Since $\ln$ turns products into sums (previous concept), the **log-likelihood** $\sum_i \ln(p_i)$ carries the identical information — it's still exactly as large when the model does well and exactly as small when it does poorly, because $\ln$ never changes which of two numbers is bigger. But now you're summing instead of multiplying, so the numbers stay in a reasonable range no matter how many terms there are.

Log-likelihood is always $\leq 0$ (since every $p_i \leq 1$ makes every $\ln(p_i) \leq 0$), and it's exactly this quantity — flipped to positive and averaged — that training will try to push up. That's the whole idea behind "maximum likelihood": choose parameters that make the model's log-likelihood of the data as large (least negative) as possible. The next two concepts, entropy and cross-entropy loss, turn this idea into the actual number GPT-2 minimizes.

## Math

**Likelihood of a single observation.** If a model assigns probability $p$ to an outcome that occurred, its likelihood (given that data) is just $p$ itself. The word changes; the number doesn't.

**Likelihood of independent observations.** For $N$ independent predictions with probabilities $p_1, \dots, p_N$ assigned to what actually happened, the joint likelihood is the product:

$$\mathcal{L} = \prod_{i=1}^N p_i$$

**Log-likelihood.** Applying $\ln$ and using the product rule ($\ln(ab) = \ln a + \ln b$, extended to $N$ factors):

$$\ln \mathcal{L} = \ln\left(\prod_{i=1}^N p_i\right) = \sum_{i=1}^N \ln(p_i)$$

Because $\ln$ is strictly increasing (previous concept), $\ln \mathcal{L}$ is largest exactly when $\mathcal{L}$ is largest — maximizing one always maximizes the other, so nothing about "which model is better" is lost by working with the sum instead of the product.

**Worked example.** For the highlighted prediction above, $p_{\text{correct}} = 0.45$, so this single position contributes $\ln(0.45) \approx -0.799$ to the total log-likelihood — a negative number, since 0.45 is less than 1 and $\ln$ of anything less than 1 is negative.

**Shapes.** Given `probs`, a `(N,)` tensor of the probability assigned to the true outcome at each of $N$ positions, the total log-likelihood is `torch.log(probs).sum(dim=-1)`: elementwise log ($(N,) \to (N,)$), then a sum over the single dimension down to a scalar.

## Try it

```python
confident = torch.tensor([0.9, 0.85, 0.95, 0.8])  # assigns most of its mass correctly
unsure = torch.tensor([0.3, 0.25, 0.4, 0.35])      # spreads probability more thinly

# Try swapping in your own probabilities and watch the log-likelihood move.
for name, probs in (("confident model", confident), ("unsure model", unsure)):
    ll = torch.log(probs).sum().item()
    print(f"{name}: log-likelihood = {ll:.3f}")
```

## Exercises

### log-likelihood
Complete `log_likelihood(probs)`: given a 1-D tensor of probabilities the model assigned to the true outcomes, return the total log-likelihood.

```python
def log_likelihood(probs):
    ...  # your code
```
```python solution
def log_likelihood(probs):
    return torch.log(probs).sum(dim=-1)
```
```python test
probs = torch.tensor([0.5, 0.25, 0.8])
import math
expected = math.log(0.5) + math.log(0.25) + math.log(0.8)
assert torch.allclose(log_likelihood(probs), torch.tensor(expected), atol=1e-5)

# Boundary case: a probability of exactly 1.0 contributes exactly 0 (ln(1) = 0),
# so it shouldn't change the total at all.
probs2 = torch.tensor([1.0, 0.5])
assert torch.allclose(log_likelihood(probs2), torch.tensor(math.log(0.5)), atol=1e-5)

# Log-likelihood is always <= 0, since every probability is <= 1.
assert log_likelihood(probs).item() <= 0.0
```
