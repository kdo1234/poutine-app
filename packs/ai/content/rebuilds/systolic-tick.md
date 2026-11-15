+++
id = "systolic-tick"
phase = 13
title = "One tick of a systolic array"
pages = ["tpu"]
hints = [
  "Cell (k, n) takes its input from its left neighbour's last-tick value; column 0 takes `left[k]` instead.",
  "It takes its partial sum from the cell above's last-tick value; row 0 starts from 0.",
  "No input means no sum (None). Otherwise pass on sum + input × W[k][n]. Build new grids; don't overwrite the old ones.",
]
+++

From memory, write `systolic_tick(xs, sums, W, left)`: one clock tick of a TPU's K × N weight-stationary systolic array. Cell (k, n) holds weight `W[k][n]`. `xs` and `sums` (K × N, `None` when empty) are the input and partial sum each cell held last tick. Inputs move one cell right, sums one cell down, and each busy cell does one multiply-add. `left[k]` enters row k. Return the new `(xs, sums)`.

```python
def systolic_tick(xs, sums, W, left):
    # xs, sums: K x N lists (None = empty); left: K inputs. Return (new xs, new sums).
    pass
```
```python solution
def systolic_tick(xs, sums, W, left):
    K, N = len(W), len(W[0])
    new_xs = [[None] * N for _ in range(K)]
    new_sums = [[None] * N for _ in range(K)]
    for k in range(K):
        for n in range(N):
            x = xs[k][n - 1] if n else left[k]
            s = sums[k - 1][n] if k else 0
            new_xs[k][n] = x
            new_sums[k][n] = None if x is None else s + x * W[k][n]
    return new_xs, new_sums
```
```python test
import parallelism as par

def run(X, W):
    """Feed X row by row, row k of the array k ticks late; collect the sums leaving the bottom."""
    M, K, N = len(X), len(W), len(W[0])
    xs, sums = [[None] * N for _ in range(K)], [[None] * N for _ in range(K)]
    C, ready = [[None] * N for _ in range(M)], [[None] * N for _ in range(M)]
    for t in range(M + K + N - 2):
        out = systolic_tick(xs, sums, W, [par.feed(X, t - k, k) for k in range(K)])
        assert out is not None, "return (new xs, new sums)"
        xs, sums = out
        for n in range(N):
            if sums[K - 1][n] is not None:
                C[t - (K - 1) - n][n], ready[t - (K - 1) - n][n] = sums[K - 1][n], t + 1
    return C, ready

xs, sums = systolic_tick([[None] * 2 for _ in range(2)], [[None] * 2 for _ in range(2)], [[2, 3], [4, 5]], [7, None])
assert xs == [[7, None], [None, None]] and sums == [[14, None], [None, None]], \
    f"tick 1: only cell (0, 0) is busy, 0 + 7 x 2 = 14; got {xs}, {sums}"
X, W = [[1, 2, 3], [4, 5, 6], [7, 8, 9]], [[1, 0, 2], [0, 1, 0], [1, 1, 1]]
C, ready = run(X, W)
assert C == par.systolic_matmul(X, W)[0], f"C = X @ W: take the input from the left and the sum from above, both from LAST tick; got {C}"
assert ready == [[3, 4, 5], [4, 5, 6], [5, 6, 7]], "output (m, n) leaves at tick m + n + 3: a diagonal wave, 7 ticks in all"
X2, W2 = [[1, -1], [2, 0], [0, 3], [1, 1]], [[1, 2, 0], [3, -1, 1]]
assert run(X2, W2)[0] == [[sum(X2[m][k] * W2[k][n] for k in range(2)) for n in range(3)] for m in range(4)]
```
