+++
slug = "memory-hierarchy"
tier = "core"
review = "checked"
code = ["memory-hierarchy"]

why = "GPT-2's weights sit in HBM, far from the cores; how a kernel reads them often decides its speed."
key_points = ["Registers and shared memory: tiny, fast, next to the cores", "HBM: huge but farther away, read in 32-byte pieces", "Neighbouring threads should read neighbouring addresses"]

[pretest]
question = "32 threads each read one 4-byte number, the numbers 32 bytes apart. How many bytes does memory move?"
answer = "1024: one 32-byte piece per thread, for 128 useful bytes."

[mistake]
wrong = "Reading 128 bytes costs the same however those bytes are spread out in memory."
right = "Memory moves 32-byte pieces: 128 neighbouring bytes need 4 pieces, 32 scattered numbers need 32 pieces, eight times the traffic."

[paper]
title = "Benchmarking and Dissecting the Nvidia Hopper GPU Architecture"
authors = ["Weile Luo", "Ruibo Fan", "Zeyu Li", "Dayou Du", "Qiang Wang", "Xiaowen Chu"]
venue = "arXiv preprint"
year = 2024
arxiv = "2402.13499"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "hbm", label = "HBM3: 80 GB" }, { id = "l2", label = "L2 cache: 50 MB" }, { id = "smem", label = "L1 + shared: 256 KB per SM" }, { id = "reg", label = "registers: 256 KB per SM" }, { id = "core", label = "cores" }]
edges = [{ from = "hbm", to = "l2", op = "3.35 TB/s, all SMs" }, { from = "l2", to = "smem", op = "per SM" }, { from = "smem", to = "reg", op = "per thread" }, { from = "reg", to = "core" }]

[[cards]]
id = "predict-warp-s-32-threads"
type = "predict"
front = "A warp's 32 threads read 32 neighbouring 4-byte numbers. How many 32-byte pieces move?"
back = "4: 128 bytes ÷ 32, all of them used."

[[cards]]
id = "name-coalesced-mean-warp-s"
type = "name"
front = "What does \"coalesced\" mean for a warp's memory reads?"
back = "Merged: neighbouring threads read neighbouring addresses, so few 32-byte pieces cover all."

[[cards]]
id = "why-shared-memory-called-shared"
type = "why"
front = "Why is shared memory called \"shared\"?"
back = "Every thread of one block can read and write it; other blocks can't."

[[explainers]]
title = "What is the CUDA Memory Hierarchy?"
by = "Modal GPU Glossary"
url = "https://modal.com/gpu-glossary/device-software/memory-hierarchy"
kind = "docs"
note = "Maps each memory level to the threads, blocks or grid that can see it."

[[explainers]]
title = "How to Access Global Memory Efficiently in CUDA C/C++ Kernels"
by = "NVIDIA Technical Blog (Mark Harris)"
url = "https://developer.nvidia.com/blog/how-access-global-memory-efficiently-cuda-c-kernels/"
kind = "article"
note = "Measures bandwidth as reads go from neighbouring to strided, with the kernels to try."
+++

## In one sentence
GPU memory runs from tiny, fast registers beside the cores to huge, slower HBM; where data sits decides how fast it arrives.

## Picture it
A desk, a shelf, a library, a warehouse: nearer is smaller and quicker, and warehouse trucks carry whole crates. Breaks down where: some shelves stock themselves (caches); one you stock by hand (shared memory).

## How it works
Take NVIDIA's H100 SXM (server-board version). Nearest the cores: registers, 256 KB per SM. Next, 256 KB per SM split between L1 (level-1) cache, which keeps recently used data automatically, and shared memory (up to 228 KB), which a block's threads fill and share. Then a 50 MB level-2 (L2) cache. Last, 80 GB of HBM3 moving 3.35 TB (trillion bytes) per second for all SMs.

HBM moves 32-byte pieces. When a warp's 32 threads read neighbouring 4-byte numbers, 4 pieces cover all 128 bytes: coalesced (merged) reads. Numbers 32 bytes apart: 32 pieces, 1024 bytes for 128 used.

## Worked example
Coalesced: thread t reads bytes 4t to 4t + 3, so the warp reads bytes 0 to 127.
128 ÷ 32 = 4 pieces: 128 bytes moved, all used.
Scattered: thread t reads at byte 32t, so each thread lands in its own piece.
32 pieces × 32 bytes = 1024 bytes moved; 128 ÷ 1024 = 12.5% useful.

```python check
import gpu_basics as gb
assert gb.transactions(gb.warp_addresses(1)) == (4, 128, 1.0) and 128 // 32 == 4
assert gb.transactions(gb.warp_addresses(8)) == (32, 1024, 0.125) and 32 * 32 == 1024
assert gb.memory_levels()[0][1] == 256 * 1024 and gb.H100["hbm_bytes_per_s"] == 3.35e12
```

## The name
- **shared memory**: shared by one block's threads, not the whole GPU.
- **HBM**: stacked memory chips beside the GPU, joined by a very wide connection.

## Try it
```python
import gpu_basics as gb
for level, size in gb.memory_levels():
    print(f"{level:30} {size:>15,} bytes")
for stride in [1, 2, 8]:                      # thread t reads number t * stride
    pieces, moved, useful = gb.transactions(gb.warp_addresses(stride))
    print("stride", stride, ":", pieces, "pieces,", moved, "bytes moved,", useful, "useful")
# Change: stride 4. Predict the pieces and the useful share.
```

## Break it
- Reverse the addresses, `list(reversed(gb.warp_addresses(1)))`: predict whether the number of pieces changes.
