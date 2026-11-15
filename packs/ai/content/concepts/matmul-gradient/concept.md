+++
slug = "matmul-gradient"
review = "draft"
name = "The gradient of a matrix multiply is itself a pair of matrix multiplies — with the other input, transposed. That symmetry is why backprop through a Linear layer is cheap: no new operation is needed, only matmuls you already know how to compute."
code = []

[paper]
title = "Learning representations by back-propagating errors"
authors = ["David E. Rumelhart", "Geoffrey E. Hinton", "Ronald J. Williams"]
venue = "Nature, vol. 323, pp. 533-536"
year = 1986
arxiv = ""
doi = "10.1038/323533a0"
url = ""

[viz]
primitive = "shape"
[viz.params]
tensors = [
  { name = "X", shape = ["M", "K"], dims = ["M", "K"] },
  { name = "W", shape = ["K", "N"], dims = ["K", "N"] },
  { name = "Y = X @ W", shape = ["M", "N"], dims = ["M", "N"] },
  { name = "dL/dY", shape = ["M", "N"], dims = ["M", "N"] },
  { name = "dL/dX = dL/dY @ Wt", shape = ["M", "K"], dims = ["M", "K"] },
  { name = "dL/dW = Xt @ dL/dY", shape = ["K", "N"], dims = ["K", "N"] },
]
op = "matmul"

[[cards]]
type = "fact"
front = "Backprop through a matrix multiply doesn't come from a separate 1986 paper — whose result does it fall out of, the same one behind backpropagation itself?"
back = "Rumelhart, Hinton, and Williams (1986): once you have the general backpropagation algorithm, differentiating a matmul is just applying the chain rule to `Y = X @ W`, no extra machinery required."

[[cards]]
type = "formula"
front = "Y = X @ W. Given dL/dY, dL/dX = ▢"
back = "$\\dfrac{\\partial L}{\\partial Y}\\,W^{\\top}$"

[[cards]]
type = "formula"
front = "Y = X @ W. Given dL/dY, dL/dW = ▢"
back = "$X^{\\top}\\dfrac{\\partial L}{\\partial Y}$"

[[cards]]
type = "shape"
front = "X: (M, K), W: (K, N), Y = X @ W: (M, N). dL/dY has shape (M, N). What are the shapes of dL/dX and dL/dW?"
back = "dL/dX: (M, K) — same as X. dL/dW: (K, N) — same as W. Every gradient has the same shape as the tensor it's the gradient of."

[[cards]]
type = "predict"
front = "In a Linear layer, `weight` has shape (out, in) and is shared across a whole batch of B examples. Does `weight`'s gradient need one gradient tensor per example, or one gradient tensor total?"
back = "One total — `weight` is a single shared tensor, so every example's contribution (via `X^T @ dL/dY`) sums into ONE gradient tensor shaped exactly like `weight` itself, not a separate gradient per example."

[[cards]]
type = "code"
front = "Compute dL/dX and dL/dW from X, W, and an upstream gradient dY."
exercise = "matmul-grad-check"
back = "dL/dX = dY @ W.transpose(-2, -1); dL/dW = X.transpose(-2, -1) @ dY."
+++

## Explain

