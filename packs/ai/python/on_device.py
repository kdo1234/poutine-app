"""
on_device.py -- Hardware course, step 113 "On-device and inference-only hardware": Apple silicon's
unified memory, MLX's lazy evaluation, and inference chips that keep weights in on-chip SRAM, each
idea as a few readable lines of plain Python on hand-sized numbers.

Nothing here runs on a Mac, an iPad, MLX or an inference chip. Each function is a small, honest
stand-in: the chip tables hold the makers' published numbers (as of October 2026: apple.com spec
pages, NVIDIA's Groq 3 LPX page and blog, Cerebras's WSE-3T page); the speeds are ceilings from
"bytes read per token / bandwidth", the same model the roofline page uses; and MLX's lazy
evaluation is re-implemented as a tiny graph of Python lists that computes only what you ask for.
It uses only the standard library, so it runs the same under real PyTorch and under minitorch (the
numpy torch used in the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices
a concept page shows.

  Part 1  Unified memory    quantized model sizes; does it fit; decode ceiling = bandwidth / bytes
  Part 2  MLX               a lazy graph: record ops, compute only what eval() asks for
  Part 3  Inference chips   chips needed per model; time per token from HBM vs on-chip SRAM

    python packs/ai/python/on_device.py

Running example (the hardware course): GPT-2 small, 124M parameters, on "the cat sat on the".
"""

import math

GPT2_SMALL_PARAMS = 124_000_000


# =====================================================================================
# Part 1 -- Unified memory: one pool for CPU, GPU and Neural Engine
# =====================================================================================
# Decoding one token at batch 1 reads every weight once, and each weight is used for only a
# couple of FLOPs: far below the ridge point, so memory bandwidth sets the speed. A ceiling:
#     tokens per second <= bandwidth / bytes of weights read per token.
# Real speeds land below it: the KV cache is read too, and no chip reaches its peak bandwidth.

APPLE = {   # as of October 2026, apple.com spec pages (largest memory option of each chip)
    "iPad Pro M5": dict(mem_gb=16, gb_s=153),
    "MacBook Pro M5 Max": dict(mem_gb=128, gb_s=614),
    "Mac Studio M5 Ultra": dict(mem_gb=512, gb_s=1200),
}
RTX_5090_GB = 32            # NVIDIA GeForce RTX 5090: 32 GB of GDDR7 on the card
M4_GB_S, M5_GB_S = 120, 153  # Apple ML research, Nov 2025: M5 has 28% more bandwidth than M4


def quantized_gb(n_params, bits=4, block=32, scale_bits=16):
    """Gigabytes of weights at `bits` per weight, plus one `scale_bits` scale per `block` weights."""
    # <concept:unified-memory>
    bits_per_weight = bits + scale_bits / block       # 4 + 16/32 = 4.5 bits
    return n_params * bits_per_weight / 8 / 1e9


def decode_ceiling(model_gb, gb_s):
    """Most tokens per second at batch 1: every weight is read once per token."""
    return gb_s / model_gb
    # </concept:unified-memory>


def fits(model_gb, mem_gb):
    return model_gb <= mem_gb


def apple_table(n_params_list, bits=4):
    """[(device, params, GB, fits?, ceiling tokens/s or None)] for every Apple device."""
    rows = []
    for name, spec in APPLE.items():
        for n in n_params_list:
            gb = quantized_gb(n, bits)
            ok = fits(gb, spec["mem_gb"])
            rows.append((name, n, gb, ok, decode_ceiling(gb, spec["gb_s"]) if ok else None))
    return rows


# =====================================================================================
# Part 2 -- MLX: lazy evaluation, re-implemented as a tiny graph
# =====================================================================================
# In MLX, `c = a + b` computes nothing: it records a node. `mx.eval(c)` (or printing c) walks
# back from c and runs only the nodes c depends on. Here a node holds an op name, its inputs and,
# once computed, its value (a list of floats). Constants become leaves.

OPS = {
    "+": lambda x, y: [a + b for a, b in zip(x, y)],
    "*": lambda x, y: [a * b for a, b in zip(x, y)],
}


class Lazy:
    def __init__(self, name, op=None, inputs=(), value=None):
        self.name, self.op, self.inputs, self.value = name, op, tuple(inputs), value

    def _node(self, other, op):
        if not isinstance(other, Lazy):
            n = len(self.value) if self.value is not None else _length(self)
            other = Lazy(str(other), value=[float(other)] * n)
        return Lazy(f"({self.name}{op}{other.name})", op, (self, other))

    def __add__(self, other):
        return self._node(other, "+")

    def __mul__(self, other):
        return self._node(other, "*")


def _length(node):
    while node.value is None:
        node = node.inputs[0]
    return len(node.value)


def leaf(name, values):
    """An input array: already has its value."""
    return Lazy(name, value=[float(v) for v in values])


def evaluate(node, done):
    """Compute `node`, running only the nodes it needs; append each op run to `done`."""
    # <concept:mlx>
    if node.value is None:                           # not computed yet
        args = [evaluate(x, done) for x in node.inputs]
        node.value = OPS[node.op](*args)
        done.append(node.name)
    return node.value
    # </concept:mlx>


def eager_peak_mb(n_params, init_bytes=4, load_bytes=2):
    """Build a model eagerly in fp32, then load fp16 weights: the fp32 copy exists first."""
    return n_params * max(init_bytes, load_bytes) / 1e6


def lazy_peak_mb(n_params, load_bytes=2):
    """Build it lazily: the fp32 initial weights are never computed, only the loaded ones exist."""
    return n_params * load_bytes / 1e6


# =====================================================================================
# Part 3 -- Inference chips: weights in on-chip SRAM instead of HBM
# =====================================================================================
# SRAM beside the cores is far faster than HBM but holds far less, so a model is cut into
# slices, one per chip. For one user the chips take turns, layer after layer: each reads its own
# slice at its own bandwidth, so the time per token is model bytes / one chip's bandwidth, plus
# a hop between chips. GB / (TB/s) = milliseconds.

SERVING = {   # as of October 2026; per chip
    "B300": dict(mem_gb=288, tb_s=8.0, memory="HBM3e"),              # NVIDIA (gpu_speed.py)
    "Groq 3 LPU": dict(mem_gb=0.5, tb_s=150.0, memory="SRAM"),       # NVIDIA Groq 3 LPX, 2026
    "WSE-3T": dict(mem_gb=44, tb_s=43_200.0, memory="SRAM"),         # Cerebras: 43.2 PB/s
}


def chips_for(model_gb, mem_gb):
    """Chips needed just to hold the weights."""
    return math.ceil(model_gb / mem_gb)


def ms_per_token(model_gb, chip, hop_ms=0.0):
    """Read every weight once, chips taking turns; `hop_ms` per hand-over between chips."""
    # <concept:inference-chips>
    spec = SERVING[chip]
    n = chips_for(model_gb, spec["mem_gb"])
    slice_ms = (model_gb / n) / spec["tb_s"]          # GB / (TB/s) = ms
    return n * slice_ms + (n - 1) * hop_ms
    # </concept:inference-chips>


def tokens_per_s(ms):
    return 1000 / ms


if __name__ == "__main__":
    for row in apple_table([GPT2_SMALL_PARAMS, 8e9, 70e9]):
        print(row)
    x = leaf("x", [1, 2, 3])
    a = x * 2
    b = a * a
    c = a + 1
    done = []
    print(evaluate(c, done), done, b.value)
    for chip in SERVING:
        print(chip, chips_for(140, SERVING[chip]["mem_gb"]), round(ms_per_token(140, chip), 4))
