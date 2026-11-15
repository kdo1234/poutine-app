+++
slug = "tiled-matmul"
tier = "core"
review = "checked"
code = ["tiled-matmul"]

why = "It lets GPT-2's MLP multiply reuse each number fetched from HBM many times, instead of fetching it again."
key_points = ["Load a tile of each matrix into shared memory once", "Each loaded number serves a whole row or column of outputs", "Tiles of size T cut main-memory reads T times"]

[pretest]
question = "Multiplying two 4 × 4 matrices in 2 × 2 tiles instead of one output at a time: how many main-memory reads?"
answer = "Half: 64 instead of 128."

[mistake]
wrong = "Tiling makes a matrix multiply do fewer multiply-adds."
right = "The multiply-adds stay the same; tiling cuts only the reads from HBM, by using each loaded number T times."

[paper]
title = "The cache performance and optimizations of blocked algorithms"
authors = ["Monica D. Lam", "Edward E. Rothberg", "Michael E. Wolf"]
venue = "ASPLOS IV (1991)"
year = 1991
arxiv = ""
doi = "10.1145/106972.106981"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0, 0, 1, 1], [0, 0, 1, 1], [2, 2, 3, 3], [2, 2, 3, 3]]
rowLabels = ["row 0", "row 1", "row 2", "row 3"]
colLabels = ["col 0", "col 1", "col 2", "col 3"]
caption = "C = A @ B cut into four 2 × 2 tiles (numbered 0–3), one thread block each. Tile 1 reads only rows 0–1 of A and columns 2–3 of B."

[[cards]]
id = "predict-tiles-16-16-instead"
type = "predict"
front = "Tiles of 16 × 16 instead of one output at a time: how many times fewer HBM reads?"
back = "16 times fewer: each loaded number is used 16 times."

[[cards]]
id = "shape-step-t-t-tiled"
type = "shape"
front = "One step of a T × T tiled multiply loads a tile of A and of B. How many numbers?"
back = "2 × T × T, e.g. 512 for T = 16."

[[cards]]
id = "why-must-block-call-syncthreads"
type = "why"
front = "Why must a block call `__syncthreads()` after loading its tiles?"
back = "So no thread reads a tile before every thread has finished loading it."

[[explainers]]
title = "How to Optimize a CUDA Matmul Kernel for cuBLAS-like Performance: a Worklog"
by = "Simon Boehm"
url = "https://siboehm.com/articles/22/CUDA-MMM#kernel-3-shared-memory-cache-blocking"
kind = "article"
note = "Kernel 3 adds shared-memory tiles to a naive matmul, with diagrams and measured speed-ups."

[[explainers]]
title = "Matrix Multiplication (Triton tutorial)"
by = "Triton"
url = "https://triton-lang.org/main/getting-started/tutorials/03-matrix-multiplication.html"
kind = "code"
note = "A block-at-a-time matmul in Python-like code, reaching performance on par with NVIDIA's own library."
+++

## In one sentence
A tiled matrix multiply loads small blocks (tiles) of both matrices into shared memory once, then reuses each number there for many outputs.

## Picture it
Baking eight cakes: fetch the flour from the cellar once, not once per cake. Breaks down where: the counter holds only a little, so a GPU fetches tile after tile.

## How it works
Naively, each of the n × n outputs reads a row of A and a column of B from HBM: 2n numbers each, so every number is fetched n times.

Tiled, one thread block computes a T × T tile of C. It steps along the shared k: load a T × T tile of A and of B into shared memory, wait for all its threads (`__syncthreads()`), then each thread does T multiply-adds from shared memory. Each loaded number serves T outputs, so HBM reads fall T times and arithmetic intensity rises T times. Shared memory's size caps T.

## Worked example
n = 4, one output at a time: 16 outputs × (4 + 4) numbers = 128 reads.
T = 2: 4 output tiles × 2 steps × (4 + 4) numbers per step = 64 reads, half.
T = 4: 1 tile × 1 step × (16 + 16) = 32 reads: each number fetched once.
Multiply-adds every time: 4 × 4 × 4 = 64.

```python check
import gpu_basics as gb
assert gb.naive_reads(4) == 16 * (4 + 4) == 128
assert gb.tiled_reads(4, 2) == 4 * 2 * (4 + 4) == 64 and gb.tiled_reads(4, 4) == 32
A = [[1.0, 2.0, 3.0, 4.0]] * 4
C, loads = gb.tiled_matmul(A, A, 2)
assert loads == 64 and C[0] == [10.0, 20.0, 30.0, 40.0]
```

## The name
- **tile**: a small square piece of a matrix, like a floor tile.
- **shared memory**: the per-SM scratch space where tiles sit; programs fill it by hand.

## Real code
From NVIDIA's CUDA C++ Best Practices Guide (as of September 2026). Here A's width equals `TILE_DIM`, so one tile spans it; a full kernel loops over tiles. `.y` numbers rows in a 2-D launch.

```cpp
__global__ void sharedABMultiply(float *a, float* b, float *c,
                                 int N)
{
    __shared__ float aTile[TILE_DIM][TILE_DIM],
                     bTile[TILE_DIM][TILE_DIM];
    int row = blockIdx.y * blockDim.y + threadIdx.y;
    int col = blockIdx.x * blockDim.x + threadIdx.x;
    float sum = 0.0f;
    aTile[threadIdx.y][threadIdx.x] = a[row*TILE_DIM+threadIdx.x];
    bTile[threadIdx.y][threadIdx.x] = b[threadIdx.y*N+col];
    __syncthreads();
    for (int i = 0; i < TILE_DIM; i++) {
        sum += aTile[threadIdx.y][i]* bTile[i][threadIdx.x];
    }
    c[row*N+col] = sum;
}
```

## Try it
Lists stand in for HBM and shared memory; the load count is what a GPU would fetch.
```python
import gpu_basics as gb
A = [[1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0], [1.0, 0.0, 1.0, 0.0], [0.0, 1.0, 0.0, 1.0]]
B = [[1.0, 0.0, 0.0, 1.0], [0.0, 1.0, 1.0, 0.0], [2.0, 0.0, 1.0, 0.0], [0.0, 2.0, 0.0, 1.0]]
print("one output at a time:", gb.naive_reads(4), "reads")
for t in [1, 2, 4]:
    C, loads = gb.tiled_matmul(A, B, t)
    print("tile", t, ":", loads, "reads; row 0 of C:", C[0])
print("n = 64, tile 16:", gb.tiled_reads(64, 16), "vs", gb.naive_reads(64))
# Change: tile 32 for n = 64. Predict the reads.
```

## Break it
- Use `tiled_matmul(A, B, 3)` on the 4 × 4 matrices: predict what goes wrong when the tile doesn't divide n.
