+++
id = "tiled-loads"
phase = 11
title = "Tiled matrix multiply"
pages = ["memory-hierarchy", "tiled-matmul"]
hints = [
  "Loop over output tiles (rows r, columns c, stepping by t), then along the shared dimension s, also by t.",
  "At each step, load a t × t tile of A and one of B: that's 2 × t × t numbers loaded.",
  "Multiply the two tiles and ADD the result into C's tile; it builds up over the s steps.",
]
+++

From memory, write `tiled_matmul(A, B, t)`: C = A @ B for n × n matrices stored as lists of lists, computed one t × t output tile at a time, the way a thread block does it. Count the numbers loaded from main memory: each step loads one t × t tile of A and one of B into fast shared memory. Return `(C, loads)`. Assume t divides n.

```python
def tiled_matmul(A, B, t):
    # A, B: n x n lists of lists. Return (C, loads).
    pass
```
```python solution
def tiled_matmul(A, B, t):
    n = len(A)
    C = [[0.0] * n for _ in range(n)]
    loads = 0
    for r in range(0, n, t):
        for c in range(0, n, t):
            for s in range(0, n, t):
                a = [row[s:s + t] for row in A[r:r + t]]
                b = [row[c:c + t] for row in B[s:s + t]]
                loads += 2 * t * t
                for i in range(t):
                    for j in range(t):
                        C[r + i][c + j] += sum(a[i][x] * b[x][j] for x in range(t))
    return C, loads
```
```python test
A = [[1.0, 2.0, 0.0, -1.0], [0.0, 1.0, 3.0, 2.0], [2.0, 0.0, 1.0, 1.0], [1.0, -2.0, 1.0, 0.0]]
B = [[0.0, 1.0, 2.0, 1.0], [1.0, 1.0, 0.0, -1.0], [3.0, 0.0, 1.0, 2.0], [1.0, 2.0, -1.0, 0.0]]
want = [[sum(A[i][x] * B[x][j] for x in range(4)) for j in range(4)] for i in range(4)]
out = tiled_matmul(A, B, 2)
assert out is not None, "return (C, loads)"
C, loads = out
assert C == want, f"C must equal A @ B: add each tile product into C's tile; got {C}"
assert loads == 64, f"n = 4, t = 2: 4 output tiles x 2 steps x (4 + 4) numbers = 64; got {loads}"
for t in (1, 4):
    C, loads = tiled_matmul(A, B, t)
    assert C == want, f"t = {t}: wrong C"
    assert loads == 2 * 4 ** 3 // t, f"t = {t}: expected {2 * 4 ** 3 // t} loads (2n³ / t), got {loads}"
n = 8
C, loads = tiled_matmul([[1.0] * n] * n, [[1.0] * n] * n, 4)
assert C == [[8.0] * n] * n and loads == 2 * n ** 3 // 4 == 256, "bigger tiles, fewer loads: 256 for n = 8, t = 4"
```
