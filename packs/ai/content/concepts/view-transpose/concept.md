+++
slug = "view-transpose"
review = "draft"
name = "`view` reinterprets a tensor's existing memory as a new shape without copying data — it only works when the requested shape is compatible with the tensor's current strides (see Math). `transpose` swaps two dimensions by swapping their strides, also without copying — which is exactly why a transposed tensor's layout usually stops matching any valid view, and needs `.contiguous()` (an actual copy) before the next `.view()`."
code = ["view-transpose"]

[paper]
title = "A Guide to NumPy"
authors = ["Travis E. Oliphant"]
venue = "Trelgol Publishing"
year = 2006
arxiv = ""
doi = ""       # VERIFY: this is a self-published book with no DOI; left blank rather than guess.
url = ""

[viz]
primitive = "shape"
[viz.params]
op = "transpose"

[[viz.params.tensors]]
name = "q (or k, v)"
shape = ["B", "T", "nh", "hs"]
dims = ["B", "T", "nh", "hs"]

[[viz.params.tensors]]
name = "q.view(B, T, nh, hs).transpose(1, 2)"
shape = ["B", "nh", "T", "hs"]
dims = ["B", "nh", "T", "hs"]

[[cards]]
type = "shape"
front = "`q` has shape `(B, T, C)`, and `C = nh * hs`. What is the shape of `q.view(B, T, nh, hs)`, and does it copy any data?"
back = "`(B, T, nh, hs)` — same total number of elements, no data copied. `view` only changes the tensor's shape (and strides); it reinterprets the exact same underlying storage."

[[cards]]
type = "shape"
front = "`q.view(B, T, nh, hs)` has shape `(B, T, nh, hs)`. What shape does `.transpose(1, 2)` produce, and does it move any data?"
back = "`(B, nh, T, hs)` — dimensions 1 and 2 swap places. Like `view`, `transpose` moves no data; it swaps two entries of the tensor's *strides* (see Math), so the same storage is just read in a different order."

[[cards]]
type = "fact"
front = "After `x.transpose(1, 2)`, why does merging heads back together later need `.contiguous()` before another `.view()`?"
back = "`transpose` leaves the tensor non-contiguous — its strides no longer match the layout `view` requires. `.contiguous()` makes an actual copy in the new order; only then can `.view()` reinterpret it into a new shape."

[[cards]]
type = "code"
front = "Implement `split_heads(x, n_head)`: `(B, T, C) -> (B, n_head, T, C // n_head)`."
exercise = "split-heads"
back = "`x.view(B, T, n_head, hs).transpose(1, 2)`, with `hs = C // n_head`."
+++

## Explain

A tensor's shape is only half the story: turning an index like `x[i, j, k]` into one flat memory offset needs a rule, and that rule is the tensor's *strides* — one number per dimension, saying how many elements to skip to move by 1 along that dimension. `view` and `transpose` are two different, both data-free, ways of changing how a tensor's shape maps onto its existing storage.

`x.view(new_shape)` reinterprets the same underlying storage under a new shape without copying anything — it's essentially free. It only works when the new shape is compatible with the tensor's current strides (in practice: when the tensor is *contiguous*, laid out the way a brand-new tensor of that shape would be). In the reference model, `q.view(B, T, nh, hs)` splits the last dimension `C` into `nh` heads of size `hs`: no data moves, since `C = nh * hs` was already one contiguous run of numbers per token.

`x.transpose(1, 2)` swaps two dimensions — also without copying data — by swapping two entries of the strides tuple. After `q.view(B, T, nh, hs).transpose(1, 2)`, the result has shape `(B, nh, T, hs)`: every head's `(T, hs)` slice now sits next to the batch dimension, which is exactly what lets one batched matmul compute attention for every head at once (multi-head attention, next).

The catch: after a transpose, the strides no longer match any shape's default layout, so the tensor becomes *non-contiguous* — a later `.view()` on it raises an error unless `.contiguous()` runs first, actually copying the data into the new order. You'll see this exact pattern again when heads are merged back together after attention.

## Math

**Strides.** For a contiguous tensor of shape $(d_0, d_1, \dots, d_{n-1})$, the stride of dimension $i$ is the product of all dimensions to its right:

$$\mathrm{stride}_i = \prod_{j > i} d_j$$

Element $(i_0, \dots, i_{n-1})$ sits at flat offset $\sum_k i_k \cdot \mathrm{stride}_k$.

**Concretely**, for $x$ with shape $(B, T, nh, hs)$, contiguous strides are:

$$(\,T\cdot nh\cdot hs,\ \ nh\cdot hs,\ \ hs,\ \ 1\,)$$

**`view(B, T, nh, hs)`** on a `(B, T, C)` tensor with $C = nh \cdot hs$ needs no new memory: the last axis of size $C$ is already one run of $C$ contiguous numbers per $(B, T)$ position, so splitting it into $(nh, hs)$ with the strides above is just relabeling the same bytes.

**`transpose(1, 2)`** swaps dimensions 1 and 2 (shape *and* strides), giving shape $(B, nh, T, hs)$ with strides:

$$(\,T\cdot nh\cdot hs,\ \ hs,\ \ nh\cdot hs,\ \ 1\,)$$

No data moved — only the two middle stride entries swapped. But this sequence is no longer decreasing left to right ($hs < nh\cdot hs$ whenever $nh > 1$), which is exactly the definition of *non-contiguous*: there's no way to read this data off in flat, left-to-right order that matches the new shape. That's why `.contiguous()` — an explicit copy into the standard layout — is required before the next `.view()` can succeed.

## Try it

```python
B, T, C = 1, 3, 128  # this model's embedding width (n_embd)
x = torch.arange(0, B * T * C).view(B, T, C)
for nh in (1, 2, 4, 8):
    split = x.view(B, T, nh, C // nh).transpose(1, 2)
    print(f"nh={nh}: shape={tuple(split.shape)}, contiguous={split.is_contiguous()}")
back = split.transpose(1, 2).contiguous().view(B, T, C)
print("round-trip (split then merge) matches the original:", torch.equal(back, x))
```

## Exercises

### split-heads
Implement `split_heads`, the reshape that turns one wide `(B, T, C)` projection into `n_head` separate `(B, n_head, T, C // n_head)` heads.

```python
def split_heads(x, n_head):
    ...  # x: (B, T, C) -> (B, n_head, T, C // n_head)
```
```python solution
def split_heads(x, n_head):
    B, T, C = x.size()
    hs = C // n_head
    return x.view(B, T, n_head, hs).transpose(1, 2)
```
```python test
B, T, C, n_head = 2, 3, 4, 2
x = torch.arange(0, B * T * C).view(B, T, C)
out = split_heads(x, n_head)
assert out.size() == (B, n_head, T, C // n_head)

# transpose + view never move data: splitting into heads and merging back
# (via contiguous(), since transpose alone leaves the result non-contiguous)
# must recover the original tensor exactly.
merged = out.transpose(1, 2).contiguous().view(B, T, C)
assert merged.tolist() == x.tolist()

# Edge case: a single head is a reshape with no real splitting.
out1 = split_heads(x, 1)
assert out1.size() == (B, 1, T, C)
merged1 = out1.transpose(1, 2).contiguous().view(B, T, C)
assert merged1.tolist() == x.tolist()
```
