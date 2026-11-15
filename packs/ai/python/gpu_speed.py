"""
gpu_speed.py -- Hardware course, steps 104-107: fewer bits, fused kernels, Nvidia's line-up, and
how GPUs (graphics processing units) talk to each other, each idea as a few readable lines of
plain Python on hand-sized numbers.

Nothing here runs on a GPU. Each function is a small, honest stand-in for the real thing: the
number formats are rounded bit for bit as the hardware would (fp32, bf16 and fp16 are checked
against Python's own `struct` conversions); a Triton-style "program" is a Python loop over blocks
that counts the bytes it would move to and from HBM (high-bandwidth memory); the GPU table holds
NVIDIA's published numbers (as of September 2026); and ring all-reduce passes chunks of Python
lists around a ring, counting every message. It uses only the standard library, so it runs the
same under real PyTorch and under minitorch (the numpy torch used in the app). Regions fenced
`# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Number formats    sign, exponent, mantissa; round any number to fp32 ... fp4; block scales
  Part 2  Mixed precision   bytes per parameter with Adam; loss scaling; why fp32 master weights
  Part 3  Kernel fusion     HBM traffic of bias + GELU, unfused vs fused; a Triton-style block loop
  Part 4  Nvidia GPUs       V100 to Rubin in one table; time to read every weight once
  Part 5  Interconnects     PCIe, NVLink, InfiniBand speeds; time to move GPT-2 small's gradients
  Part 6  Collectives       broadcast, reduce, all-gather, reduce-scatter, ring all-reduce

    python packs/ai/python/gpu_speed.py               # real torch (not needed, but importable)
    python packs/ai/python/gpu_speed.py --minitorch   # the numpy torch used in the app

Running example (the hardware course): GPT-2 small, 124M parameters, and its MLP's
(1024 x 768) @ (768 x 3072) matrix multiply for 1024 tokens.
"""

import math
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

GPT2_SMALL_PARAMS = 124_000_000


# =====================================================================================
# Part 1 -- Number formats: sign, exponent (the range), mantissa (the precision)
# =====================================================================================
# A floating-point number is sign x 1.mantissa x 2^exponent. More exponent bits reach bigger and
# smaller numbers (range); more mantissa bits put the steps between neighbours closer (precision).

FORMATS = {              # name: (exponent bits, mantissa bits); plus 1 sign bit each
    "fp32": (8, 23),     # IEEE 754 single precision
    "tf32": (8, 10),     # NVIDIA TensorFloat-32: fp32's range, fp16's precision (19 bits used)
    "bf16": (8, 7),      # brain floating point: the top 16 bits of fp32
    "fp16": (5, 10),     # IEEE 754 half precision
    "e5m2": (5, 2),      # fp8, more range
    "e4m3": (4, 3),      # fp8, more precision; no infinity
    "fp4": (2, 1),       # fp4 E2M1: only 0, 0.5, 1, 1.5, 2, 3, 4, 6 and their negatives
}
NO_INFINITY = {"e4m3", "fp4"}    # these spend the all-ones exponent on ordinary numbers


def total_bits(fmt):
    e, m = FORMATS[fmt]
    return 1 + e + m


def largest(fmt):
    """The biggest finite number the format can hold."""
    e, m = FORMATS[fmt]
    bias = 2 ** (e - 1) - 1
    if fmt == "fp4":                          # every exponent pattern is a number
        return (2 - 2 ** -m) * 2 ** (2 ** e - 1 - bias)
    if fmt == "e4m3":                         # top exponent used; only mantissa 111 is NaN
        return (2 - 2 ** (1 - m)) * 2 ** (2 ** e - 1 - bias)
    return (2 - 2 ** -m) * 2 ** bias          # IEEE style: all-ones exponent = inf / NaN


def smallest_normal(fmt):
    e, _ = FORMATS[fmt]
    return 2.0 ** (2 - 2 ** (e - 1))          # 2^(1 - bias)


def round_to(x, fmt):
    """Round x to the nearest number `fmt` can hold (ties to even), as the hardware does.
    Too big: infinity, or the largest number for formats without infinity (this toy clamps;
    real converters may give NaN instead)."""
    e, m = FORMATS[fmt]
    if x == 0 or math.isnan(x) or math.isinf(x):
        return x
    lowest_exp = 2 - 2 ** (e - 1)                     # smallest normal exponent (1 - bias)
    # <concept:number-formats>
    exp = max(math.frexp(abs(x))[1] - 1, lowest_exp)  # which power of 2 x sits above
    step = 2.0 ** (exp - m)                           # m mantissa bits: 2^m steps per power of 2
    y = round(abs(x) / step) * step                   # nearest step (ties go to even)
    if y > largest(fmt):                              # overflow
        y = largest(fmt) if fmt in NO_INFINITY else math.inf
    return math.copysign(y, x)
    # </concept:number-formats>


