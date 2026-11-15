+++
slug = "tpu"
tier = "core"
review = "checked"
code = ["tpu"]

why = "Google's TPUs multiply matrices on a grid that passes numbers between neighbours instead of re-reading memory."
key_points = ["A systolic array passes numbers between neighbouring multiply-add cells", "Each weight stays in its cell and is reused for every row", "Chips join into pods over direct links arranged in a torus"]

[pretest]
question = "A 3 × 3 grid of multipliers computes a 3 × 3 by 3 × 3 matrix product, passing numbers one cell per tick. How many ticks?"
answer = "7: 3 + 3 + 3 − 2, to fill and then drain the grid."

[mistake]
wrong = "A TPU is Google's version of a GPU: thousands of small cores running CUDA-style kernels."
right = "A TPU chip has a few big systolic arrays that numbers flow through, and runs programs compiled by XLA, not hand-written CUDA kernels."

[paper]
title = "In-Datacenter Performance Analysis of a Tensor Processing Unit"
authors = ["Norman P. Jouppi", "Cliff Young", "Nishant Patil", "David Patterson", "Gaurav Agrawal", "et al."]
venue = "ISCA 2017 (44th International Symposium on Computer Architecture)"
year = 2017
arxiv = "1704.04760"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[3, 4, 5], [4, 5, 6], [5, 6, 7]]
rowLabels = ["row 1 of X", "row 2 of X", "row 3 of X"]
colLabels = ["column 1 of W", "column 2 of W", "column 3 of W"]
caption = "The tick at which each output of X @ W leaves a 3 × 3 systolic array: a diagonal wave, finished at tick 7."

[[cards]]
id = "name-systolic-describe-systolic-array"
type = "name"
front = "What does \"systolic\" describe in a systolic array?"
back = "Data pulsing one cell per tick through the grid, like a heartbeat."

[[cards]]
id = "predict-m-rows-streamed-through"
type = "predict"
front = "M rows streamed through a K × N systolic array: how many ticks until the last output leaves?"
back = "M + K + N − 2; a 3 × 3 by 3 × 3 product takes 7."

[[cards]]
id = "why-systolic-array-need-far"
type = "why"
front = "Why does a systolic array need far fewer memory reads than separate multipliers?"
back = "Each number read is passed along and reused by a whole row of cells."

[[explainers]]
title = "An in-depth look at Google's first Tensor Processing Unit (TPU)"
by = "Google Cloud blog (Kaz Sato, Cliff Young, David Patterson)"
url = "https://cloud.google.com/blog/products/ai-machine-learning/an-in-depth-look-at-googles-first-tensor-processing-unit-tpu"
kind = "article"
note = "The designers explain the systolic array with animations of data flowing through the multiplier grid."

[[explainers]]
title = "How to Think About TPUs"
by = "Jacob Austin et al., Google DeepMind (How To Scale Your Model)"
url = "https://jax-ml.github.io/scaling-book/tpus/"
kind = "article"
note = "Modern TPU chips, MXUs, HBM and ICI torus networking, with a spec table and worked problems."
+++

## In one sentence
A TPU (tensor processing unit) is Google's neural-network chip: its systolic arrays pass numbers between neighbouring multipliers instead of re-reading memory.

## Picture it
A tray passed along a row of cooks, each adding an ingredient; nobody walks to the pantry. Breaks down where: filling the row takes time, so tiny jobs leave cooks waiting.

## How it works
Its heart is the MXU (matrix multiply unit): a grid of multiply-add cells, 128 × 128, or 256 × 256 in v6e and Ironwood. Each cell keeps one weight. Inputs step right one cell per tick, partial sums (running totals) step down, so each number read is reused along a row or column.

Chips link to neighbours by ICI (inter-chip interconnect) in a torus, a grid whose edges wrap around. As of September 2026: v5e, v5p (8,960-chip pods), v6e Trillium, TPU7x Ironwood (9,216-chip pods, 192 GiB of HBM each), TPU 8t for training and 8i for inference (April 2026). Software: JAX (Google's Python library), compiled by XLA (Accelerated Linear Algebra).

## Worked example
X (3 × 3) @ W (3 × 3) on a 3 × 3 array: 3 + 3 + 3 − 2 = 7 ticks.
The first output leaves at tick 3, the last at tick 7: a diagonal wave.
27 multiply-adds from 18 numbers read: each weight is used 3 times, each input by 3 cells.
GPT-2's (1024 × 768) @ (768 × 3072) on a 128 × 128 array: 6 × 24 = 144 weight tiles, each loaded once for all 1024 rows.

```python check
import parallelism as par
X = [[1, 2, 3], [4, 5, 6], [7, 8, 9]]; W = [[1, 0, 2], [0, 1, 0], [1, 1, 1]]
C, ticks = par.systolic_matmul(X, W)
assert ticks == 7 == 3 + 3 + 3 - 2 and C == [[sum(X[i][k] * W[k][j] for k in range(3)) for j in range(3)] for i in range(3)]
assert par.ready_tick(0, 0, 3) == 3 and par.ready_tick(2, 2, 3) == 7
assert 3 * 3 * 3 == 27 and 9 + 9 == 18
assert (768 // 128, 3072 // 128) == (6, 24) and 6 * 24 == 144
```

## The name
- **systolic**: from systole, the heartbeat: data pulses through, tick by tick.
- **tensor**: the arrays it multiplies, not Nvidia's tensor cores.

## Try it
```python
import parallelism as par
X = [[1, 2, 3], [4, 5, 6], [7, 8, 9]]
W = [[1, 0, 2], [0, 1, 0], [1, 1, 1]]
log = []
C, ticks = par.systolic_matmul(X, W, log=log)
print(C, "in", ticks, "ticks")
print("busy cells per tick:", [busy for _, busy in log])
for rows in (3, 30, 300):
    print(rows, "rows:", par.systolic_ticks(rows, 3, 3), "ticks")
# Change: a 128 x 128 array. Predict the ticks for 1024 rows.
```

## Break it
- Make W the 3 × 3 identity (1s on the diagonal, 0s elsewhere): predict C before running.
- Stream one row through a 128 × 128 array: predict the ticks, and how busy the grid is.
