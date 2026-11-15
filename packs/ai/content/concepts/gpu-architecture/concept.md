+++
slug = "gpu-architecture"
tier = "core"
review = "checked"
code = ["gpu-architecture"]

why = "GPT-2's threads run 32 at a time in lockstep; that explains why an if/else can halve a kernel's speed."
key_points = ["Blocks run on streaming multiprocessors (SMs)", "A warp is 32 threads running one instruction together", "Threads that branch differently make the warp run both branches"]

[pretest]
question = "In a warp of 32 threads, one thread takes the else-branch. How much longer does that if/else take?"
answer = "About twice as long: the warp runs both branches, one after the other."

[mistake]
wrong = "Each GPU thread runs on its own, like a tiny CPU core following its own instructions."
right = "The 32 threads of a warp share one instruction at a time; if they branch differently, the warp runs each branch in turn."

[paper]
title = "NVIDIA Tesla: A Unified Graphics and Computing Architecture"
authors = ["Erik Lindholm", "John Nickolls", "Stuart Oberman", "John Montrym"]
venue = "IEEE Micro 28(2)"
year = 2008
arxiv = ""
doi = "10.1109/MM.2008.31"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 0, 1, 0, 1, 0, 1, 0], [0, 1, 0, 1, 0, 1, 0, 1]]
rowLabels = ["pass 1: if", "pass 2: else"]
colLabels = ["t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7"]
caption = "8 of a warp's 32 threads (1 = working). Even threads take the if-branch, odd ones the else: two passes, each with half the threads switched off."

[[cards]]
id = "name-simt-stand-mean-gpu"
type = "name"
front = "What does SIMT stand for, and what does it mean on a GPU?"
back = "Single instruction, multiple threads: all 32 threads of a warp run one instruction together."

[[cards]]
id = "predict-block-100-threads-many"
type = "predict"
front = "A block of 100 threads: how many warps does it take?"
back = "4: 32 + 32 + 32 + 4, so the last warp is mostly idle."

[[cards]]
id = "why-sm-keep-many-warps"
type = "why"
front = "Why does an SM keep many warps on hand, not just one?"
back = "While one warp waits for memory, the SM runs another, hiding the wait."

[[explainers]]
title = "What is a Streaming Multiprocessor?"
by = "Modal GPU Glossary"
url = "https://modal.com/gpu-glossary/device-hardware/streaming-multiprocessor"
kind = "docs"
note = "Compares an SM with a CPU core: 132 SMs on an H100 against a server CPU's cores."

[[explainers]]
title = "What is warp divergence?"
by = "Modal GPU Glossary"
url = "https://modal.com/gpu-glossary/perf/warp-divergence"
kind = "docs"
note = "A real kernel with a data-dependent if, and what the compiler does when a warp splits."
+++

## In one sentence
A GPU is many streaming multiprocessors, each running threads in warps of 32 that execute the same instruction together.

## Picture it
A rowing crew: 32 rowers, one call. If some must steer left and some right, the crew does left, then right, half resting each time. Breaks down where: the GPU can swap in a whole waiting crew instantly.

## How it works
An H100 SXM has 132 SMs (streaming multiprocessors), each with its own cores, registers (each thread's private numbers), fast memory. Each block runs on one SM.

The SM runs threads in warps of 32, one instruction at a time for all 32: SIMT (single instruction, multiple threads). If a warp's threads disagree at an `if`, it runs the if-branch with the rest switched off, then the else-branch. This divergence costs time.

An SM holds up to 64 warps and switches to another whenever one waits for memory. Occupancy is the share of those 64 slots in use; each SM's 65,536 registers limit it.

## Worked example
Occupancy: 256 threads per block × 64 registers each = 16,384 registers per block.
65,536 ÷ 16,384 = 4 blocks fit on one SM, each 256 ÷ 32 = 8 warps.
4 × 8 = 32 warps of 64 slots: occupancy 50%.
Divergence: if-branch 10 steps, else 10 steps. All threads agree: 10 steps. One disagrees: 20.

```python check
import gpu_basics as gb
assert 256 * 64 == 16_384 and 65_536 // 16_384 == 4 and gb.warps_per_block(256) == 8
assert gb.occupancy(256, 64) == 32 / 64 == 0.5
assert gb.warp_steps([True] * 32, 10, 10) == 10
assert gb.warp_steps([True] * 31 + [False], 10, 10) == 20
```

## The name
- **warp**: from weaving: threads stretched side by side, moving together.
- **streaming multiprocessor**: one of the GPU's many processors, streaming through data.

## Try it
```python
import gpu_basics as gb
print("warps in a 100-thread block:", gb.warps_per_block(100))
even = [t % 2 == 0 for t in range(32)]          # even threads take the if-branch
print("steps, all agree:", gb.warp_steps([True] * 32, 10, 10))
print("steps, even/odd split:", gb.warp_steps(even, 10, 10))
for regs in [32, 64, 128]:
    print(regs, "registers per thread: occupancy", gb.occupancy(256, regs))
# Change: branch on t < 16 instead of even/odd. Predict the steps.
```

## Break it
- Give each thread 255 registers, the most CUDA allows: predict the occupancy, and how well the SM can hide memory waits.
