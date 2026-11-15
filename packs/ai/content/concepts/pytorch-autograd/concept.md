+++
slug = "pytorch-autograd"
review = "draft"
name = "'Auto' because you never write a single derivative by hand: every operation you call on a tensor with gradients enabled records how to differentiate itself, and `.backward()` chains those local rules together automatically — precisely the graph walk you just implemented by hand in micrograd."
code = ["pytorch-autograd"]

[paper]
title = "Automatic Differentiation in PyTorch"
authors = ["Adam Paszke", "et al."]
venue = "NIPS 2017 Autodiff Workshop"
year = 2017
arxiv = ""     # NIPS 2017 Autodiff Workshop paper; no arXiv listing found (confirmed via arXiv API search)
doi = ""       # workshop paper, not indexed on Crossref
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "w", label = "w", value = 2, grad = 16 },
  { id = "x", label = "x", value = -3, grad = -16 },
  { id = "a", label = "w*x", value = -6, grad = -8 },
  { id = "b", label = "a+w", value = -4, grad = -8 },
  { id = "y", label = "b^2", value = 16, grad = 1 },
]
edges = [
  { from = "w", to = "a", op = "*" },
  { from = "x", to = "a", op = "*" },
  { from = "a", to = "b", op = "+" },
  { from = "w", to = "b", op = "+" },
  { from = "b", to = "y", op = "^2" },
]
stepper = "backward"

[[cards]]
type = "fact"
front = "Which paper introduced PyTorch's `autograd`, and when?"
back = "Adam Paszke and colleagues, 'Automatic Differentiation in PyTorch,' at the NIPS 2017 Autodiff Workshop."

[[cards]]
type = "name"
front = "How is calling `loss.backward()` in PyTorch related to calling `.backward()` on a micrograd `Value`?"
back = "Exactly the same algorithm: build a graph of operations as you go, walk it in reverse topological order, accumulate `.grad` at every leaf via the chain rule. PyTorch just does it over whole tensors instead of individual floats, in fast compiled code instead of pure Python."

[[cards]]
type = "shape"
front = "A parameter tensor `w` has shape `(4, 8)`. After `loss.backward()`, what shape is `w.grad`?"
back = "`(4, 8)` — identical to `w`'s own shape. Every parameter's `.grad` is one gradient number per number in the parameter, never a different shape."

[[cards]]
type = "predict"
front = "You call `loss.backward()` twice in a row on two different batches, without calling `optimizer.zero_grad()` in between. What happens to each parameter's `.grad`?"
back = "It isn't replaced by the second call — `.grad` accumulates, so it ends up as the SUM of both backward passes' gradients. That's exactly why the training loop calls `optimizer.zero_grad(set_to_none=True)` before every `loss.backward()`."

[[cards]]
type = "code"
front = "Build two `nn.Parameter` leaves and use `.backward()` to get their gradients."
exercise = "autograd-grad-check"
back = "Wrap each starting value in `nn.Parameter(torch.tensor(...))`, compute the expression as ordinary tensor arithmetic, call `.backward()` on the scalar result, then read `.grad` off each leaf."
+++

## Explain

Micrograd's `Value` class did everything by hand, one Python float at a time. PyTorch's `autograd` is the same idea, industrial-strength: instead of a `Value` wrapping one number, a tensor wraps a whole array, and every tensor created with gradients enabled — an `nn.Parameter`, or anything computed from one — silently builds the same kind of graph, with the same kind of closures, as you go.

The trigger is different, but the mechanism isn't. Where you wrote `out._backward = _backward` by hand, every torch operation (`+`, `*`, `@`, `tanh`, ...) does that automatically, in compiled code, the moment it runs. Where you called `.backward()` on your own `Value`, PyTorch's `loss.backward()` does the identical reverse-topological walk — just over whatever graph of tensors produced that scalar `loss`, however large.

