+++
slug = "vector-norm"
review = "draft"
name = "A norm is any function assigning vectors a non-negative 'size' obeying a short list of rules (zero only for the zero vector, scales linearly, satisfies the triangle inequality). Unqualified, 'the norm' of a vector means its Euclidean (L2) length — the ordinary notion of distance from the origin, generalized to n dimensions."
roots = "Euclidean length is ancient (Pythagoras); the axiomatic study of norms and normed vector spaces is due to Stefan Banach, 1922."
code = ["vector-norm"]

[paper]
title = "Sur les operations dans les ensembles abstraits et leur application aux equations integrales"
authors = ["Stefan Banach"]
venue = "Fundamenta Mathematicae, vol. 3"
year = 1922
arxiv = ""
doi = "10.4064/fm-3-1-133-181"
url = ""

[viz]
primitive = "shape"
[viz.params]
op = "reduce"
[[viz.params.tensors]]
name = "v"
shape = ["n"]
dims = ["n"]
[[viz.params.tensors]]
name = "‖v‖₂"
shape = [1]

[[cards]]
type = "fact"
front = "Who formalized the general, axiomatic notion of a vector norm, and when?"
back = "Stefan Banach, in 1922, as part of founding the study of normed vector spaces — though the specific L2 (Euclidean) length itself is far older."

[[cards]]
type = "name"
front = "Why 'norm'?"
back = "A norm is any function assigning vectors a non-negative 'size' that obeys a short list of rules (zero only for the zero vector, scales linearly, satisfies the triangle inequality). Unqualified, 'the norm' means the L2 (Euclidean) norm."

[[cards]]
type = "formula"
front = "‖v‖₂ = ▢"
back = "$\\sqrt{\\sum_i v_i^2}$ (equivalently $\\sqrt{v \\cdot v}$)"

[[cards]]
type = "shape"
front = "`v` has shape (n,). What is the shape of `‖v‖₂`?"
back = "() — a single number (a 0-dimensional tensor), not a vector."

[[cards]]
type = "predict"
front = "Predict: concatenate a = (3, 4) and b = (0, 12) into one length-4 vector. Is its norm 5 + 12 = 17, or something else?"
back = "Something else: 13. Norms of a concatenation combine as sqrt(‖a‖² + ‖b‖²) = sqrt(25 + 144) = 13, not by adding the norms directly."

[[cards]]
type = "code"
front = "Implement the L2 norm of a vector, using only elementwise multiply, sum, and sqrt."
exercise = "l2-norm"
back = "sqrt((v * v).sum()) — square every entry, sum them, take one square root."
+++

## Explain

You already know the dot product of a vector with itself, $v \cdot v = \sum_i v_i^2$ — a sum of squares. The **(Euclidean, or $L_2$) norm** of a vector is just the square root of that:
$$\|v\|_2 = \sqrt{v \cdot v}$$
It's the vector's *length* — the everyday notion of distance from the origin, generalized to however many dimensions $v$ has. In 2D, $\|(3, 4)\|_2 = \sqrt{9+16} = 5$, the familiar 3-4-5 triangle.

A norm is any function that behaves like a length ought to: it's never negative, it's exactly $0$ only for the zero vector, and scaling every entry of $v$ by a constant $c$ scales the norm by $|c|$: $\|c \cdot v\|_2 = |c| \cdot \|v\|_2$. ($L_2$ isn't the only norm — summing absolute values instead of squares gives the $L_1$ norm — but $L_2$ is by far the one you'll see most, and the only one used later in this module.)

One useful fact: a norm doesn't have to be computed over a single vector shaped $(n,)$. If you concatenate several vectors end to end into one long vector, its norm relates simply to the norms of the pieces — see Math below. That's exactly what lets you talk about "the norm of a gradient" even when a model's gradient isn't one tensor but dozens of separately-shaped ones, one per parameter: you can treat all of them, conceptually, as one enormous concatenated vector. You'll use exactly this in the next concept, to measure how large *all* of a model's gradients are at once.

## Math

**Definition.**
$$\|v\|_2 = \sqrt{\sum_{i=1}^n v_i^2} = \sqrt{v \cdot v}$$

**Non-negativity and scaling.** Since every term $v_i^2 \ge 0$, the sum under the square root is $\ge 0$, so $\|v\|_2 \ge 0$, with equality only when every $v_i = 0$. For a scalar $c$:
$$\|c v\|_2 = \sqrt{\sum_i (c v_i)^2} = \sqrt{c^2 \sum_i v_i^2} = |c| \cdot \|v\|_2$$

**Norm of a concatenation.** Let $v = [a; b]$ be the concatenation of $a \in \mathbb{R}^m$ and $b \in \mathbb{R}^k$ (so $v \in \mathbb{R}^{m+k}$). Its squared norm is a sum over *all* $m+k$ entries, which splits cleanly into the entries that came from $a$ and the entries that came from $b$:
$$\|v\|_2^2 = \sum_{i=1}^{m+k} v_i^2 = \sum_{i=1}^m a_i^2 + \sum_{j=1}^k b_j^2 = \|a\|_2^2 + \|b\|_2^2$$
$$\|v\|_2 = \sqrt{\|a\|_2^2 + \|b\|_2^2}$$
This generalizes to any number of pieces: the norm of a concatenation of several vectors is the square root of the *sum of their squared norms* — not the sum of their norms. (Check: $a=(3,4)$, $\|a\|_2=5$; $b=(0,12)$, $\|b\|_2=12$; concatenated, $\sqrt{5^2+12^2}=13$, not $5+12=17$.)

**Shape.** For $v$ with shape $(n,)$, $\|v\|_2$ is a single number — shape $()$, a 0-dimensional tensor.

## Try it

```python
def l2(v):
    return torch.sqrt((v * v).sum())

a = torch.tensor([3.0, 4.0])
b = torch.tensor([0.0, 12.0])
combined = torch.cat([a, b], dim=0)
print("‖a‖ =", l2(a).item(), " ‖b‖ =", l2(b).item())
print("‖concat‖ =", l2(combined).item(), " vs sqrt(‖a‖²+‖b‖²) =", torch.sqrt(l2(a) ** 2 + l2(b) ** 2).item())
```

## Exercises

### l2-norm
Implement the L2 norm of a 1-D vector.

```python
def vector_norm(v):
    ...  # your code
```
```python solution
def vector_norm(v):
    return torch.sqrt((v * v).sum(dim=-1))
```
```python test
v = torch.tensor([3.0, 4.0])
assert torch.allclose(vector_norm(v), torch.tensor(5.0))  # classic 3-4-5 triangle

# Zero vector: norm is exactly 0, not NaN.
z = torch.zeros(4)
assert torch.allclose(vector_norm(z), torch.tensor(0.0))

# Concatenating two vectors combines norms as sqrt(||a||^2 + ||b||^2), not ||a|| + ||b||.
a = torch.tensor([3.0, 4.0])       # ||a|| = 5
b = torch.tensor([0.0, 12.0])      # ||b|| = 12
combined = torch.cat([a, b], dim=0)
expected = torch.sqrt(torch.tensor(5.0) ** 2 + torch.tensor(12.0) ** 2)  # = 13
assert torch.allclose(vector_norm(combined), expected, atol=1e-4)
```