def fp32_bits(x):
    """The 32 bits of x as fp32: 'sign exponent mantissa', read with the standard library."""
    (n,) = struct.unpack(">I", struct.pack(">f", x))
    b = format(n, "032b")
    return f"{b[0]} {b[1:9]} {b[9:]}"


def fp32(x):
    """Python's own fp32 rounding (struct), used to check round_to."""
    return struct.unpack(">f", struct.pack(">f", x))[0]


def fp16(x):
    """Python's own fp16 rounding (struct 'e'), used to check round_to."""
    try:
        return struct.unpack(">e", struct.pack(">e", x))[0]
    except OverflowError:
        return math.copysign(math.inf, x)


def bf16(x):
    """bf16 is fp32 with the low 16 bits rounded away: the same 8-bit exponent, 7 mantissa bits."""
    (n,) = struct.unpack(">I", struct.pack(">f", x))
    n = (n + 0x7FFF + ((n >> 16) & 1)) & 0xFFFF0000       # round to nearest, ties to even
    return struct.unpack(">f", struct.pack(">I", n))[0]


def rounding_table(x):
    """{format: x rounded to it}, the page's "round 0.1 to every format"."""
    return {fmt: round_to(x, fmt) for fmt in FORMATS}


FP4_GRID = [0.0, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 6.0]


def block_fp4(values, power_of_two=True):
    """Block scaling (microscaling): a block shares one scale so its biggest value maps near fp4's
    6, and each value is stored as one fp4 number. MXFP4: 32 values, scale a power of two.
    NVFP4: 16 values, scale stored in fp8 E4M3 (plus one fp32 scale per tensor, left out here).
    Returns (scale, codes, rebuilt)."""
    top = max(abs(v) for v in values)
    if top == 0:
        return 1.0, [0.0] * len(values), [0.0] * len(values)
    if power_of_two:
        scale = 2.0 ** math.ceil(math.log2(top / 6))     # smallest power of 2 with top/scale <= 6
    else:
        scale = round_to(top / 6, "e4m3")                # a fraction, stored as fp8 E4M3
    codes = [round_to(v / scale, "fp4") for v in values]
    return scale, codes, [c * scale for c in codes]


# =====================================================================================
# Part 2 -- Mixed precision: 16-bit math, 32-bit master weights and optimizer state
# =====================================================================================

def adam_bytes_per_param():
    """Memory per parameter when training with Adam in mixed precision (the ZeRO paper's 16)."""
    return {
        "16-bit weights": 2,
        "16-bit gradients": 2,
        "fp32 master weights": 4,
        "Adam first average (fp32)": 4,
        "Adam second average (fp32)": 4,
    }


def training_memory_gb(n_params, bytes_per_param=None):
    """Weights, gradients and Adam state only (activations come on top)."""
    per = sum(adam_bytes_per_param().values()) if bytes_per_param is None else bytes_per_param
    return n_params * per / 1e9


def repeated_update(w, update, steps, fmt):
    """Add `update` to w `steps` times, rounding w to `fmt` after each step (as a 16-bit copy of
    the weights would be). With fp32 master weights the small updates add up; in bf16 they vanish."""
    # <concept:mixed-precision>
    w = round_to(w, fmt)
    for _ in range(steps):
        w = round_to(w + update, fmt)     # 1.0 + 0.0001 rounds back to 1.0 in bf16
    return w
    # </concept:mixed-precision>


def scaled_gradient(grad, scale, fmt="fp16"):
    """Loss scaling: multiply the loss (so every gradient) by `scale` before the 16-bit backward
    pass, then divide by `scale` in fp32. Returns (without scaling, with scaling) as seen by fp32."""
    # <concept:mixed-precision>
    plain = round_to(grad, fmt)                   # a tiny gradient may round to 0 (underflow)
    scaled = round_to(grad * scale, fmt) / scale  # scale up, store in 16 bits, unscale in fp32
    # </concept:mixed-precision>
    return plain, scaled


# =====================================================================================
# Part 3 -- Kernel fusion: fewer round trips to HBM
# =====================================================================================
# An elementwise op (add a bias, apply GELU) does one or two sums per number but must read the
# number from HBM and write the result back. Unfused, each op is its own kernel and its own
# round trip; fused, one kernel reads once, does both, and writes once.

def gelu(v):
    """GELU, the exact form: v times the chance a standard bell curve lies below v."""
    return 0.5 * v * (1 + math.erf(v / math.sqrt(2)))


def elementwise_traffic(n, n_ops, fused, bytes_per=2):
    """Bytes moved to and from HBM for n numbers through n_ops elementwise ops (small extras
    such as the bias vector left out)."""
    trips = 1 if fused else n_ops         # fused: one kernel for all the ops
    # <concept:kernel-fusion>
    return trips * 2 * n * bytes_per      # each kernel reads n numbers and writes n
    # </concept:kernel-fusion>


