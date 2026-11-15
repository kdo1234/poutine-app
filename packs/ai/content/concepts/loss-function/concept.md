+++
slug = "loss-function"
review = "draft"
name = "A loss function is a single number that scores how wrong a prediction is: zero means perfect, and it only gets bigger as the prediction gets worse. 'Loss' frames the number as something to be paid — a penalty for being wrong — which is why training always tries to make it smaller, never bigger."
roots = "Squared-error scoring goes back to Gauss and Legendre's method of least squares (Gauss, 1809); the general phrase 'loss function', covering any such scoring rule, was coined by Abraham Wald in his 1939 work on statistical decision theory."
code = ["loss-function"]

[paper]
title = "Contributions to the Theory of Statistical Estimation and Testing Hypotheses"
authors = ["Abraham Wald"]
venue = "Annals of Mathematical Statistics, vol. 10, no. 4, pp. 299-326"
year = 1939
arxiv = ""
doi = "10.1214/aoms/1177732144"
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "training loss", x = [0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500], y = [6.2544, 3.5761, 3.197, 3.0076, 2.8438, 2.7439, 2.6451, 2.5824, 2.5354, 2.5104, 2.4787] },
]

[[cards]]
type = "fact"
front = "Squared-error scoring is far older than the phrase for it. Who introduced least squares, and who coined the general term \"loss function\"?"
back = "Gauss (and independently Legendre) introduced least squares around 1809. Abraham Wald coined the general phrase \"loss function\" in 1939, for any rule that scores how bad a prediction is."

[[cards]]
type = "name"
front = "Why call it a \"loss\" instead of, say, a \"score\"?"
back = "It's framed as a penalty to minimize, like a cost you pay: 0 means a perfect prediction, and any mistake adds to the bill. By convention, lower is always better — never the other way around."

[[cards]]
type = "formula"
front = "The squared-error loss for a single prediction $\\hat y$ against a true value $y$: $L(y, \\hat y) = ▢$"
back = "$(y - \\hat y)^2$ — zero when the prediction is exact, and growing (always non-negative, since it's a square) the further off it is."

[[cards]]
type = "shape"
front = "`model(x, y)` returns `(logits, loss)`. What shape is `loss`, and why does that shape matter for what comes later?"
back = "`loss` is a 0-d tensor — a single scalar, not a vector or matrix. Later, `loss.backward()` needs to start from one number to work out how every parameter should change; it wouldn't know what to do with a whole tensor of losses."

[[cards]]
type = "code"
front = "Complete `mse_loss`, the mean squared-error loss over a batch of predictions."
exercise = "mse-loss"
back = "Square the difference at each position, then average: `((pred - target) ** 2).sum(dim=-1) / pred.size(-1)`."
+++

## Explain

Training a model means constantly asking "how wrong is this prediction?" — and answering with one number, not a paragraph. A loss function is exactly that: a rule that takes a prediction and the true answer and returns a single non-negative number, where 0 means "perfect" and bigger numbers mean "worse."

That single-number requirement is what makes a loss function useful. A model might be predicting a house price, a pixel value, or (as you'll see soon) which token comes next — wildly different kinds of outputs. A loss function collapses whatever the task is into one comparable scale: a number you can watch go up or down, average across a whole batch of examples, and eventually try to make smaller.

The simplest example, and a good one to build intuition on, is squared error: for a numeric prediction $\hat y$ compared to a true value $y$, the loss is $(y - \hat y)^2$. Squaring does two things at once — it makes the loss always non-negative (so overshooting and undershooting are both "bad" by the same measure), and it punishes large mistakes much more than small ones, since doubling the error quadruples the loss.

Different tasks call for different loss functions. Squared error fits problems where the answer is a plain number and being "close" genuinely counts for something. Predicting one correct choice out of many discrete options — exactly what GPT-2 does at every position — needs a loss shaped around probabilities instead, which is where the next few concepts are headed.

In the reference model, `model(idx, targets)` returns `(logits, loss)`, and `loss` is always a single scalar: whatever the batch size, however many positions get scored, the loss function's whole job is to boil all of it down to that one number training will try to push down over time.

## Math

A loss function is a map $L(\hat y, y) \to \mathbb{R}_{\geq 0}$: given a prediction $\hat y$ and a true value $y$, it returns a single non-negative real number, with $L(\hat y, y) = 0$ exactly when the prediction is perfect.

**Squared error**, the classic example for numeric predictions:

$$L(\hat y, y) = (y - \hat y)^2$$

This is 0 only when $\hat y = y$, and it grows with the square of the gap — a prediction off by 2 contributes 4 times as much loss as a prediction off by 1, not twice as much.

**Batches.** A model rarely scores one example at a time. Given $N$ predictions $\hat y_1, \dots, \hat y_N$ and true values $y_1, \dots, y_N$, the batch loss is the mean of the per-example losses:

$$L_{\text{batch}} = \frac{1}{N}\sum_{i=1}^{N} L(\hat y_i, y_i)$$

Averaging (rather than summing) keeps the loss on a comparable scale regardless of batch size — a batch of 32 and a batch of 320 examples give losses in the same rough range, which matters once this number starts driving parameter updates.

## Try it

```python
y_true = torch.tensor([3.0, -1.0, 2.0, 0.5])
close = torch.tensor([2.8, -1.2, 2.1, 0.6])
far = torch.tensor([0.0, 2.0, -3.0, 4.0])
print("close guess  -> loss", ((close - y_true) ** 2).mean().item())
print("far-off guess -> loss", ((far - y_true) ** 2).mean().item())

# Doubling the error should roughly quadruple the loss -- try other scales.
for off in (1.0, 2.0, 4.0):
    bad = y_true + off
    print(f"off by {off} everywhere -> loss {((bad - y_true) ** 2).mean().item():.2f}")
```

## Exercises

### mse-loss
Complete `mse_loss(pred, target)`: the mean squared error over a 1-D tensor of predictions and true values.

```python
def mse_loss(pred, target):
    ...  # your code
```
```python solution
def mse_loss(pred, target):
    sq_error = (pred - target) ** 2
    return sq_error.sum(dim=-1) / sq_error.size(-1)
```
```python test
pred = torch.tensor([1.0, 2.0, 3.0])
target = torch.tensor([1.0, 2.0, 3.0])
assert torch.allclose(mse_loss(pred, target), torch.tensor(0.0))

pred2 = torch.tensor([0.0, 0.0])
target2 = torch.tensor([1.0, 3.0])
# errors are 1 and 3; squared: 1 and 9; mean: 5.0
assert torch.allclose(mse_loss(pred2, target2), torch.tensor(5.0))

# Edge case: a single-element "batch" still averages correctly (mean of one number is itself).
pred3 = torch.tensor([2.0])
target3 = torch.tensor([5.0])
assert torch.allclose(mse_loss(pred3, target3), torch.tensor(9.0))
```
