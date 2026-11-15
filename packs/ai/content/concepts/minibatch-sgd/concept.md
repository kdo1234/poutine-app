+++
slug = "minibatch-sgd"
review = "draft"
name = "\"Stochastic\" because the gradient used at each step is a random variable — it depends on which examples happened to land in that step's random batch, not the exact gradient over every example. \"Minibatch\" names the batch-size choice in between the two extremes: batch size 1 is (pure) stochastic gradient descent, the whole dataset every step is full-batch gradient descent, and any batch size in between — the usual case in practice — is minibatch SGD."
code = ["minibatch-sgd"]

[paper]
title = "A Stochastic Approximation Method"
authors = ["Herbert Robbins", "Sutton Monro"]
venue = "The Annals of Mathematical Statistics, 22(3), 400-407"
year = 1951
arxiv = ""
doi = "10.1214/aoms/1177729586"
url = "https://doi.org/10.1214/aoms/1177729586"

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "full-batch gradient descent", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y = [10.0, 8.4, 7.1, 6.0, 5.1, 4.3, 3.7, 3.1, 2.7, 2.3] },
  { label = "minibatch SGD", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y = [10.0, 7.6, 8.2, 5.4, 6.3, 3.9, 4.6, 2.6, 3.4, 1.9] },
]

[[cards]]
type = "fact"
front = "What earlier, non-neural-network idea does minibatch SGD trace back to, and when?"
back = "Robbins and Monro's 1951 'stochastic approximation' method: finding the root of a function using only noisy, one-at-a-time measurements of it, not the exact function. Minimizing a loss with a noisy per-batch gradient estimate is the same idea, applied to optimization."

[[cards]]
type = "name"
front = "Why 'stochastic'? Why 'minibatch'?"
back = "'Stochastic' because each step uses a randomly sampled, noisy estimate of the gradient instead of the exact one. 'Minibatch' names the batch-size choice: 1 example is (pure) SGD, the whole dataset is full-batch gradient descent, and anything in between — the usual case — is minibatch SGD."

[[cards]]
type = "formula"
front = "The minibatch gradient estimate over a random batch $B_t$ of size $B$: $g_t(\\theta) = ▢$"
back = "$\\dfrac{1}{B}\\displaystyle\\sum_{i \\in B_t} \\nabla l_i(\\theta)$ — the average of the per-example gradients in that batch."

[[cards]]
type = "shape"
front = "Per-example gradients for a batch of size B are stored as `grads` with shape (D, B) — one row per parameter, one column per example. What shape is `grads.mean(dim=-1, keepdim=True)`, the minibatch gradient estimate?"
back = "(D, 1) — same D as theta, with the batch dimension collapsed to one averaged value per parameter. The estimate's *shape* never depends on B; only its *noise* does."

[[cards]]
type = "code"
front = "Implement one minibatch SGD step: average the per-example gradients across the batch, then apply a plain gradient-descent update."
exercise = "minibatch-grad-step"
back = "Average `grads` over the batch dimension (`grads.mean(dim=-1, keepdim=True)` when the batch axis is last), then `theta - lr * that average` — batch size only changes how noisy the estimate is, never the shape of the step."
+++

## Explain

Gradient descent moves parameters against the gradient of the loss — but computing that gradient exactly means running every training example through the model and averaging, which is expensive, and wasteful to redo before every single step.

Minibatch (stochastic) gradient descent replaces the exact gradient with a cheap estimate: sample a random minibatch of B examples — the same (B, T) batches you already build — compute the loss and its gradient on just that minibatch, and take a step as if it were the true gradient. Each step sees a different random slice of the data, so no single step is exact, but averaged over many steps, the estimate points in the same direction the full-dataset gradient would.

"Stochastic" names exactly this: the gradient used at each step is a random variable, not a fixed number — it depends on which examples happened to land in that batch. Full-batch gradient descent (the whole dataset every step) is the noise-free extreme; pure SGD (batch size 1) is the noisiest; a minibatch of size B sits in between, trading some noise for a much cheaper step. In practice, that noise even helps: it can knock training out of small wrinkles in the loss surface that would stall a perfectly exact gradient.

