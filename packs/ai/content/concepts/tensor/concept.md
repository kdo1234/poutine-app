+++
slug = "tensor"
tier = "term"
review = "checked"
code = ["tensor"]

why = "Every number the model touches, from the id of 'cat' to its weights, lives in a tensor with a shape."
key_points = ["A tensor is a number grid with a shape and a dtype", "The number of values is the product of the shape", "Token ids are whole numbers (long); weights are decimals (float32)"]

[pretest]
question = "How many numbers does a tensor of shape (3, 4) hold?"
answer = "12: multiply the sizes in the shape."

[mistake]
wrong = "Shapes (3, 4) and (4, 3) are the same tensor, since both hold 12 numbers."
right = "Same count, different layout: (3, 4) is 3 rows of 4, (4, 3) is 4 rows of 3. Code expecting one breaks on the other."

[paper]
title = "PyTorch: An Imperative Style, High-Performance Deep Learning Library"
authors = ["Adam Paszke", "Sam Gross", "Soumith Chintala", "et al."]
venue = "Advances in Neural Information Processing Systems 32 (NeurIPS 2019)"
year = 2019
arxiv = "1912.01703"
doi = ""       # VERIFY: no DOI commonly cited for this NeurIPS proceedings paper; leave blank rather than guess.
url = ""

[viz]
primitive = "shape"
[viz.params]
tensors = [
  { name = "ids", shape = [6], dims = ["N"] },
  { name = "grid", shape = [3, 4], dims = ["rows", "cols"] },
]

[[cards]]
id = "name-pytorch-tensor-called-tensor"
type = "name"
front = "Why is a PyTorch tensor called a \"tensor\" if it ignores the physics meaning of the word?"
back = "Borrowed from 19th-century physics; here it just means a grid of numbers, any axes."

[[cards]]
id = "shape-tensor-has-shape-3"
type = "shape"
front = "A tensor has shape (3, 4). How many numbers does it hold, and what if it were (3, 4, 2)?"
back = "12 (3 × 4); with a third axis of 2 it holds 24 — always the product of the shape."

[[cards]]
id = "predict-id-cat-probability-like"
type = "predict"
front = "The id of \"cat\" and a probability like 0.66 are both tensors. Same dtype?"
back = "No — ids are `torch.long` (whole numbers); 0.66 needs `torch.float32` (decimals)."

[[explainers]]
title = "Tensors"
by = "PyTorch Tutorials"
url = "https://docs.pytorch.org/tutorials/beginner/basics/tensorqs_tutorial.html"
kind = "docs"
note = "Official hands-on tour: creating tensors, shape, dtype, device, indexing and joining."

[[explainers]]
title = "2.1. Data Manipulation"
by = "Dive into Deep Learning (Zhang, Lipton, Li, Smola)"
url = "https://d2l.ai/chapter_preliminaries/ndarray.html"
kind = "course"
note = "Gentle textbook intro to tensors, shapes, reshaping and broadcasting with runnable code."
+++

## In one sentence
A tensor is a grid of numbers with a shape and a dtype (number type); PyTorch, the Python library used here, stores everything in them.

## Picture it
Crates of cartons of eggs: one egg is a number, a carton is a row, a crate stacks cartons. Shape says how many at each level: `(3, 4)` is 3 cartons of 4 eggs. Breaks down where: real tensors go past 3 levels with nothing physical left to picture.

## How it works
A shape like `(6,)` means six numbers in a row (the comma just marks a one-axis shape); a one-axis tensor is also called a vector. `(3, 4)` means 3 rows of 4; more axes, more sizes. The dtype says what kind of number: `torch.long` for token ids (whole numbers), `torch.float32` for decimals like 0.66. `dim=-1` means "along the last axis" (−1 counts from the end); `keepdim=True` (keep dimension) keeps that axis as size 1 instead of dropping it.

## Worked example
Toy vocabulary: the 0, cat 1, sat 2, on 3, mat 4.
"the cat sat on the mat" → ids `[0, 1, 2, 3, 0, 4]`: shape `(6,)`, dtype `torch.long`.
Stack three rows of 4 ids: shape `(3, 4)`, holding 3 × 4 = 12 ids.
```python check
vocab = {"the": 0, "cat": 1, "sat": 2, "on": 3, "mat": 4}
ids = [vocab[w] for w in "the cat sat on the mat".split()]
assert ids == [0, 1, 2, 3, 0, 4] and len(ids) == 6
assert 3 * 4 == 12
```

## The name
- **tensor**: in machine learning, just a grid of numbers; the word was borrowed loosely from physics.
- **dimension**: means both "an axis" (a 3-axis tensor) and "a size" (a vector of 128 numbers is "128-dimensional").

## Try it
```python
import gpt2_reference as ref

for ids in ([], [5, 12, 0, 512, 3, 9], list(range(12))):
    t = ref.ids_to_tensor(ids)
    print(f"len={len(ids):>2} -> shape {tuple(t.shape)} dtype {t.dtype}")
# Change: add the list [0, 1, 2, 3, 0, 4]. Predict its shape before running.
```

## Break it
- Call `ref.ids_to_tensor([1.9, 2.1])` — what numbers land in the tensor, and why does `dtype=torch.long` cause that?
