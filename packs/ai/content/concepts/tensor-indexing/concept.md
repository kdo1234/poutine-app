+++
slug = "tensor-indexing"
review = "draft"
name = "Tensor indexing and slicing is Python's list-slicing syntax (`a[start:stop]`) applied to tensors, extended to work along any axis. The name and the `a[i:j]` syntax carry over directly from NumPy's `ndarray`, which is what popularized slice notation for n-dimensional numerical arrays; PyTorch tensors copied it so code that already knew NumPy would feel familiar."
roots = "List slicing is a general Python idiom; NumPy (Oliphant, 2006) is what made slice syntax standard for n-dimensional numerical arrays, and PyTorch tensors adopted it directly."
code = ["tensor-indexing"]

[paper]
title = "A Guide to NumPy"
authors = ["Travis E. Oliphant"]
venue = "Trelgol Publishing"
year = 2006
arxiv = ""
doi = ""       # VERIFY: self-published book; no DOI is commonly cited for it.
url = ""       # VERIFY: no single canonical URL confirmed from primary sources.

[viz]
primitive = "shape"
[viz.params]
tensors = [
  { name = "data", shape = ["N"], dims = ["N"] },
  { name = "data[i:i+T]", shape = ["T"], dims = ["T"] },
]
op = "index"

[[cards]]
type = "shape"
front = "`data` has shape `(N,)`. What's the shape of `data[i:i + block_size]`?"
back = "(block_size,) — a 1-D slice, exactly block_size elements long, regardless of where it starts."

[[cards]]
type = "shape"
front = "You stack five slices, each of shape `(block_size,)`, with `torch.stack([...])`. What shape comes out?"
back = "(5, block_size) — stacking adds a new leading dimension, one row per slice."

[[cards]]
type = "fact"
front = "Where did the `a[i:j]` slicing syntax for n-dimensional numerical arrays come from?"
back = "NumPy's ndarray (Travis Oliphant, 2006), which generalized Python's built-in list-slicing syntax to any number of axes."

[[cards]]
type = "code"
front = "Complete `windows` so it slices out a length-`block_size` window starting at each given index and stacks them into one tensor."
exercise = "windows"
back = "One `data[i:i + block_size]` slice per start index, then `torch.stack` the list — stacking turns a Python list of same-shape tensors into one tensor with a new leading dimension."
+++

## Explain

A tensor slice works exactly like a Python list slice: `data[start:stop]` returns the elements from `start` up to (not including) `stop`. The difference from a plain list is that a tensor slice is still a tensor — same dtype, same rules for shape — so it can immediately be indexed again, stacked with other slices, or fed into a computation.

`data[i:i + block_size]` pulls out a fixed-length window starting at position `i`: a 1-D tensor of shape `(block_size,)`, no matter where `i` lands (as long as there's room). This is exactly how a long stream of token ids gets cut into fixed-length chunks a model can process — one window per training example.

A single window isn't a training example by itself, though — a model expects many at once. `torch.stack([w1, w2, w3])` takes a Python list of tensors that all share one shape and produces a single tensor with a new leading dimension: three windows of shape `(block_size,)` become one tensor of shape `(3, block_size)`. Stacking is bookkeeping, not computation — the numbers themselves don't change, they just get collected under one shape.

Negative-style slicing works too: `data[-n:]` means "the last `n` elements," useful for held-out data at the end of a stream. Indexing a single element (`data[i]`) drops a dimension entirely and returns a 0-D scalar tensor rather than a length-1 tensor — worth remembering, since it's a common source of shape surprises.

In the reference model, slicing and stacking are exactly how `get_batch` (a later concept) turns a handful of start positions into a proper `(B, T)` input tensor: slice a window at each position, then stack the windows.

## Math

Slicing `data[i:i + T]` on a tensor of shape `(N,)` is valid whenever $0 \le i$ and $i + T \le N$ — otherwise the slice silently comes up short rather than erroring, so callers need to pick `i` so a full window fits.

Stacking $k$ tensors, each of shape $(T,)$, produces one tensor of shape $(k, T)$:

$$\underbrace{(T,), (T,), \dots, (T,)}_{k \text{ tensors}} \;\xrightarrow{\texttt{torch.stack}}\; (k, T)$$

Every input to `torch.stack` must have the *same* shape — it adds a new axis of size $k$ in front, it doesn't reconcile mismatched shapes (that's what broadcasting, a later concept, is for).

## Try it

```python
import lab

data = torch.arange(20)
starts = [0, 4, 9]
for block_size in (3, 5, 8):
    windows = torch.stack([data[i:i + block_size] for i in starts])
    print("block_size", block_size, "->", tuple(windows.shape))
lab.show(windows, "windows (block_size=8)")
```

## Exercises

### windows
Given a 1-D tensor `data` and a list of start indices, extract a length-`block_size` window at each start and stack the results.

```python
def windows(data, starts, block_size):
    ...  # your code
```
```python solution
def windows(data, starts, block_size):
    return torch.stack([data[i:i + block_size] for i in starts])
```
```python test
data = torch.arange(0, 10)  # [0, 1, ..., 9]
out = windows(data, [0, 3, 6], 4)
assert out.size() == (3, 4)
assert out.tolist() == [[0, 1, 2, 3], [3, 4, 5, 6], [6, 7, 8, 9]]

# Edge case: a single window spanning the whole tensor (start=0, full length).
whole = windows(data, [0], 10)
assert whole.size() == (1, 10)
assert whole.tolist() == [data.tolist()]
```