The training loop you'll build runs this directly: sample a batch, run the model forward, compute the loss, back-propagate to fill every parameter's `.grad`, then apply the update — `optimizer.step()` — using that batch's gradient, not the whole dataset's.

Robbins and Monro's 1951 paper wasn't about neural networks at all — it described a general method for finding the root of a function you can only measure noisily, one noisy measurement at a time. Minimizing a loss by following a noisy estimate of its gradient is the same idea, one step removed.

Plain minibatch steps can zig-zag when the loss surface curves much more steeply in one direction than another; momentum, up next, smooths that out.

## Math

**Full-dataset loss and gradient.** For a dataset of $N$ examples with per-example losses $l_i$:

$$L(\theta) = \frac{1}{N}\sum_{i=1}^N l_i(\theta), \qquad \nabla L(\theta) = \frac{1}{N}\sum_{i=1}^N \nabla l_i(\theta)$$

**Minibatch estimate.** For a batch $B_t$ of size $B$ sampled uniformly at random:

$$g_t(\theta) = \frac{1}{B}\sum_{i \in B_t} \nabla l_i(\theta)$$

**Unbiased.** Every example $i$ is equally likely to land in a uniformly random batch, so by linearity of expectation:

$$\mathbb{E}[g_t(\theta)] = \frac{1}{B}\sum_{i \in B_t}\mathbb{E}[\nabla l_i(\theta)] = \frac{1}{N}\sum_{i=1}^N \nabla l_i(\theta) = \nabla L(\theta)$$

On average over the randomness of batch sampling, the minibatch estimate equals the exact full-dataset gradient — it's noisy per step, but not biased in any consistent direction.

**Update rule.** Exactly gradient descent's update, with the exact gradient swapped for the estimate:

$$\theta_{t+1} = \theta_t - \text{lr} \cdot g_t(\theta_t)$$

**Shapes.** $g_t(\theta)$ has exactly the same shape as $\theta$ itself — a $(C_{\text{out}}, C_{\text{in}})$ weight matrix always produces a $(C_{\text{out}}, C_{\text{in}})$ gradient estimate, no matter the batch size $B$. Only the estimate's *variance* shrinks as $B$ grows (roughly proportional to $1/B$, from averaging $B$ closer-to-independent per-example gradients) — its shape never depends on $B$.

## Try it

```python
per_example_grad = torch.tensor([2.0, 4.0, -1.0, 3.0, 5.0, -2.0])  # 6 examples' gradients
true_grad = per_example_grad.mean()

for batch_size in (1, 2, 3, 6):
    batch = per_example_grad[:batch_size]
    print(f"batch_size={batch_size}: estimate={batch.mean().item():+.2f}  (true={true_grad.item():+.2f})")
```

## Exercises

### minibatch-grad-step
Implement one minibatch SGD step: average the per-example gradients across the batch dimension, then apply a plain gradient-descent update.

```python
def minibatch_sgd_step(theta, grads, lr):
    ...  # your code
```
```python solution
def minibatch_sgd_step(theta, grads, lr):
    grad_estimate = grads.mean(dim=-1, keepdim=True)
    return theta - lr * grad_estimate
```
```python test
# grads: one row per parameter, one column per example in the minibatch.
theta = torch.tensor([[1.0], [1.0]])
grads = torch.tensor([[2.0, 4.0, 3.0], [-1.0, 1.0, 0.0]])  # 2 parameters, batch of 3
theta_new = minibatch_sgd_step(theta, grads, lr=0.1)
assert torch.allclose(theta_new, torch.tensor([[0.7], [1.0]]), atol=1e-5)

# Edge case: batch size 1 -- the "estimate" is just that one example's own gradient.
theta2 = torch.tensor([[0.0], [0.0]])
grads2 = torch.tensor([[5.0], [-3.0]])
theta2_new = minibatch_sgd_step(theta2, grads2, lr=0.5)
assert torch.allclose(theta2_new, torch.tensor([[-2.5], [1.5]]), atol=1e-5)
```
