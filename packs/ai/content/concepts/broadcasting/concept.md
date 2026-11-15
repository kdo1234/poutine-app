+++
slug = "broadcasting"
review = "draft"
name = "A rule for combining tensors of different shapes without copying data: a smaller tensor is treated as if it were repeated along whichever axes it's missing or has size 1, until its shape matches the bigger one. \"Broadcasting\" a value means stretching it out to every position at once, the way a radio broadcast reaches every receiver from one transmitter."
roots = "The same shape-matching idea underlies APL's rank-polymorphic operators (Iverson, 1962), decades before NumPy."

[paper]
title = "Guide to NumPy"
authors = ["Travis E. Oliphant"]
venue = "Trelgol Publishing (self-published)"
year = 2006
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "shape"
[viz.params]
tensors = [
  { name = "x", shape = ["B", "C"], dims = ["B", "C"] },
  { name = "bias", shape = ["C"], dims = ["C"] },
  { name = "x + bias", shape = ["B", "C"], dims = ["B", "C"] },
]
op = "broadcast"

[[cards]]
type = "fact"
front = "Where does tensor broadcasting, as GPT-2's code uses it, come from?"
back = "NumPy (2006) formalized the rule for array languages generally; the same idea traces back further to APL's rank-polymorphic operators (Iverson, 1962)."

[[cards]]
type = "name"
front = "Why \"broadcasting\"?"
back = "Like a radio broadcast reaching every receiver from a single transmitter, a broadcast tensor's values reach every position along the axes it's missing — one row is used everywhere, without being copied."

[[cards]]
type = "shape"
front = "`x` has shape `(B, C)`, `bias` has shape `(C,)`. Can `x + bias` run, and if so what shape comes out?"
back = "Yes. Comparing from the right, `C` matches `C`, and `bias` is simply missing a leading `B` axis — broadcasting inserts it, reusing the same `bias` vector for every row of `x`. Result: `(B, C)`."

[[cards]]
type = "shape"
front = "Can a `(T, C)` tensor broadcast against a `(B, T, D)` tensor when `C != D`?"
back = "No. Broadcasting only inserts missing axes or stretches axes that are size 1 — it never resizes a mismatched, non-1 axis. `C` and `D` must be equal (or one of them 1) or it's a shape error."

[[cards]]
type = "predict"
front = "You have `a` with shape `(5, 1)` and `b` with shape `(1, 4)`. What shape does `a + b` produce?"
back = "`(5, 4)`. Each size-1 axis stretches to match the other tensor's size along that axis — `a` broadcasts across columns, `b` broadcasts across rows, and the result covers every combination."

[[cards]]
type = "code"
front = "Add a `(C,)` vector to every row of a `(B, C)` tensor using broadcasting."
exercise = "broadcast-add"
back = "Plain `+` already broadcasts: `x + bias` treats the missing leading `B` axis of `bias` as \"repeat for every row,\" no explicit reshape or copy needed."
+++

## Explain

You've already seen two vectors of *different* lengths refuse to add — there's no rule for lining up a length-4 vector against a length-5 one, so it's a shape error. Broadcasting is a precise relaxation of that rule: certain shape *mismatches* are still allowed, by treating the smaller tensor as if it were repeated along whichever axes it's missing.

The rule compares two tensors' shapes **from the right**, one axis at a time. Two axes are compatible if they're equal, or if either one is `1` (a missing axis on the shorter tensor counts as `1` too). Wherever an axis is `1` or absent on one side, that side's values are reused across every position along that axis on the other side — logically repeated, though nothing is actually copied in memory.

A common case: `x` is a batch of vectors, shape `(B, C)` — one row per example — and `bias` is a single vector, shape `(C,)`, meant to be added to *every* row. Comparing from the right, the `C` axes match directly, and `bias` is simply missing the leading `B` axis. Broadcasting fills that gap: `x + bias` adds the same `bias` vector to each of the `B` rows, producing `(B, C)`, with no reshape and no `B` copies of `bias` sitting in memory.

The same rule extends to more axes. A `(B, T, C)` tensor and a `(T, C)` tensor combine the same way — `C` matches `C`, `T` matches `T`, and the missing leading `B` is filled in — giving `(B, T, C)`. You'll see this exact shape combination in the very next concept, when a table of per-position vectors gets added onto a batch of token vectors.

Broadcasting only ever *adds or stretches* size-1 axes — it never resizes a genuine mismatch. If two axes disagree and neither is `1`, it's still a shape error, exactly as it was for your two plain vectors; broadcasting widens what's *possible*, it doesn't remove the requirement that shapes ultimately line up.

## Math

**Rule.** To combine tensors $A$ and $B$, align their shapes at the right-hand (last) axis and compare going left. For each axis position, let $a$ and $b$ be the sizes (treating a missing axis as size $1$). The axes are compatible iff $a = b$, or $a = 1$, or $b = 1$. The output size along that axis is $\max(a, b)$.

**Example.** $A = x$, shape $(B, C)$. $B = \text{bias}$, shape $(C,)$, treated as $(1, C)$ once a missing leading axis is padded with $1$:

$$(B,\,C) \;\text{vs}\;(1,\,C) \;\Rightarrow\; \text{output } (\max(B,1),\,\max(C,C)) = (B, C)$$

The $C$ axes match exactly, and the size-$1$ axis on `bias` stretches up to $B$ — so it's valid, and the result keeps `bias` logically repeated $B$ times, once per row of $x$.

**Non-example.** $(T, C)$ vs. $(B, T, D)$ with $C \neq D$: right-aligning gives $C$ vs. $D$ at the last axis — neither equals the other, and neither is $1$. Incompatible; PyTorch raises a shape error rather than guessing which one is "right."

## Try it

```python
# A (C,) bias broadcasts across every row of a (B, C) batch -- the exact
# pattern GPT-2 uses to add position embeddings to every sequence at once.
x = torch.zeros(3, 4)
bias = torch.arange(4, dtype=torch.float32)
print("x + bias:\n", x + bias)

try:
    x + torch.zeros(5)  # last dim 5 != 4, and neither is 1: no rule to apply
except RuntimeError as e:
    print("mismatched last dim fails:", str(e)[:60])
```

## Exercises

### broadcast-add
Add a `(C,)` vector to every row of a `(B, C)` tensor via broadcasting — the same pattern (missing leading axis, filled in) that GPT-2's code leans on repeatedly.

```python
def add_bias(x, bias):
    ...  # x: (B, C), bias: (C,) -> (B, C)
```
```python solution
def add_bias(x, bias):
    return x + bias
```
```python test
x = torch.zeros(3, 4)                       # (B=3, C=4)
bias = torch.arange(4, dtype=torch.float32)  # (C=4,)

out = add_bias(x, bias)
assert out.shape == (3, 4)
# Every row must see the IDENTICAL bias vector added.
assert torch.allclose(out[0], bias)
assert torch.allclose(out[1], bias)
assert torch.allclose(out[2], bias)

# Edge case: mismatched, non-broadcastable last dim must fail, not silently truncate.
bad_bias = torch.zeros(5)  # C=5 != C=4
try:
    add_bias(x, bad_bias)
    raised = False
except RuntimeError:
    raised = True
assert raised
```
