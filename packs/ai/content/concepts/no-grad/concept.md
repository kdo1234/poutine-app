+++
slug = "no-grad"
review = "draft"
name = "A context manager that turns off autograd's graph-recording for everything inside it: `with torch.no_grad(): ...` runs ordinary tensor math without building the bookkeeping `.backward()` needs, which is exactly what you want whenever you're only reading a result, never differentiating it."
code = ["no-grad"]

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
  { id = "w", label = "w", value = 3 },
  { id = "y", label = "w*2", value = 6 },
]
edges = [
  { from = "w", to = "y", op = "*2" },
]
stepper = "forward"

[[cards]]
type = "fact"
front = "`torch.no_grad()` is part of the same system as `.backward()` and `nn.Parameter`. Which paper describes that system, and when?"
back = "Paszke and colleagues' 2017 NIPS Autodiff Workshop paper on PyTorch's autograd."

[[cards]]
type = "name"
front = "Why does turning off gradient tracking need its own context manager, instead of just not calling `.backward()`?"
back = "Because autograd doesn't wait to see whether you'll call `.backward()`—by default it builds the graph (and keeps every intermediate activation alive to support it) for EVERY operation on a tensor that requires grad, as it happens. `no_grad()` stops that bookkeeping from being recorded at all, saving memory and time whenever you already know you won't need it."

[[cards]]
type = "predict"
front = "`w` is an `nn.Parameter`. You compute `y = w * 2` inside `with torch.no_grad():`, then try `y.backward()` outside the block. What happens?"
back = "It fails. Nothing about `y` records how it was produced—no graph was built for it at all—so there's nothing for `.backward()` to walk. Computing the identical `w * 2` OUTSIDE `no_grad()` supports `.backward()` normally."

[[cards]]
type = "code"
front = "Write a function that computes a value under `torch.no_grad()`, and confirm the result can't be backpropagated through."
exercise = "compute-under-no-grad"
back = "Wrap the computation in `with torch.no_grad(): ...`—the result is an ordinary tensor holding the right numbers, just with no graph behind it."
+++

## Explain

Every operation on a tensor that requires grad does two things at once: it computes the result, and it records how to differentiate that result, so `.backward()` has something to walk later. That recording costs memory (every intermediate activation has to stay alive, in case it's needed for the backward pass) and time—and it's pure waste whenever you're never going to call `.backward()` at all.

`estimate_loss`, which you'll write in the next concept, is exactly that situation: it runs the model forward on several batches purely to *read* the loss, never to train on it. `with torch.no_grad(): ...` tells autograd not to bother—every operation inside the block still computes its ordinary result, but none of them record a graph. The tensors that come out carry no memory of how they were produced, so there's nothing left to differentiate through afterward. Trying to call `.backward()` on one fails, even if every input that went into computing it required grad.

This is a *local* setting, not a permanent one: it only affects the operations that run textually inside the `with` block. The same computation run again outside the block builds its graph exactly as normal. That's why `estimate_loss` wraps only the batch-and-loss loop in `no_grad()`, and lets the training step right after it (which genuinely does need `.backward()`) run with gradient tracking back on, no extra code required.

The picture above shows exactly what changes: a tiny computation, `w -> w*2`, drawn with no `grad` value on either node at all—because under `no_grad()`, nothing ever gets one. Compare that to `pytorch-autograd`'s graph for the same kind of expression, where every node carried a `grad` filled in by `.backward()`.

## Math

**What changes, precisely.** For any tensor operation $y = f(x)$ where $x$ requires grad, autograd normally records a local derivative rule alongside computing $y$ itself. Inside `torch.no_grad()`, only the value is computed:

$$y = f(x) \quad \text{(no local rule recorded, regardless of whether } x \text{ requires grad)}$$

There is no formula for "the gradient of something computed under `no_grad()`"—the whole point is that no such thing gets built. Calling `.backward()` on $y$ afterward has no recorded path to walk back through, and fails.

**Scope.** The effect applies exactly to the textual extent of the `with` block—operations before or after it, even on the very same tensors, are unaffected:

$$a = w \cdot 2 \quad \text{(tracked)} \qquad \text{with no\_grad():} \; b = w \cdot 2 \; \text{(not tracked)} \qquad c = w \cdot 2 \quad \text{(tracked again)}$$

`a` and `c` support `.backward()`; `b` does not, even though all three compute the identical number from the identical `w`.

## Try it

```python
w = nn.Parameter(torch.tensor(3.0))
with torch.no_grad():
    y_no_grad = w * 2
y_tracked = w * 2
print("no_grad: value", y_no_grad.item(), "requires_grad", y_no_grad.requires_grad)
print("tracked: value", y_tracked.item(), "requires_grad", y_tracked.requires_grad)
y_tracked.backward()
print("w.grad after backward on the TRACKED copy:", w.grad.item())
# y_no_grad.backward() would raise -- no graph was ever recorded for it
```

## Exercises

### compute-under-no-grad
Write `compute_under_no_grad(w)`: compute `y = w * 2` inside `torch.no_grad()`, and return `y`.

```python
def compute_under_no_grad(w):
    ...  # your code
```
```python solution
def compute_under_no_grad(w):
    with torch.no_grad():
        y = w * 2
    return y
```
```python test
import torch.nn as nn

w = nn.Parameter(torch.tensor(3.0))
y = compute_under_no_grad(w)
assert y.item() == 6.0

# The result carries no graph: backpropagating through it fails.
raised = False
try:
    y.backward()
except Exception:
    raised = True
assert raised

# Edge case: the SAME computation outside no_grad supports backward() normally.
z = w * 2
z.backward()
assert w.grad.item() == 2.0
```
