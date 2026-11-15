+++
slug = "cuda-kernels"
tier = "core"
review = "checked"
code = ["cuda-kernels"]

why = "GPT-2's layers need millions of threads; a kernel tells every thread which piece is its own."
key_points = ["A kernel is one function that every thread runs", "Each thread finds its element from its block and thread numbers", "Copy inputs to the GPU, launch, copy the result back"]

[pretest]
question = "A launch has 3 blocks of 4 threads. Which element does thread 1 of block 2 handle?"
answer = "Element 9: 2 × 4 + 1."

[mistake]
wrong = "You write a loop over all the elements, and CUDA spreads that loop across the GPU."
right = "You write the work for one element. The launch starts one thread per element, and each thread computes which element is its own."

[paper]
title = "Scalable Parallel Programming with CUDA"
authors = ["John Nickolls", "Ian Buck", "Michael Garland", "Kevin Skadron"]
venue = "ACM Queue 6(2)"
year = 2008
arxiv = ""
doi = "10.1145/1365490.1365500"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11]]
rowLabels = ["block 0", "block 1", "block 2"]
colLabels = ["thread 0", "thread 1", "thread 2", "thread 3"]
caption = "Each thread's element: block number × 4 + thread number. With 10 elements, threads 10 and 11 do nothing."

[[cards]]
id = "predict-1000-elements-256-threads"
type = "predict"
front = "1000 elements, 256 threads per block: how many blocks, and how many idle threads?"
back = "4 blocks (1000 ÷ 256, rounded up); 1024 − 1000 = 24 idle threads."

[[cards]]
id = "name-cuda-host-device"
type = "name"
front = "In CUDA, what are the \"host\" and the \"device\"?"
back = "Host: the CPU and its memory. Device: the GPU and its memory."

[[cards]]
id = "why-vector-add-kernel-check"
type = "why"
front = "Why does the vector-add kernel check `if (i < n)`?"
back = "The last block can have spare threads whose index falls past the end."

[[explainers]]
title = "An Even Easier Introduction to CUDA (Updated)"
by = "NVIDIA Technical Blog (Mark Harris)"
url = "https://developer.nvidia.com/blog/even-easier-introduction-cuda/"
kind = "article"
note = "Turns a one-core C++ add loop into a many-thread CUDA kernel, timing each step."

[[explainers]]
title = "What is the CUDA Thread Hierarchy?"
by = "Modal GPU Glossary"
url = "https://modal.com/gpu-glossary/device-software/thread-hierarchy"
kind = "docs"
note = "Diagram of threads inside blocks inside a grid, linked to where each runs."
+++

## In one sentence
A CUDA kernel is one function that thousands of GPU threads run at once; each thread's number picks its piece of the data.

## Picture it
A teacher hands out one worksheet to a hall of classes: "Answer question (your class number × class size + your seat number)." Breaks down where: real pupils would compare answers; these threads don't, unless you make them.

## How it works
CUDA (Compute Unified Device Architecture) is NVIDIA's way to program its GPUs, mostly in C++. A kernel is a function marked `__global__`. One launch runs it on a grid of blocks, each block a team of up to 1024 threads: `vecAdd<<<blocks, threads>>>(...)` sets the counts.

Each thread works out its element:
```cpp
int i = blockIdx.x * blockDim.x + threadIdx.x;   // block number × block size + thread number
```
Round the block count up so each of the n elements gets a thread; spare threads fail `i < n` and do nothing.

The host (CPU) and device (GPU) have separate memory: copy the inputs over, launch, then copy the result back.

## Worked example
Add two 10-number vectors with 4 threads per block.
Blocks: 10 ÷ 4 = 2.5, rounded up to 3: 12 threads.
Block 2, thread 1: i = 2 × 4 + 1 = 9, the last element.
Block 2, threads 2 and 3: i = 10 and 11, not below 10, so they skip.
GPT-2's residual add of two (1024 × 768) tensors, 256 threads per block: 786,432 ÷ 256 = 3072 blocks.

```python check
import gpu_basics as gb
assert gb.blocks_needed(10, 4) == 3 and 3 * 4 == 12
assert gb.global_index(2, 4, 1) == 9 and [gb.global_index(2, 4, t) for t in (2, 3)] == [10, 11]
c, who = gb.launch_vec_add(list(range(10)), [1] * 10, 3, 4)
assert who[9] == (2, 1) and c == list(range(1, 11))
assert 1024 * 768 == 786_432 and gb.blocks_needed(786_432, 256) == 3072
```

## The name
- **kernel**: the function each GPU thread runs; unrelated to an operating system's kernel.
- **thread, block, grid**: one worker, a team sharing fast memory, all the teams of one launch.

## Real code
The kernel and its launch, from NVIDIA's CUDA Programming Guide (version 13, as of September 2026). `devA` is A's copy in GPU memory; `cudaMemcpyDefault` lets CUDA work out the copy's direction.

```cpp
__global__ void vecAdd(float* A, float* B, float* C, int vectorLength)
{
    int workIndex = threadIdx.x + blockIdx.x*blockDim.x;
    if(workIndex < vectorLength)
    {
        C[workIndex] = A[workIndex] + B[workIndex];
    }
}
```
```cpp
// Copy data to the GPU
cudaMemcpy(devA, A, vectorLength*sizeof(float), cudaMemcpyDefault);
cudaMemcpy(devB, B, vectorLength*sizeof(float), cudaMemcpyDefault);

int threads = 256;
int blocks = cuda::ceil_div(vectorLength, threads);
vecAdd<<<blocks, threads>>>(devA, devB, devC, vectorLength);
cudaDeviceSynchronize();

// Copy results back to host
cudaMemcpy(C, devC, vectorLength*sizeof(float), cudaMemcpyDefault);
```

## Try it
This loop plays the GPU, running each thread in turn; a real GPU runs them all at once.
```python
import gpu_basics as gb
a = [1.0, 2.0, 3.0, 4.0, 5.0]
b = [10.0, 20.0, 30.0, 40.0, 50.0]
threads = 2
blocks = gb.blocks_needed(len(a), threads)          # 5 / 2, rounded up
c, who = gb.launch_vec_add(a, b, blocks, threads)
print(blocks, "blocks:", c)
print("(block, thread) per element:", who)
# Change: threads = 4. Predict the block count and which threads sit idle.
```

## Break it
- Round down instead, `blocks = len(a) // threads`: predict which element is never computed.