Two operational details matter for training, both visible in the reference training loop. First, `.grad` accumulates (`+=`), exactly like `Value.grad` did — call `.backward()` twice without resetting and you get the SUM of both backward passes, not the second one alone. That's why every step starts with `optimizer.zero_grad(set_to_none=True)`: clear every parameter's `.grad` before this step's backward pass adds into it. Second, `.grad` always has the exact same shape as the parameter it belongs to — one number per number, matching `nn.Parameter`'s own shape, whether that's a single scalar or a `(4, 8)` weight matrix.

None of this needs a new algorithm from you. `loss.backward()` fills every parameter's `.grad` with $\partial(\text{loss})/\partial(\text{parameter})$ using the exact chain rule you implemented in micrograd — just walking a bigger graph, over tensors instead of floats, in C++ instead of Python.

## Math

**Leaf tensors.** An `nn.Parameter` is a leaf of the graph — autograd's starting point for accumulating gradients, exactly like a `Value` you construct directly rather than one produced by an operation.

**The graph, built implicitly.** Every operation on a tensor with gradients enabled (or produced from one) records its inputs and its local derivative rule — the same `_backward`-closure idea from micrograd, now built into the operation itself instead of written by hand.

**Backward.** For a scalar `loss`, `loss.backward()` sets $\partial(\text{loss})/\partial(\text{loss}) = 1$ and walks the recorded graph in reverse topological order, exactly as in the Math section of *backpropagation*, writing each leaf's total into its `.grad` attribute:

$$p.\text{grad} \mathrel{+}= \frac{\partial\, \text{loss}}{\partial p} \quad \text{for every leaf } p$$

**Accumulation.** Because `.grad` is a `+=` accumulator (never overwritten), $N$ calls to `.backward()` without a reset between them leave `p.grad` equal to the SUM of all $N$ backward passes' contributions — never just the most recent one. `optimizer.zero_grad(set_to_none=True)` resets every parameter's `.grad` to `None` (rebuilt as zero on the next backward) so each training step starts from a clean accumulator.

**Shape.** For any parameter $p$ with shape $s$, `p.grad` also has shape $s$ — the gradient is one real number per entry of $p$, not a summary statistic.

## Try it

```python
w = nn.Parameter(torch.tensor(2.0))
x = nn.Parameter(torch.tensor(-3.0))
y = (w * x + w) ** 2
y.backward()
print("first backward:", w.grad.item(), x.grad.item())

y2 = (w * x + w) ** 2
y2.backward()   # no zero_grad() in between -- grad ACCUMULATES
print("after second backward (no zero_grad):", w.grad.item())
```

## Exercises

### autograd-grad-check
Build `w` and `x` as `nn.Parameter` leaves, compute `y = (w * x + w) ** 2`, call `y.backward()`, and return `(w.grad, x.grad)` as plain floats.

```python
import torch.nn as nn

def wx_grad(w0, x0):
    ...  # your code: build nn.Parameter leaves from w0, x0, compute y = (w*x + w)**2,
         # call y.backward(), return (w.grad.item(), x.grad.item())
```
```python solution
import torch.nn as nn

def wx_grad(w0, x0):
    w = nn.Parameter(torch.tensor(w0))
    x = nn.Parameter(torch.tensor(x0))
    y = (w * x + w) ** 2
    y.backward()
    return w.grad.item(), x.grad.item()
```
```python test
import torch.nn as nn

def num_grad(f, w0, x0, h=1e-4):
    dw = (f(w0 + h, x0) - f(w0 - h, x0)) / (2 * h)
    dx = (f(w0, x0 + h) - f(w0, x0 - h)) / (2 * h)
    return dw, dx

def f(w0, x0):
    return (w0 * x0 + w0) ** 2

gw, gx = wx_grad(2.0, -3.0)
nw, nx = num_grad(f, 2.0, -3.0)
assert abs(gw - nw) < 1e-2
assert abs(gx - nx) < 1e-2

# Edge case: w = 0 -- the gradient at this point is exactly 0 for both w and x,
# not undefined, even though y = (w*x + w)**2 involves w twice.
gw0, gx0 = wx_grad(0.0, -3.0)
assert abs(gw0 - 0.0) < 1e-4
```
