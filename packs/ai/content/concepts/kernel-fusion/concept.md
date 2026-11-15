+++
slug = "kernel-fusion"
tier = "core"
review = "checked"
code = ["kernel-fusion"]

why = "Adding a bias then GELU to GPT-2's MLP output moves 25 MB unfused but 12.6 MB fused."
key_points = ["Each kernel reads its input from HBM and writes its output back", "Fusing elementwise ops keeps values in registers between them", "Triton writes such kernels in Python, one block per program"]

[pretest]
question = "Adding a bias, then applying GELU, as two separate kernels: how many trips to memory per number?"
answer = "Four: read, write, read, write. Fused into one kernel, two."

[mistake]
wrong = "The math is the slow part, so faster kernels come from doing less arithmetic."
right = "For elementwise ops the memory trips are the slow part; fusing keeps the same math and cuts the trips."

[paper]
title = "Triton: an intermediate language and compiler for tiled neural network computations"
authors = ["Philippe Tillet", "H. T. Kung", "David Cox"]
venue = "MAPL 2019 (3rd ACM SIGPLAN International Workshop on Machine Learning and Programming Languages)"
year = 2019
arxiv = ""
doi = "10.1145/3315508.3329973"
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "x1", label = "HBM: x" },
  { id = "bias", label = "kernel 1: add bias" },
  { id = "y", label = "HBM: x + bias" },
  { id = "gelu", label = "kernel 2: GELU" },
  { id = "out1", label = "HBM: out (unfused)" },
  { id = "x2", label = "HBM: x" },
  { id = "fused", label = "one kernel: bias + GELU" },
  { id = "out2", label = "HBM: out (fused)" },
]
edges = [
  { from = "x1", to = "bias", op = "read 6.3 MB" },
  { from = "bias", to = "y", op = "write 6.3 MB" },
  { from = "y", to = "gelu", op = "read 6.3 MB" },
  { from = "gelu", to = "out1", op = "write 6.3 MB" },
  { from = "x2", to = "fused", op = "read 6.3 MB" },
  { from = "fused", to = "out2", op = "write 6.3 MB" },
]

[[cards]]
id = "predict-three-elementwise-ops-tensor"
type = "predict"
front = "Three elementwise ops on one tensor: how much more HBM traffic unfused than fused?"
back = "Three times: each unfused op reads and writes; fused does it once."

[[cards]]
id = "why-fusing-bias-gelu-make"
type = "why"
front = "Why does fusing bias + GELU make it faster, though the math is unchanged?"
back = "Elementwise ops are memory-bound; fusing halves the trips to HBM."

[[cards]]
id = "name-triton-program-work"
type = "name"
front = "In Triton, what does one \"program\" work on?"
back = "One block of numbers, such as 1024, picked by its program id."

[[explainers]]
title = "Making Deep Learning Go Brrrr From First Principles"
by = "Horace He"
url = "https://horace.io/brrr_intro.html"
kind = "article"
note = "Compute, memory bandwidth and overhead as three costs; shows why fusing pointwise ops wins."

[[explainers]]
title = "Fused Softmax"
by = "Triton tutorials"
url = "https://triton-lang.org/main/getting-started/tutorials/02-fused-softmax.html"
kind = "docs"
note = "A real fused Triton kernel, benchmarked against PyTorch's unfused version."
+++

## In one sentence
Kernel fusion does several small steps in one GPU kernel, so numbers make one round trip to memory, not one per step.

## Picture it
Running two errands in one trip instead of driving home between them. Breaks down where: a kernel can only carry what fits in its registers.

## How it works
Each kernel reads its inputs from HBM and writes its results back. A bias add or GELU is a few sums per number, tiny next to the memory trips: these elementwise ops (each number handled on its own) are memory-bound.

Unfused, "add bias" writes to HBM and "GELU" reads it straight back. A fused kernel loads each number once, does both in registers and stores once: half the traffic, one launch instead of two.

