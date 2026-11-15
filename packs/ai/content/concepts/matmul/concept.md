+++
slug = "matmul"
review = "draft"
name = "Matrix multiplication: many dot products computed at once. Line up matrix A's rows against matrix B's columns, take the dot product of every (row, column) pair, and arrange the results into a new matrix. It's the single operation nn.Linear, attention scores, and almost every other step of GPT-2 are built from."
code = ["matmul"]

[paper]
title = "A Memoir on the Theory of Matrices"
authors = ["Arthur Cayley"]
venue = "Philosophical Transactions of the Royal Society of London, vol. 148"
year = 1858
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "shape"
[viz.params]
op = "matmul"

[[viz.params.tensors]]
name = "A"
shape = [2, 3]
dims = ["m", "k"]

[[viz.params.tensors]]
name = "B"
shape = [3, 4]
dims = ["k", "n"]

[[viz.params.tensors]]
name = "A @ B"
shape = [2, 4]
dims = ["m", "n"]

[[cards]]
type = "fact"
front = "Who formalized matrices and matrix multiplication as their own algebraic objects, and when?"
back = "Arthur Cayley, in his 1858 \"A Memoir on the Theory of Matrices\" — treating a matrix as a single thing you can add, multiply, and invert, not just a grid of coefficients."

[[cards]]
type = "name"
front = "Matrix multiplication isn't \"multiply the matching entries\" (that has its own name, the Hadamard product). What is it instead?"
back = "Each output entry $(AB)_{ij}$ is the dot product of row $i$ of $A$ with column $j$ of $B$ — matmul is many dot products, arranged into a grid, not one multiply per matching position."

[[cards]]
type = "formula"
front = "For $A \\in \\mathbb{R}^{m \\times k}$ and $B \\in \\mathbb{R}^{k \\times n}$: $(AB)_{ij} = ▢$"
back = "$\\displaystyle\\sum_{p=1}^{k} A_{ip} B_{pj}$ — the dot product of $A$'s row $i$ and $B$'s column $j$."

[[cards]]
type = "shape"
front = "`A` has shape `(3, 4)` and `B` has shape `(4, 5)`. What shape is `A @ B`? What happens to the `4`?"
back = "`(3, 5)`. The inner dimension (`4`) has to match on both sides, and it disappears in the result — it's the axis each dot product sums over."

[[cards]]
type = "predict"
front = "`A` has shape `(3, 4)` and `B` has shape `(5, 6)`. What happens when you compute `A @ B`?"
back = "It fails at runtime: the inner dimensions (`4` and `5`) don't match, so there's no shared axis to take dot products along."

[[cards]]
type = "code"
front = "Implement `check_matmul(a, b)` as a plain `a @ b`, and see what real matrix multiplication actually returns."
exercise = "matmul-shape"
back = "`return a @ b` — the shape and values come from PyTorch's batched matrix multiply, which is exactly Cayley's row-times-column rule underneath."
+++

## Explain

You just met the dot product: multiply two same-length vectors component-wise, sum the results, get one number. Matrix multiplication is that same operation done many times at once, arranged into a grid.

Take a matrix $A$ with shape $(m, k)$ — think of it as $m$ row-vectors, each of length $k$ — and a matrix $B$ with shape $(k, n)$ — $n$ column-vectors, each also length $k$. Matmul pairs every row of $A$ with every column of $B$ and takes their dot product. Row $i$ of $A$ dotted with column $j$ of $B$ becomes entry $(i, j)$ of the output. With $m$ rows and $n$ columns to pair up, the result has shape $(m, n)$.

The requirement that both dot products have matching length is exactly why the *inner* dimensions of $A$ and $B$ must agree ($k$ on both sides) — there's nothing to line up otherwise. That shared dimension is consumed by the sum and doesn't appear in the output shape at all; only the two *outer* dimensions, $m$ and $n$, survive into the result.

Order matters, too, in a way plain multiplication doesn't: $AB$ and $BA$ generally aren't even the same shape, let alone the same values, so you can't casually swap the two sides the way you can with ordinary numbers.

You'll meet this operation constantly from here on: `nn.Linear` (next) applies one matrix multiply per layer, and computing how much every token should attend to every other token is one big batched matmul. PyTorch's `@` operator (and `torch.matmul`) also work on tensors with extra leading batch dimensions — `(B, T, C) @ (C, D)` and beyond — but the rule at the core is always the same row-times-column dot product you just learned.

## Math

**Definition.** For $A \in \mathbb{R}^{m \times k}$ and $B \in \mathbb{R}^{k \times n}$, the product $C = AB \in \mathbb{R}^{m \times n}$ has entries

$$C_{ij} = \sum_{p=1}^{k} A_{ip} B_{pj}$$

Each entry is a dot product: row $i$ of $A$ (a length-$k$ vector) against column $j$ of $B$ (also length-$k$).

**Why the inner dimension must match.** A dot product is only defined between two vectors of equal length (previous concept). Row $i$ of $A$ has length $k$ (A's column count); column $j$ of $B$ has length $k$ (B's row count) — matmul requires *A's columns* to equal *B's rows*, and that shared count is the one dimension that vanishes from the output.

**Shape.** $(m, k) \times (k, n) \to (m, n)$. Nothing about $m$ or $n$ constrains the other — only the inner $k$'s have to agree.

## Try it

```python
A = torch.arange(6, dtype=torch.float32).view(2, 3)   # (m=2, k=3)
B = torch.arange(12, dtype=torch.float32).view(3, 4)  # (k=3, n=4)
out = A @ B
print("A @ B shape:", tuple(out.shape))
print(out)

try:
    A @ torch.zeros(5, 2)  # inner dims 3 != 5
except RuntimeError as e:
    print("mismatched inner dim fails:", str(e)[:60])
```

## Exercises

### matmul-shape
Wrap `a @ b` in a function and confirm both the resulting shape and that mismatched inner dimensions fail loudly instead of silently producing garbage.

```python
def check_matmul(a, b):
    ...  # your code
```
```python solution
def check_matmul(a, b):
    return a @ b
```
```python test
a = torch.tensor([[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]])    # (2, 3)
b = torch.tensor([[1.0, 0.0], [0.0, 1.0], [1.0, 1.0]])  # (3, 2)
out = check_matmul(a, b)
assert tuple(out.shape) == (2, 2)
assert torch.allclose(out, torch.tensor([[4.0, 5.0], [10.0, 11.0]]))

# Edge case: mismatched inner dimensions must fail, not silently broadcast.
bad_b = torch.tensor([[1.0, 2.0]])  # (1, 2): inner dim 1 != 3
raised = False
try:
    check_matmul(a, bad_b)
except RuntimeError:
    raised = True
assert raised
```
