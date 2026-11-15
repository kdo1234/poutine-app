+++
id = "tensor-parallel-mlp"
phase = 12
title = "Split an MLP across GPUs"
pages = ["collectives", "model-parallelism"]
hints = [
  "Cut A by columns and B by the matching rows: GPU i gets columns i·k to (i+1)·k of A and the same rows of B.",
  "Each GPU computes relu(x @ its A columns) @ its B rows. The ReLU sees whole numbers, not partial sums.",
  "One all-reduce: add the GPUs' results elementwise.",
]
+++

From memory, write `tensor_parallel_mlp(x, A, B, n_gpus)`: Megatron's split of the MLP `relu(x @ A) @ B` across `n_gpus` GPUs, with no talking between them until one all-reduce at the end. Matrices are lists of lists; `par.matmul(a, b)` and `par.relu(a)` are given. Assume `n_gpus` divides A's number of columns. Return the same result as the whole MLP on one GPU.

```python
import parallelism as par

def tensor_parallel_mlp(x, A, B, n_gpus):
    pass
```
```python solution
import parallelism as par

def tensor_parallel_mlp(x, A, B, n_gpus):
    k = len(A[0]) // n_gpus
    total = None
    for i in range(n_gpus):
        A_i = [row[i * k:(i + 1) * k] for row in A]
        B_i = B[i * k:(i + 1) * k]
        part = par.matmul(par.relu(par.matmul(x, A_i)), B_i)
        total = part if total is None else [[u + v for u, v in zip(r, s)] for r, s in zip(total, part)]
    return total
```
```python test
import parallelism as par
x, A, B = [[1, 2]], [[1, 0, 1, -1], [0, 1, 1, 0]], [[1, 0], [0, 1], [1, 1], [1, 0]]
got = tensor_parallel_mlp(x, A, B, 2)
assert got is not None, "return the MLP's output"
assert got == [[4, 5]], f"GPU 0 gives [1, 2], GPU 1 gives [3, 3]; the all-reduce adds them: [[4, 5]], got {got}"
x2 = [[1, -2, 3], [0, 1, -1]]
A2 = [[1, -1, 2, 0, 1, -2, 0, 1], [0, 2, -1, 1, 1, 0, -1, 2], [1, 0, 1, -2, 0, 1, 2, -1]]
B2 = [[1, 0], [0, 1], [2, -1], [1, 1], [-1, 2], [0, 3], [1, 0], [2, 2]]
for n in (1, 2, 4, 8):
    assert tensor_parallel_mlp(x2, A2, B2, n) == par.mlp(x2, A2, B2), f"{n} GPUs must match one GPU"
# Splitting A by rows (and x by columns) puts the ReLU on partial sums: 1 − 2 = −1 gives 0,
# but relu(1) + relu(−2) = 1.
assert tensor_parallel_mlp([[1, -1]], [[1, 1], [2, 2]], [[1], [1]], 2) == [[0]], \
    "cut A by columns, not rows: the ReLU must see whole sums"
```
