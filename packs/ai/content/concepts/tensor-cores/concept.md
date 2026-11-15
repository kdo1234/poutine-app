+++
slug = "tensor-cores"
tier = "core"
review = "checked"
code = ["tensor-cores"]

why = "On an H100, tensor cores run GPT-2's matrix multiplies up to about 15 times faster than its plain cores."
key_points = ["One instruction does a small matrix multiply-accumulate: D = A·B + C", "Inputs are 16 bits or fewer; sums are kept in 32 bits", "H100: about 989 versus 67 trillion FLOP/s"]

[pretest]
question = "A tensor core multiplies two 4 × 4 matrices and adds a third in one step. How many multiply-adds is that?"
answer = "64: 16 outputs, 4 multiply-adds each."

[mistake]
wrong = "Tensor cores are just more of the ordinary cores, so any code gets faster on them."
right = "They are separate units that only multiply small matrix tiles in short number formats; code must be written or compiled to use them."

[paper]
title = "NVIDIA Tensor Core Programmability, Performance & Precision"
authors = ["Stefano Markidis", "Steven Wei Der Chien", "Erwin Laure", "Ivy Bo Peng", "Jeffrey S. Vetter"]
venue = "arXiv preprint"
year = 2018
arxiv = "1803.04014"
doi = ""
url = ""

[viz]
primitive = "shape"
[viz.params]
tensors = [{ name = "A (16-bit)", shape = [4, 4], dims = ["M", "K"] }, { name = "B (16-bit)", shape = [4, 4], dims = ["K", "N"] }, { name = "C (32-bit)", shape = [4, 4], dims = ["M", "N"] }, { name = "D = A·B + C (32-bit)", shape = [4, 4], dims = ["M", "N"] }]
op = "matmul"

[[cards]]
id = "predict-8-8-8-8"
type = "predict"
front = "(8 × 8) @ (8 × 8) done as 4 × 4 × 4 tensor-core steps: how many steps?"
back = "8: two tiles along each of the three sizes, 2 × 2 × 2."

[[cards]]
id = "name-mma-stand-tensor-core"
type = "name"
front = "What does MMA stand for in \"a tensor core does one MMA\"?"
back = "Matrix multiply-accumulate: D = A · B + C in one operation."

[[cards]]
id = "why-tensor-cores-take-16"
type = "why"
front = "Why do tensor cores take 16-bit inputs rather than 32-bit?"
back = "Half the bytes to move, and smaller multipliers, so many more fit on the chip."

[[explainers]]
title = "Programming Tensor Cores in CUDA 9"
by = "NVIDIA Technical Blog"
url = "https://developer.nvidia.com/blog/programming-tensor-cores-cuda-9/"
kind = "article"
note = "NVIDIA's own launch explainer: the 4 × 4 × 4 operation, its precisions, and warp-level code."

[[explainers]]
title = "What is a Tensor Core?"
by = "Modal GPU Glossary"
url = "https://modal.com/gpu-glossary/device-hardware/tensor-core"
kind = "docs"
note = "Tensor cores versus ordinary cores, down to the single instruction that computes D = AB + C."
+++

## In one sentence
A tensor core multiplies two small matrices and adds a third in one instruction, far faster than plain cores going number by number.

## Picture it
Plain cores are cashiers scanning one item at a time; a tensor core weighs a whole crate. Breaks down where: the crate has one fixed size and takes only short numbers.

## How it works
A plain core does one multiply-add per instruction. A tensor core does an MMA (matrix multiply-accumulate), D = A · B + C, on small tiles. On Volta (V100, 2017), each did 4 × 4 × 4 per clock tick: 64 multiply-adds, 16-bit inputs, 32-bit sums. Later ones do more per tick (A100: 256) and take shorter formats, down to 8 bits on the H100.

Short inputs mean half the bytes to move and far smaller multipliers: more fit. Sums can stay 32-bit so rounding errors don't pile up.

H100 SXM: 989 trillion FLOP/s on 16-bit inputs versus 67 trillion on plain 32-bit cores (NVIDIA's 1,979 assumes half the weights are zero and skipped).

## Worked example
One output of D: row (1, 2, 3, 4) · column (1, 1, 1, 1) + 10 = 1 + 2 + 3 + 4 + 10 = 20.
D has 4 × 4 = 16 outputs, each 4 multiply-adds: 16 × 4 = 64 in one instruction.
GPT-2's MLP multiply: (1024 ÷ 4) × (768 ÷ 4) × (3072 ÷ 4) = 256 × 192 × 768 ≈ 37.7 million such steps.
H100 SXM: 989 ÷ 67 ≈ 14.8 times its plain cores.

```python check
import gpu_basics as gb
A = [[1.0, 2.0, 3.0, 4.0]] + [[0.0] * 4] * 3
B = [[1.0] * 4 for _ in range(4)]
C = [[10.0] * 4 for _ in range(4)]
D, fmas = gb.mma_4x4x4(A, B, C)
assert D[0][0] == 20.0 and fmas == 16 * 4 == 64
assert gb.mma_count(1024, 768, 3072) == 256 * 192 * 768 == 37_748_736 and round(gb.peak_ratio(), 1) == 14.8
```

## The name
- **tensor**: here just small matrices.
- **accumulate**: add into a running total, C, instead of starting from zero.

## Real code
One warp multiplies 16 × 16 tiles on tensor cores through CUDA's WMMA (warp matrix multiply-accumulate) functions; `half` is a 16-bit number. From NVIDIA's CUDA Programming Guide (as of September 2026).

```cpp
#include <mma.h>
using namespace nvcuda;

__global__ void wmma_ker(half *a, half *b, float *c) {
   // Declare the fragments
   wmma::fragment<wmma::matrix_a, 16, 16, 16, half, wmma::col_major> a_frag;
   wmma::fragment<wmma::matrix_b, 16, 16, 16, half, wmma::row_major> b_frag;
   wmma::fragment<wmma::accumulator, 16, 16, 16, float> c_frag;

   // Initialize the output to zero
   wmma::fill_fragment(c_frag, 0.0f);

   // Load the inputs
   wmma::load_matrix_sync(a_frag, a, 16);
   wmma::load_matrix_sync(b_frag, b, 16);

   // Perform the matrix multiplication
   wmma::mma_sync(c_frag, a_frag, b_frag, c_frag);

   // Store the output
   wmma::store_matrix_sync(c, c_frag, 16, wmma::mem_row_major);
}
```

## Try it
Plain Python stands in for the chip: one call is what a Volta tensor core does in one tick.
```python
import gpu_basics as gb
A = [[1.0, 2.0, 3.0, 4.0]] * 4
B = [[1.0 if i == j else 0.0 for j in range(4)] for i in range(4)]   # identity
C = [[10.0] * 4 for _ in range(4)]
D, fmas = gb.mma_4x4x4(A, B, C)
print(D[0], "from", fmas, "multiply-adds in one step")
for m, k, n in [(8, 8, 8), (1024, 768, 3072)]:
    print((m, k, n), "->", gb.mma_count(m, k, n), "4 x 4 x 4 steps")
# Change: C all zeros. Predict D.
```

## Break it
- Count steps for a (5 × 5) @ (5 × 5) multiply: predict how much of each edge tile is wasted padding.
