+++
slug = "tensor-reduction"
review = "draft"
name = "A reduction collapses one axis of a tensor down to a single value per remaining slice, using some combining rule — sum, mean, max, and so on. \"Reduce\" is the general name computer science gives this pattern, wherever it shows up."
roots = "The fold/reduce pattern also appears in early Lisp (`reduce`, late 1950s); APL was the first array language to give it a dedicated operator applicable along any chosen axis of a multi-dimensional array."
code = ["tensor-reduction"]

[paper]
title = "A Programming Language"
authors = ["K. E. Iverson"]
venue = "John Wiley & Sons"
year = 1962
arxiv = ""
doi = ""       # VERIFY: this is a book, not a paper with a DOI; no DOI confirmed.
url = ""       # VERIFY: no canonical URL confirmed from a primary source.

[viz]
primitive = "shape"
[viz.params]
op = "reduce"
tensors = [
  { name = "x", shape = ["B", "T", "C"], dims = ["B", "T", "C"] },
  { name = "x.mean(dim=-1, keepdim=True)", shape = ["B", "T", 1], dims = ["B", "T", "reduced"] },
]

[[cards]]
type = "fact"
front = "`.sum(dim=...)`, `.mean(dim=...)`, and `.max(dim=...)` are all specific cases of one general operation. What's that operation called, and which language first gave it a dedicated operator over any axis of an array?"
back = "\"Reduce\" (collapse one axis to a single value with a combining rule). K. E. Iverson's APL (1962) was the first array language to give it its own operator, applicable along any chosen axis."

[[cards]]
type = "shape"
front = "`x` has shape (B, T, C). What is the shape of `x.sum(dim=-1, keepdim=True)`? What about `x.sum(dim=-1)` with no `keepdim`?"
back = "`keepdim=True`: (B, T, 1) — the reduced axis survives with size 1. Without it: (B, T) — that axis disappears entirely."

[[cards]]
type = "shape"
front = "Why does computing `mean` and `var` inside LayerNorm use `keepdim=True` instead of the default?"
back = "So the result, shape (B, T, 1), still broadcasts cleanly against the original (B, T, C) tensor for `x - mean`. Dropping the axis (shape (B, T)) wouldn't line up for broadcasting."

[[cards]]
type = "code"
front = "Implement `row_sum_and_max`: for a 2-D tensor, return the sum and the max along the last dim, each keeping its dim."
exercise = "tensor-reduction"
back = "`x.sum(dim=-1, keepdim=True)` and `x.max(dim=-1, keepdim=True).values` — `.max` returns a `(values, indices)` pair, and only `values` is a tensor of numbers."
+++

## Explain

A **reduction** takes a tensor and collapses one of its axes down to a single value per remaining slice, using some rule to combine the entries along that axis: add them up (`sum`), average them (`mean`), or keep the biggest (`max`). You already know shapes and indexing; a reduction is the operation that *changes* a shape by removing (or shrinking) one axis of it.

Every reduction takes a `dim` argument saying which axis to collapse. For a `(B, T, C)` tensor — batch, tokens, channels — `x.sum(dim=-1)` collapses the last axis (channels), giving one sum per token: shape `(B, T)`. `x.sum(dim=0)` would instead collapse the batch axis, summing corresponding entries across all B sequences.

There's one more knob worth knowing before you use these for real: `keepdim`. By default, the reduced axis vanishes entirely — `(B, T, C)` reduced over `dim=-1` becomes `(B, T)`. Pass `keepdim=True` and the axis survives with size `1` instead: `(B, T, 1)`. The values are identical either way; only the shape differs. That size-`1` axis matters because of broadcasting: a `(B, T, 1)` tensor lines up against the original `(B, T, C)` tensor for subtraction or division, while a `(B, T)` tensor does not.

`max` behaves slightly differently from `sum` and `mean`: since there can be ties, and since callers sometimes want to know not just the biggest value but *where* it was, `x.max(dim=-1)` returns a pair, `(values, indices)`, rather than a single tensor. `x.max(dim=-1, keepdim=True).values` gets you just the shape-`(B, T, 1)` tensor of maxima.

You've already met one pair of reductions without the name: the mean and variance from the previous concept are themselves reductions — averaging (and averaging squared deviations) over one axis of a vector. Up next, you'll see `sum`/`mean`/`max`-style reductions with `keepdim=True` used together for exactly that purpose, inside Layer Normalization.

## Math

A reduction over axis $j$ of a tensor with shape $(d_0, d_1, \ldots, d_{k-1})$ produces one output value for every combination of the *other* indices, by combining all $d_j$ values along axis $j$:

$$\text{sum}: \; y_{\ldots} = \sum_{i=1}^{d_j} x_{\ldots, i, \ldots} \qquad \text{mean}: \; y_{\ldots} = \frac{1}{d_j}\sum_{i=1}^{d_j} x_{\ldots, i, \ldots} \qquad \text{max}: \; y_{\ldots} = \max_{i=1}^{d_j} x_{\ldots, i, \ldots}$$

**Shape, without `keepdim`.** The output shape is the input shape with axis $j$ removed entirely:

$$(d_0, \ldots, d_{j-1}, d_j, d_{j+1}, \ldots, d_{k-1}) \;\longrightarrow\; (d_0, \ldots, d_{j-1}, d_{j+1}, \ldots, d_{k-1})$$

**Shape, with `keepdim=True`.** Axis $j$ is kept, but shrunk to size $1$ instead of removed:

$$(d_0, \ldots, d_{j-1}, d_j, d_{j+1}, \ldots, d_{k-1}) \;\longrightarrow\; (d_0, \ldots, d_{j-1}, 1, d_{j+1}, \ldots, d_{k-1})$$

For example, reducing a `(B, T, C)` tensor over `dim=-1` (the last axis, $j = 2$, $d_j = C$): without `keepdim`, the result is `(B, T)`; with `keepdim=True`, it's `(B, T, 1)`. The two are equal after `squeeze`/`unsqueeze` — no information is lost either way, only whether the axis is explicitly present.

## Try it

```python
x = torch.tensor([[1.0, 2.0, 3.0], [4.0, -1.0, 0.0]])
print("sum keepdim=True: ", x.sum(dim=-1, keepdim=True).shape, x.sum(dim=-1, keepdim=True))
print("sum keepdim=False:", x.sum(dim=-1).shape, x.sum(dim=-1))
print("max keepdim=True: ", x.max(dim=-1, keepdim=True).values)
print("mean over dim=0:  ", x.mean(dim=0))
```

## Exercises

### tensor-reduction
Implement `row_sum_and_max` for a 2-D tensor: the sum and the max along the last dim, each keeping its dim.

```python
def row_sum_and_max(x):
    ...  # return (sum, max), each shape (rows, 1)
```
```python solution
def row_sum_and_max(x):
    s = x.sum(dim=-1, keepdim=True)
    m = x.max(dim=-1, keepdim=True).values
    return s, m
```
```python test
x = torch.tensor([[1.0, 2.0, 3.0], [4.0, -1.0, 0.0]])
s, m = row_sum_and_max(x)
assert s.shape == (2, 1)
assert m.shape == (2, 1)
assert torch.allclose(s, torch.tensor([[6.0], [3.0]]))
assert torch.allclose(m, torch.tensor([[3.0], [4.0]]))

# Edge case: a single-element row reduces to itself for both sum and max.
x2 = torch.tensor([[5.0]])
s2, m2 = row_sum_and_max(x2)
assert torch.allclose(s2, torch.tensor([[5.0]]))
assert torch.allclose(m2, torch.tensor([[5.0]]))
```
