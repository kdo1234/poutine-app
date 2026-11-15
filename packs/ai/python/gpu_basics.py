"""
gpu_basics.py -- Hardware course, phase 11, steps 100-103 (PLAN.md §21): how a GPU (graphics
processing unit) runs a model's matrix multiplies, told with GPT-2 small's MLP matrix multiply,
(1024 x 768) @ (768 x 3072), as the running example.

NOTHING HERE RUNS ON A GPU. Every function is a small, honest stand-in written in plain Python:
it counts or simulates what the hardware does (thread indices of a kernel launch, a warp's
passes through an if/else, memory transactions, roofline arithmetic, tile loads, a 4 x 4 x 4
matrix multiply-accumulate) so the numbers on the pages can be checked by hand. Chip numbers
are NVIDIA's published figures for the H100 SXM as read on 2026-09-26 (the H100 product page,
the Hopper Tuning Guide and the CUDA Programming Guide); they will date. Regions fenced
`# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  GPU overview       count a matmul's independent pieces; few fast workers vs many slow
  Part 2  CUDA kernels       global thread index, blocks needed, a simulated vector-add launch
  Part 3  GPU architecture   warps per block, divergence passes, occupancy from registers
  Part 4  Memory hierarchy   H100 memory levels; 32-byte transactions, coalesced vs scattered
  Part 5  Roofline           arithmetic intensity, ridge point, attainable FLOP/s
  Part 6  Tiled matmul       count main-memory reads with and without tiles; a tiled matmul
  Part 7  Tensor cores       one 4 x 4 x 4 multiply-accumulate; instruction counts; peak ratios

    python packs/ai/python/gpu_basics.py               # plain Python; real torch not needed
    python packs/ai/python/gpu_basics.py --minitorch   # the numpy torch used in the app

Only plain Python is used (lists and integers), so it runs the same under real PyTorch and
under minitorch.
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

# GPT-2 small's first MLP matrix multiply for 1024 tokens: (M, K) @ (K, N).
GPT2_MLP = (1024, 768, 3072)

# NVIDIA H100 SXM, as published (checked 2026-09-26). Dense = without the 2:4 sparsity trick
# that NVIDIA's headline numbers assume (they print 1,979 teraFLOPS bf16 "with sparsity").
H100 = {
    "sms": 132,                        # streaming multiprocessors (Hopper architecture blog)
    "fp32_cores_per_sm": 128,
    "fp32_flops": 67e12,               # plain FP32 cores (product page)
    "bf16_dense_flops": 989e12,        # tensor cores, dense (half the 1,979 "with sparsity")
    "hbm_bytes_per_s": 3.35e12,        # HBM3 bandwidth (product page)
    "hbm_bytes": 80e9,
    "l2_bytes": 50e6,                  # Hopper Tuning Guide
    "l1_shared_bytes_per_sm": 256 * 1024, # combined L1 / texture / shared memory per SM
    "shared_bytes_per_sm": 228 * 1024, # the most of it that can be shared memory
    "registers_per_sm": 65536,         # 64K 32-bit registers = 256 KB per SM
    "max_warps_per_sm": 64,
    "max_threads_per_sm": 2048,
}
WARP = 32                              # threads per warp, on every NVIDIA GPU so far


def ceil_div(a, b):
    """a / b rounded up: how many groups of b cover a things."""
    return (a + b - 1) // b


# =====================================================================================
# Part 1 -- GPU overview: a matmul is millions of independent dot products
# =====================================================================================

def matmul_work(m, k, n):
    """(outputs, multiply-adds per output, FLOPs) for (m, k) @ (k, n). Each of the m * n outputs
    is its own dot product of length k; none needs another's result, so all can run at once.
    One multiply-add is two FLOPs (floating-point operations)."""
    # <concept:gpu-overview>
    outputs = m * n                    # one dot product per output number
    flops = 2 * m * k * n              # each dot product: k multiplies and k adds
    return outputs, k, flops
    # </concept:gpu-overview>


def finish_time(jobs, workers, minutes_per_job):
    """Minutes for `workers` to finish `jobs` independent jobs, all working at once."""
    return ceil_div(jobs, workers) * minutes_per_job


# =====================================================================================
# Part 2 -- CUDA kernels: one function, run by a grid of blocks of threads
# =====================================================================================

def global_index(block_idx, block_dim, thread_idx):
    """The element a thread works on: blockIdx.x * blockDim.x + threadIdx.x."""
    return block_idx * block_dim + thread_idx


def blocks_needed(n, threads):
    """Blocks to launch so that blocks * threads >= n (the last block may have idle threads)."""
    return ceil_div(n, threads)


def launch_vec_add(a, b, blocks, threads):
    """Simulate vecAdd<<<blocks, threads>>>(a, b, c, n): every (block, thread) pair runs the same
    kernel body once. A real GPU runs them at the same time; this loop runs them one by one.
    Returns c and who wrote each element, as (block, thread)."""
    n = len(a)
    c, who = [0.0] * n, [None] * n
    for block_idx in range(blocks):
        for thread_idx in range(threads):
            # <concept:cuda-kernels>
            i = block_idx * threads + thread_idx    # blockIdx.x * blockDim.x + threadIdx.x
            if i < n:                               # spare threads in the last block do nothing
                c[i] = a[i] + b[i]
                who[i] = (block_idx, thread_idx)    # (the simulation's bookkeeping)
            # </concept:cuda-kernels>
    return c, who


# =====================================================================================
# Part 3 -- GPU architecture: SMs run warps of 32 threads in lockstep
# =====================================================================================

def warps_per_block(threads):
    """A block is cut into warps of 32 threads; a part-full last warp still takes a whole warp."""
    return ceil_div(threads, WARP)


def warp_steps(takes_if, if_steps, else_steps):
    """Steps a warp spends on `if (...) {if_steps} else {else_steps}`. The warp runs one
    instruction for all its threads at a time, so if its threads disagree it runs both
    branches, one after the other, with the other threads masked off (switched off)."""
    # <concept:gpu-architecture>
    steps = 0
    if any(takes_if): steps += if_steps              # some thread needs the if-branch
    if not all(takes_if): steps += else_steps        # some thread needs the else-branch
    return steps                                     # disagreeing threads: both branches
    # </concept:gpu-architecture>


def occupancy(threads_per_block, regs_per_thread, sm=H100):
    """Fraction of an SM's warp slots kept busy, when registers are the limit: blocks that fit
    = registers per SM // registers per block (also at most max_threads_per_sm // threads)."""
    regs_per_block = threads_per_block * regs_per_thread
    blocks = min(sm["registers_per_sm"] // regs_per_block, sm["max_threads_per_sm"] // threads_per_block)
    warps = blocks * warps_per_block(threads_per_block)
    return warps / sm["max_warps_per_sm"]


# =====================================================================================
# Part 4 -- Memory hierarchy: small and fast near the cores, big and slower far away
# =====================================================================================

def memory_levels(gpu=H100):
    """(level, bytes) from nearest the cores to farthest, for one H100 SXM. Registers and
    shared memory are per SM; L2 and HBM (high-bandwidth memory) are shared by all SMs."""
    return [
        ("registers (per SM)", gpu["registers_per_sm"] * 4),
        ("L1 / shared memory (per SM)", int(gpu["l1_shared_bytes_per_sm"])),
        ("L2 cache (whole chip)", int(gpu["l2_bytes"])),
        ("HBM3 (whole chip)", int(gpu["hbm_bytes"])),
    ]


def transactions(addresses, segment=32):
    """Main-memory transactions a warp needs when its threads read these byte addresses: memory
    moves whole 32-byte segments, so count the distinct segments touched."""
    # <concept:memory-hierarchy>
    segments = {addr // segment for addr in addresses}   # which 32-byte pieces are touched
    moved = len(segments) * segment                      # bytes that actually travel
    used = 4 * len(addresses)                            # each thread wanted one 4-byte float
    return len(segments), moved, used / moved
    # </concept:memory-hierarchy>


def warp_addresses(stride_floats, threads=WARP):
    """Byte addresses read by a warp whose thread t reads float number t * stride_floats."""
    return [4 * stride_floats * t for t in range(threads)]


# =====================================================================================
# Part 5 -- Roofline: memory-bound or compute-bound?
# =====================================================================================

def ridge_point(peak_flops, bandwidth):
    """FLOPs per byte where the two roofs meet: below it, memory is the limit."""
    return peak_flops / bandwidth


def attainable(intensity, peak_flops, bandwidth):
    """The roofline: a kernel with this many FLOPs per byte can reach at most this many FLOP/s."""
    # <concept:roofline>
    memory_roof = bandwidth * intensity        # bytes per second x FLOPs per byte
    return min(peak_flops, memory_roof)        # the lower roof wins
    # </concept:roofline>


def matmul_intensity(m, k, n, bytes_per_number=2):
    """FLOPs per byte of (m, k) @ (k, n) if each input is read once and the output written once
    (the best case), in bf16 (2 bytes per number)."""
    flops = 2 * m * k * n
    moved = (m * k + k * n + m * n) * bytes_per_number
    return flops / moved


def layernorm_intensity(flops_per_number=8, bytes_per_number=2):
    """FLOPs per byte of LayerNorm: each number is read once and written once, with a handful of
    FLOPs in between (about 8: add for the mean; subtract, square, add for the variance; subtract,
    divide; scale, shift). The exact count doesn't matter: it stays near a few per byte."""
    return flops_per_number / (2 * bytes_per_number)


# =====================================================================================
# Part 6 -- Tiled matmul: load a tile into shared memory once, use it many times
# =====================================================================================

def naive_reads(n):
    """Numbers read from main memory by an n x n matmul where each output reads its own row of A
    and column of B: n * n outputs x 2n numbers each."""
    return n * n * 2 * n


def tiled_reads(n, t):
    """Numbers read with t x t tiles: each of (n/t)^2 output tiles loads n/t pairs of tiles of
    t * t numbers. Every number loaded is then used t times from shared memory."""
    tiles = n // t
    return tiles * tiles * tiles * 2 * t * t


def tiled_matmul(A, B, t):
    """C = A @ B for square list-of-lists matrices, one t x t output tile at a time, counting the
    numbers loaded from "main memory". Returns (C, loads)."""
    n = len(A)
    C = [[0.0] * n for _ in range(n)]
    loads = 0
    for r in range(0, n, t):                 # one output tile = one thread block
        for c in range(0, n, t):
            for s in range(0, n, t):         # walk along the shared dimension, tile by tile
                # <concept:tiled-matmul>
                a = [row[s:s + t] for row in A[r:r + t]]     # load a t x t tile of A once
                b = [row[c:c + t] for row in B[s:s + t]]     # and a t x t tile of B
                loads += 2 * t * t
                for i in range(t):                           # every number is reused t times
                    for j in range(t):
                        C[r + i][c + j] += sum(a[i][x] * b[x][j] for x in range(t))
                # </concept:tiled-matmul>
    return C, loads


# =====================================================================================
# Part 7 -- Tensor cores: a small matrix multiply-accumulate per instruction
# =====================================================================================

def mma_4x4x4(A, B, C):
    """What one Volta tensor core does per clock: D = A @ B + C for 4 x 4 matrices, 64
    multiply-adds (inputs in 16 bits, products summed in 32 bits on the real chip).
    Returns (D, multiply_adds)."""
    # <concept:tensor-cores>
    D = [[C[i][j] + sum(A[i][x] * B[x][j] for x in range(4)) for j in range(4)] for i in range(4)]
    return D, 4 * 4 * 4                   # 16 outputs x 4 multiply-adds each, one instruction
    # </concept:tensor-cores>


def mma_count(m, k, n, tile=4):
    """How many tile x tile x tile multiply-accumulates cover (m, k) @ (k, n)."""
    return ceil_div(m, tile) * ceil_div(k, tile) * ceil_div(n, tile)


def peak_ratio(gpu=H100):
    """Dense bf16 tensor-core FLOP/s over plain FP32-core FLOP/s."""
    return gpu["bf16_dense_flops"] / gpu["fp32_flops"]


if __name__ == "__main__":
    m, k, n = GPT2_MLP
    print("GPT-2 MLP matmul work:", matmul_work(m, k, n))
    print("vector add of 10 with 4 threads per block:", launch_vec_add(list(range(10)), [1] * 10, blocks_needed(10, 4), 4)[0])
    print("divergent warp steps:", warp_steps([True, False] * 16, 10, 10))
    print("occupancy, 256 threads x 64 registers:", occupancy(256, 64))
    print("coalesced:", transactions(warp_addresses(1)), "scattered:", transactions(warp_addresses(8)))
    print("ridge:", round(ridge_point(H100["bf16_dense_flops"], H100["hbm_bytes_per_s"])),
          "MLP intensity:", round(matmul_intensity(m, k, n)), "LayerNorm:", layernorm_intensity())
    print("reads 4x4, naive vs 2x2 tiles:", naive_reads(4), tiled_reads(4, 2))
    print("4x4x4 MMAs for the MLP matmul:", mma_count(m, k, n), "peak ratio:", round(peak_ratio(), 1))