Triton, a Python-based language for GPU kernels, makes this easy: each program handles one block of numbers, skipping slots past the end. FlashAttention is fusion taken far: all of attention in one kernel.

## Worked example
GPT-2 small's MLP output for 1024 tokens: 1024 × 3072 = 3,145,728 numbers; in bf16 (2 bytes each), 6.29 MB.
Unfused: add bias reads 6.29 MB and writes 6.29; GELU reads 6.29 and writes 6.29: 25.2 MB.
Fused: read 6.29, write 6.29: 12.6 MB.
At the H100's 3.35 TB/s (terabytes per second): about 7.5 µs versus 3.8 µs (microseconds, millionths of a second).

```python check
import gpu_speed as gs
n = 1024 * 3072
assert n == 3145728 and round(n * 2 / 1e6, 2) == 6.29
assert round(gs.elementwise_traffic(n, 2, fused=False) / 1e6, 1) == 25.2 == round(4 * n * 2 / 1e6, 1)
assert round(gs.elementwise_traffic(n, 2, fused=True) / 1e6, 1) == 12.6
assert round(4 * n * 2 / 3.35e12 * 1e6, 1) == 7.5 and round(2 * n * 2 / 3.35e12 * 1e6, 1) == 3.8
out, loads, stores = gs.fused_bias_gelu([1.0, -1.0, 0.5], [0.0], BLOCK=2)
assert (loads, stores) == (3, 3) and out == gs.unfused_bias_gelu([1.0, -1.0, 0.5], [0.0])[0]
```

## The name
- **kernel**: one function launched on the GPU, not an operating-system kernel.
- **Triton**: open-source GPU kernel language; OpenAI released version 1.0 in 2021.

## Real code
A fused bias + GELU kernel in the style of Triton's vector-add tutorial (as of September 2026); the launch line is the tutorial's.

```python
import triton
import triton.language as tl

@triton.jit
def bias_gelu_kernel(x_ptr, bias_ptr, out_ptr, n_elements, n_cols, BLOCK_SIZE: tl.constexpr):
    pid = tl.program_id(axis=0)                            # which block this program handles
    offsets = pid * BLOCK_SIZE + tl.arange(0, BLOCK_SIZE)
    mask = offsets < n_elements                            # the last block may be ragged
    x = tl.load(x_ptr + offsets, mask=mask).to(tl.float32)            # one read
    b = tl.load(bias_ptr + offsets % n_cols, mask=mask).to(tl.float32)
    y = x + b                                              # bias, in registers
    out = 0.5 * y * (1 + tl.erf(y * 0.7071067811865476))  # exact GELU, in registers
    tl.store(out_ptr + offsets, out, mask=mask)            # one write

grid = lambda meta: (triton.cdiv(n_elements, meta['BLOCK_SIZE']), )
bias_gelu_kernel[grid](x, bias, out, n_elements, n_cols, BLOCK_SIZE=1024)
```

## Try it
```python
import gpu_speed as gs   # plain Python standing in for a GPU: the lists play HBM
x, bias = [-1.0, 0.0, 0.5, 1.0, 2.0, -0.5], [0.1, -0.1, 0.0]
out, loads, stores = gs.fused_bias_gelu(x, bias, BLOCK=4)
print([round(v, 3) for v in out], "loads", loads, "stores", stores)
print("unfused loads, stores:", gs.unfused_bias_gelu(x, bias)[1:])
n = 1024 * 3072                                  # GPT-2 small's MLP output, 1024 tokens
for fused in (False, True):
    print("fused" if fused else "unfused", gs.elementwise_traffic(n, 2, fused) / 1e6, "MB")
# Change: 3 ops (bias, GELU, then a scale). Predict unfused and fused MB.
```

## Break it
- Use `BLOCK=5` for the 6 numbers: predict how many programs run, and how many numbers the last one's mask lets through.