def fused_bias_gelu(x, bias, BLOCK=4):
    """A Triton-style program in plain Python: program `pid` handles one block of BLOCK numbers,
    loads them once, adds the bias, applies GELU and stores once. Returns (out, loads, stores)
    counted in numbers moved to and from "HBM" (the Python lists)."""
    n, out, loads, stores = len(x), [0.0] * len(x), 0, 0
    for pid in range(-(-n // BLOCK)):                       # cdiv: number of programs
        # <concept:kernel-fusion>
        offs = [o for o in range(pid * BLOCK, (pid + 1) * BLOCK) if o < n]   # masked offsets
        xs = [x[o] for o in offs]                           # one load from HBM
        ys = [gelu(v + bias[o % len(bias)]) for v, o in zip(xs, offs)]   # all math in registers
        for o, y in zip(offs, ys):
            out[o] = y                                      # one store to HBM
        # </concept:kernel-fusion>
        loads, stores = loads + len(offs), stores + len(offs)
    return out, loads, stores


def unfused_bias_gelu(x, bias):
    """The same result in two "kernels": add the bias (read x, write y), then GELU (read y, write
    out). Returns (out, loads, stores)."""
    y = [v + bias[i % len(bias)] for i, v in enumerate(x)]
    out = [gelu(v) for v in y]
    return out, 2 * len(x), 2 * len(x)


# =====================================================================================
# Part 4 -- Nvidia's data-center GPUs (NVIDIA's published numbers, as of September 2026)
# =====================================================================================
# One GPU each, SXM (the socketed module in servers). "pflops" is dense tensor-core throughput in
# the lowest precision listed (sparse figures on spec sheets are twice these). Memory in GB,
# bandwidth in TB/s, NVLink in GB/s per GPU counting both directions. Rubin is announced and in
# production; its NVLink figure is left out because NVIDIA's pages give two different numbers.

GPUS = [
    dict(name="V100", arch="Volta", year=2017, mem_gb=32, mem="HBM2", tb_s=0.9,
         pflops=0.125, fmt="fp16", nvlink_gb_s=300),
    dict(name="A100", arch="Ampere", year=2020, mem_gb=80, mem="HBM2e", tb_s=2.039,
         pflops=0.312, fmt="bf16", nvlink_gb_s=600),
    dict(name="H100", arch="Hopper", year=2022, mem_gb=80, mem="HBM3", tb_s=3.35,
         pflops=1.979, fmt="fp8", nvlink_gb_s=900),
    dict(name="H200", arch="Hopper", year=2024, mem_gb=141, mem="HBM3e", tb_s=4.8,
         pflops=1.979, fmt="fp8", nvlink_gb_s=900),
    dict(name="B200", arch="Blackwell", year=2024, mem_gb=186, mem="HBM3e", tb_s=8.0,
         pflops=10.0, fmt="fp4", nvlink_gb_s=1800),
    dict(name="B300", arch="Blackwell Ultra", year=2025, mem_gb=288, mem="HBM3e", tb_s=8.0,
         pflops=15.0, fmt="fp4", nvlink_gb_s=1800),
    dict(name="Rubin", arch="Rubin", year=2026, mem_gb=288, mem="HBM4", tb_s=None,
         pflops=50.0, fmt="fp4", nvlink_gb_s=None),
]


def gpu(name):
    return next(g for g in GPUS if g["name"] == name)


def weight_read_ms(n_params, bytes_per, tb_s):
    """Milliseconds to read every weight once from HBM: what one decoding step at batch 1 costs,
    since it is memory-bound."""
    # <concept:nvidia-gpus>
    total_bytes = n_params * bytes_per
    seconds = total_bytes / (tb_s * 1e12)       # TB/s = 10^12 bytes per second
    return seconds * 1e3
    # </concept:nvidia-gpus>


def matmul_ms(m, k, n, pflops):
    """Milliseconds for an (m x k) @ (k x n) matrix multiply at full dense speed: 2*m*k*n FLOPs
    (one multiply and one add per term)."""
    # <concept:nvidia-gpus>
    flops = 2 * m * k * n
    return flops / (pflops * 1e15) * 1e3
    # </concept:nvidia-gpus>


# =====================================================================================
# Part 5 -- Interconnects: how fast bytes move between GPUs
# =====================================================================================
# Speeds in GB/s ONE WAY. Network links are sold in gigaBITS per second (Gb/s): divide by 8.

LINKS = {
    "PCIe Gen5 x16": 64,          # 128 GB/s counting both directions
    "NVLink 4 (H100)": 450,       # 900 GB/s both directions
    "NVLink 5 (Blackwell)": 900,  # 1.8 TB/s both directions
    "InfiniBand NDR (400 Gb/s)": 400 / 8,
    "InfiniBand XDR (800 Gb/s)": 800 / 8,
}


def transfer_ms(n_bytes, gb_s):
    """Milliseconds to send n_bytes over a link of gb_s GB/s (one way, ignoring start-up delay)."""
    # <concept:interconnects>
    return n_bytes / (gb_s * 1e9) * 1e3
    # </concept:interconnects>


def link_times(n_bytes):
    """{link: milliseconds} to send n_bytes over each link in LINKS."""
    # <concept:interconnects>
    return {name: transfer_ms(n_bytes, gb_s) for name, gb_s in LINKS.items()}
    # </concept:interconnects>


# =====================================================================================
# Part 6 -- Collectives: moving data among N GPUs in set patterns
# =====================================================================================
# data[g] is GPU g's list of numbers. Each function returns the new lists, one per GPU.

def broadcast(data, root=0):
    """Everyone gets a copy of the root's list."""
    return [list(data[root]) for _ in data]


def reduce(data, root=0):
    """The root gets the elementwise sum; the others keep what they had."""
    total = [sum(col) for col in zip(*data)]
    return [total if g == root else list(d) for g, d in enumerate(data)]


def all_gather(pieces):
    """Everyone gets every GPU's piece, joined in GPU order."""
    joined = [x for p in pieces for x in p]
    return [list(joined) for _ in pieces]


def chunk(xs, n):
    size = len(xs) // n
    return [xs[i * size:(i + 1) * size] for i in range(n)]


def ring_all_reduce(data, phases=("reduce-scatter", "all-gather")):
    """Sum everyone's lists, passing chunks around a ring: GPU g only ever sends to g + 1.
    Phase 1 (reduce-scatter): N - 1 steps; afterwards GPU g holds the full sum of chunk (g + 1) % N.
    Phase 2 (all-gather): N - 1 more steps pass the finished chunks round.
    Returns (result, messages, numbers sent per GPU)."""
    N = len(data)
    bufs = [chunk(list(d), N) for d in data]            # bufs[g][c]: GPU g's copy of chunk c
    messages = sent = 0
    for phase in phases:
        for step in range(N - 1):
            # <concept:collectives>
            outgoing = []
            for g in range(N):                          # every GPU sends one chunk to its right
                c = (g - step) % N if phase == "reduce-scatter" else (g + 1 - step) % N
                outgoing.append(((g + 1) % N, c, list(bufs[g][c])))
            for to, c, piece in outgoing:               # reduce-scatter adds; all-gather copies
                bufs[to][c] = [a + b for a, b in zip(bufs[to][c], piece)] if phase == "reduce-scatter" else piece
            # </concept:collectives>
            messages += N
            sent += len(outgoing[0][2])
    return [[x for c in b for x in c] for b in bufs], messages, sent


def reduce_scatter_counts(N):
    """After reduce-scatter on N GPUs: counts[g][c] = how many GPUs' numbers GPU g's copy of
    chunk c holds (the page's picture). Each row has exactly one N: the chunk that GPU finished."""
    ones = [[1] * N for _ in range(N)]                # every GPU starts with one number per chunk
    return ring_all_reduce(ones, phases=("reduce-scatter",))[0]


def naive_all_reduce_load(N, n):
    """Everyone sends its n numbers to GPU 0, which sums and sends the total back: GPU 0 receives
    and sends (N - 1) * n numbers, growing with N."""
    return (N - 1) * n


if __name__ == "__main__":
    for fmt, v in rounding_table(0.1).items():
        print(f"{fmt:>5} ({total_bits(fmt):>2} bits): 0.1 -> {v!r}")
    print("bytes per parameter with Adam:", sum(adam_bytes_per_param().values()))
    print("bf16 weight after 100 steps of +0.0001:", repeated_update(1.0, 1e-4, 100, "bf16"))
    print("fp32 weight after 100 steps of +0.0001:", repeated_update(1.0, 1e-4, 100, "fp32"))
    n = 1024 * 3072
    print("bias+GELU MB unfused/fused:", elementwise_traffic(n, 2, False) / 1e6,
          elementwise_traffic(n, 2, True) / 1e6)
    for g in GPUS:
        if g["tb_s"]:
            print(f"{g['name']}: read GPT-2 small (bf16) in {weight_read_ms(GPT2_SMALL_PARAMS, 2, g['tb_s']):.3f} ms")
    print(link_times(GPT2_SMALL_PARAMS * 2))
    out, msgs, sent = ring_all_reduce([[1, 2, 3, 4], [10, 20, 30, 40], [100, 200, 300, 400], [0, 0, 0, 1]])
    print("ring all-reduce:", out[0], "messages", msgs, "numbers sent per GPU", sent)