Every attention score and every linear layer output starts as a matrix multiply: `Y = X @ W`. Training needs the reverse question too — given how the loss changes per unit change in `Y` (that's `dL/dY`, arriving from whatever comes after the matmul in the graph), how does the loss change per unit change in `X` and in `W`?

The answer turns out to be two more matrix multiplies, using the SAME two matrices, transposed:

$$\frac{\partial L}{\partial X} = \frac{\partial L}{\partial Y}\,W^{\top} \qquad \frac{\partial L}{\partial W} = X^{\top}\frac{\partial L}{\partial Y}$$

No new operation is needed to backprop through a matmul — just matmul again, with a transpose. That's why frameworks don't need a special case for "gradient of a matmul": the forward operation and its backward rule are built from the same primitive.

Shapes make this easy to check without deriving anything: if $X$ is $(M, K)$ and $W$ is $(K, N)$, then $Y = X @ W$ is $(M, N)$, and so is $dL/dY$ — matching $Y$ exactly, as every gradient matches the shape of what it's a gradient of. $dL/dX$ must come out $(M, K)$ to match $X$: $(M, N) @ (N, K)$ (that's $dL/dY$ times $W^\top$) gives exactly that. $dL/dW$ must come out $(K, N)$ to match $W$: $(K, M) @ (M, N)$ (that's $X^\top$ times $dL/dY$) gives exactly that — the shapes alone tell you which matrix needs transposing, and on which side.

This is the mechanism behind every `nn.Linear` in the model getting trained: `weight` and any input `x` that touches it are related by a matmul, so `weight.grad` and the gradient flowing back to `x` are both computed this way, automatically, inside `loss.backward()`. When `x` is a batch of $B$ examples sharing one `weight`, `weight`'s gradient sums each example's contribution into one tensor shaped like `weight` itself — not one gradient per example.

## Math

**Setup.** $X$: $(M, K)$, $W$: $(K, N)$, $Y = XW$: $(M, N)$, with entries $Y_{ij} = \sum_k X_{ik}W_{kj}$. Given $dL/dY$ (shape $(M, N)$, from whatever used $Y$ downstream), find $dL/dX$ and $dL/dW$.

**Gradient w.r.t. $X$.** By the multivariable chain rule, entry $(i, k)$ of $dL/dX$ sums over every $Y_{ij}$ that $X_{ik}$ affects:

$$\frac{\partial L}{\partial X_{ik}} = \sum_j \frac{\partial L}{\partial Y_{ij}}\frac{\partial Y_{ij}}{\partial X_{ik}} = \sum_j \frac{\partial L}{\partial Y_{ij}} W_{kj} = \sum_j \frac{\partial L}{\partial Y_{ij}} (W^\top)_{jk}$$

The right side is exactly the $(i,k)$ entry of $\dfrac{\partial L}{\partial Y} W^\top$, so $\dfrac{\partial L}{\partial X} = \dfrac{\partial L}{\partial Y}W^\top$: $(M, N) @ (N, K) \to (M, K)$, matching $X$.

**Gradient w.r.t. $W$.** Symmetrically:

$$\frac{\partial L}{\partial W_{kj}} = \sum_i \frac{\partial L}{\partial Y_{ij}}\frac{\partial Y_{ij}}{\partial W_{kj}} = \sum_i X_{ik}\frac{\partial L}{\partial Y_{ij}} = \sum_i (X^\top)_{ki}\frac{\partial L}{\partial Y_{ij}}$$

The right side is the $(k,j)$ entry of $X^\top \dfrac{\partial L}{\partial Y}$, so $\dfrac{\partial L}{\partial W} = X^\top \dfrac{\partial L}{\partial Y}$: $(K, M) @ (M, N) \to (K, N)$, matching $W$.

**Batch note.** If $X$ is really $(B, M, K)$ (a batch), the same two formulas apply per-batch-element for $dL/dX$; $dL/dW$ additionally sums over the batch dimension, since one $W$ is shared by every example.

## Try it

```python
X = torch.tensor([[1.0, 2.0], [3.0, -1.0]], requires_grad=True)
W = torch.tensor([[0.5, -1.0], [1.0, 0.0]], requires_grad=True)
dY = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
Y = X @ W
loss = (Y * dY).sum()          # rigs the graph so dL/dY is exactly dY
loss.backward()

dX = dY @ W.transpose(-2, -1)
dW = X.transpose(-2, -1) @ dY
print("dL/dX matches autograd:", torch.allclose(dX, X.grad, atol=1e-5))
print("dL/dW matches autograd:", torch.allclose(dW, W.grad, atol=1e-5))
```

## Exercises

### matmul-grad-check
Implement `matmul_grad(X, W, dY)`: given `X`, `W`, and an upstream gradient `dY` (as if `Y = X @ W` fed into the rest of the loss), return `(dL/dX, dL/dW)` — without calling `.backward()`.

```python
def matmul_grad(X, W, dY):
    ...  # your code: return (dL/dX, dL/dW) using dY, without calling .backward()
```
```python solution
def matmul_grad(X, W, dY):
    dX = dY @ W.transpose(-2, -1)
    dW = X.transpose(-2, -1) @ dY
    return dX, dW
```
```python test
import torch.nn as nn

X = torch.tensor([[1.0, 2.0], [3.0, -1.0], [0.5, 0.5]])   # (M=3, K=2)
W = torch.tensor([[0.5, -1.0, 2.0], [1.0, 0.0, -0.5]])    # (K=2, N=3)
dY = torch.tensor([[1.0, 0.0, -1.0], [0.5, 0.5, 0.5], [-1.0, 1.0, 0.0]])  # arbitrary upstream grad, (M, N)

Xp = nn.Parameter(X.clone())
Wp = nn.Parameter(W.clone())
Y = Xp @ Wp
loss = (Y * dY).sum()      # rigs the graph so dL/dY is exactly dY (a standard autograd trick)
loss.backward()

dX, dW = matmul_grad(X, W, dY)
assert torch.allclose(dX, Xp.grad, atol=1e-4)
assert torch.allclose(dW, Wp.grad, atol=1e-4)

# Edge case: a single output column (N=1) -- shapes must come out right, not transposed.
W1 = W[:, :1]
dY1 = torch.tensor([[1.0], [0.0], [-1.0]])
dX1, dW1 = matmul_grad(X, W1, dY1)
assert dX1.shape == X.shape
assert dW1.shape == W1.shape
```
