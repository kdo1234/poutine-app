"""Tests for gpu_speed.py (Hardware course, steps 104-107): each function's key claim, under real
PyTorch and under minitorch (the `M` fixture below imports the module twice, once with each
backend installed as `torch`; the module itself uses only the standard library).

Run:  python -m pytest packs/ai/python/tests/test_gpu_speed.py
"""

import contextlib
import importlib
import math
import os
import re
import struct
import sys
import time
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import gpu_speed.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("gpu_speed", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            gs = importlib.import_module("gpu_speed")
    finally:
        sys.modules.pop("gpu_speed", None)
        if saved is not None:
            sys.modules["gpu_speed"] = saved
    ns = SimpleNamespace(torch=lib, gs=gs, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== number formats

SAMPLES = [0.1, 1 / 3, math.pi, 1.0, 1.0 + 2 ** -8, 70000.0, 65504.0, 65520.0, 1e-8, 6e-8, 3e-5,
           -2.5, 123456.789, 1e-40, 3.0e38, -7.25e-3, 0.0999755859375]


def test_round_to_matches_struct_fp32_fp16_bf16(M):
    gs = M.gs
    for x in SAMPLES:
        assert gs.round_to(x, "fp32") == gs.fp32(x), x
        assert gs.round_to(x, "fp16") == gs.fp16(x), x
        if abs(x) < 3.38e38:                        # bf16's own overflow edge aside
            assert gs.round_to(x, "bf16") == gs.bf16(x), x


def test_round_to_matches_real_torch_fp8():
    torch = pytest.importorskip("torch")
    gs = _load("torch").gs
    for x in [0.1, 1 / 3, math.pi, 2.5, -7.25e-3, 300.0, 1e-3, 0.013]:
        assert gs.round_to(x, "e4m3") == torch.tensor(x).to(torch.float8_e4m3fn).item(), x
        assert gs.round_to(x, "e5m2") == torch.tensor(x).to(torch.float8_e5m2).item(), x
        assert gs.round_to(x, "bf16") == torch.tensor(x).to(torch.bfloat16).item(), x


def test_largest_and_bits(M):
    gs = M.gs
    assert gs.largest("fp16") == 65504 and gs.largest("e4m3") == 448 and gs.largest("e5m2") == 57344
    assert gs.largest("fp4") == 6 and gs.largest("fp32") == struct.unpack(">f", b"\x7f\x7f\xff\xff")[0]
    assert [gs.total_bits(f) for f in gs.FORMATS] == [32, 19, 16, 16, 8, 8, 4]
    assert gs.fp32_bits(0.1) == "0 01111011 10011001100110011001101"
    assert gs.smallest_normal("fp16") == 2 ** -14


def test_overflow_and_underflow(M):
    gs = M.gs
    assert gs.round_to(70000, "fp16") == math.inf and gs.round_to(70000, "bf16") == 70144
    assert gs.round_to(-1e6, "e5m2") == -math.inf
    assert gs.round_to(500, "e4m3") == 448 and gs.round_to(10, "fp4") == 6   # no infinity: clamp
    assert gs.round_to(1e-8, "fp16") == 0 and gs.round_to(1e-8, "bf16") > 0  # range decides


def test_fp4_grid_and_rounding_table(M):
    gs = M.gs
    grid = sorted({abs(gs.round_to(k / 16, "fp4")) for k in range(0, 200)})
    assert grid == gs.FP4_GRID
    t = gs.rounding_table(0.1)
    assert t["bf16"] == 0.10009765625 and t["fp16"] == 0.0999755859375
    assert t["e4m3"] == 0.1015625 and t["e5m2"] == 0.09375 and t["fp4"] == 0.0


def test_block_fp4(M):
    gs = M.gs
    block = [0.3, -1.2, 0.05, 2.5]
    scale, codes, back = gs.block_fp4(block)
    assert math.log2(scale).is_integer() and all(c in gs.FP4_GRID or -c in gs.FP4_GRID for c in codes)
    assert max(abs(c) for c in codes) <= 6
    scale2, _, back2 = gs.block_fp4(block, power_of_two=False)     # NVFP4-style finer scale
    err = lambda b: max(abs(a - v) for a, v in zip(b, block))     # noqa: E731
    assert err(back2) < err(back)
    assert gs.block_fp4([0.0, 0.0])[1] == [0.0, 0.0]


# ================================================================== mixed precision

def test_adam_bytes(M):
    gs = M.gs
    assert sum(gs.adam_bytes_per_param().values()) == 16
    assert round(gs.training_memory_gb(1.5e9)) == 24                  # the ZeRO paper's GPT-2 1.5B
    assert round(gs.training_memory_gb(124e6), 3) == 1.984


def test_master_weights(M):
    gs = M.gs
    assert gs.repeated_update(1.0, 1e-4, 100, "bf16") == 1.0            # every update rounds away
    assert gs.repeated_update(1.0, 1e-4, 100, "fp16") == 1.0
    assert abs(gs.repeated_update(1.0, 1e-4, 100, "fp32") - 1.01) < 1e-5


def test_loss_scaling(M):
    gs = M.gs
    plain, scaled = gs.scaled_gradient(1e-8, 65536)
    assert plain == 0.0 and abs(scaled - 1e-8) / 1e-8 < 1e-3
    assert gs.scaled_gradient(1e-8, 1, "bf16")[0] > 0                   # bf16 needs no scaling here
    assert gs.round_to(1e-3 * 2 ** 40, "fp16") == math.inf              # too big a scale overflows


# ================================================================== kernel fusion

def test_traffic(M):
    gs = M.gs
    n = 1024 * 3072
    assert gs.elementwise_traffic(n, 2, False) == 2 * gs.elementwise_traffic(n, 2, True) == 8 * n
    assert gs.elementwise_traffic(n, 3, False) == 3 * gs.elementwise_traffic(n, 3, True)


def test_fused_matches_unfused(M):
    gs = M.gs
    x, bias = [-1.0, 0.0, 0.5, 1.0, 2.0, -0.5, 3.0], [0.1, -0.1, 0.0]
    fused, loads, stores = gs.fused_bias_gelu(x, bias, BLOCK=4)       # 2 programs, the last masked
    unfused, uloads, ustores = gs.unfused_bias_gelu(x, bias)
    assert fused == unfused and (loads, stores) == (7, 7) and (uloads, ustores) == (14, 14)
    assert abs(gs.gelu(1.0) - 0.8413447460685429) < 1e-12 and gs.gelu(0.0) == 0.0


# ================================================================== Nvidia GPUs

def test_gpu_table(M):
    gs = M.gs
    names = [g["name"] for g in gs.GPUS]
    assert names == ["V100", "A100", "H100", "H200", "B200", "B300", "Rubin"]
    years = [g["year"] for g in gs.GPUS]
    assert years == sorted(years)
    bw = [g["tb_s"] for g in gs.GPUS if g["tb_s"]]
    assert bw == sorted(bw) and round(bw[-1] / bw[0], 1) == 8.9
    assert gs.gpu("H100")["pflops"] * 2 == 3.958                        # spec sheet's sparse fp8


def test_gpu_arithmetic(M):
    gs = M.gs
    assert round(gs.weight_read_ms(124e6, 2, 0.9), 3) == 0.276
    assert round(gs.weight_read_ms(124e6, 2, 8.0), 3) == 0.031
    assert round(gs.matmul_ms(1024, 768, 3072, 0.989) * 1e3, 1) == 4.9


# ================================================================== interconnects

def test_links(M):
    gs = M.gs
    t = gs.link_times(124e6 * 2)
    assert round(t["NVLink 5 (Blackwell)"], 2) == 0.28 and round(t["PCIe Gen5 x16"], 1) == 3.9
    assert gs.LINKS["InfiniBand XDR (800 Gb/s)"] == 100
    assert min(t, key=t.get) == "NVLink 5 (Blackwell)"


# ================================================================== collectives

def test_simple_collectives(M):
    gs = M.gs
    data = [[1, 2], [10, 20], [100, 200]]
    assert gs.broadcast(data, root=1) == [[10, 20]] * 3
    assert gs.reduce(data)[0] == [111, 222] and gs.reduce(data)[2] == [100, 200]
    assert gs.all_gather([[1], [2], [3]]) == [[1, 2, 3]] * 3


@pytest.mark.parametrize("N", [1, 2, 3, 4, 8])
def test_ring_all_reduce(M, N):
    gs = M.gs
    k = 3
    data = [[(g + 1) * 10 ** c for c in range(N * k)] for g in range(N)]
    total = [sum(col) for col in zip(*data)]
    result, messages, sent = gs.ring_all_reduce(data)
    assert all(r == total for r in result)
    assert messages == 2 * (N - 1) * N
    assert sent == 2 * (N - 1) * k == 2 * (N - 1) / N * (N * k)       # 2(N-1)/N of its list


def test_reduce_scatter_counts(M):
    gs = M.gs
    counts = gs.reduce_scatter_counts(4)
    assert counts == [[1, 4, 3, 2], [2, 1, 4, 3], [3, 2, 1, 4], [4, 3, 2, 1]]   # the page's picture
    for g, row in enumerate(counts):
        assert row[(g + 1) % 4] == 4                                   # GPU g finished chunk g + 1
    assert gs.naive_all_reduce_load(8, 4) == 28


# ================================================================== the whole file

def test_every_demo_is_fast(M):
    gs = M.gs
    t0 = time.perf_counter()
    gs.rounding_table(0.1)
    gs.fused_bias_gelu([0.5] * 1000, [0.1], BLOCK=64)
    gs.ring_all_reduce([[1.0] * 64 for _ in range(8)])
    assert time.perf_counter() - t0 < 1.0


MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"number-formats", "mixed-precision", "kernel-fusion", "nvidia-gpus", "interconnects", "collectives"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "gpu_speed.py"), encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not re.match(r"\s*#\s*</?concept:", line):
                continue
            m = MARKER.search(line)
            assert m and line.strip() == m.group(0), f"line {n}: {line!r}"
            closing, cid = m.group(1) == "/", m.group(2)
            assert cid in ids, f"line {n}: unknown concept id {cid!r}"
            if closing:
                assert stack and stack[-1][0] == cid, f"line {n}: unbalanced close {cid}"
                assert n - stack[-1][1] > 1, f"line {n}: empty region {cid}"
                stack.pop()
            else:
                assert cid not in [s[0] for s in stack], f"line {n}: {cid} nested in itself"
                stack.append((cid, n))
                seen.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert seen == PAGES


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 8 lines each)."""
    with open(os.path.join(LEARN, "gpu_speed.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
