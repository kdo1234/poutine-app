"""Tests for gpu_basics.py (Hardware course, steps 100-103): each function's key claim, under
real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_gpu_basics.py
"""

import contextlib
import importlib
import os
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import gpu_basics.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("gpu_basics", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            gb = importlib.import_module("gpu_basics")
    finally:
        sys.modules.pop("gpu_basics", None)
        if saved is not None:
            sys.modules["gpu_basics"] = saved
    ns = SimpleNamespace(torch=lib, gb=gb, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== gpu overview

def test_matmul_work_counts_independent_dot_products(M):
    gb = M.gb
    assert gb.matmul_work(2, 3, 4) == (8, 3, 48)
    outputs, per, flops = gb.matmul_work(*gb.GPT2_MLP)
    assert outputs == 1024 * 3072 == 3_145_728 and per == 768
    assert flops == 4_831_838_208                                   # about 4.8 billion FLOPs


def test_many_slow_workers_beat_few_fast_ones_on_many_jobs(M):
    gb = M.gb
    assert gb.finish_time(3000, 8, 1) == 375
    assert gb.finish_time(3000, 1000, 4) == 12
    assert gb.finish_time(1, 8, 1) < gb.finish_time(1, 1000, 4)      # one job: the fast worker wins


# ================================================================== cuda kernels

def test_global_index_and_blocks(M):
    gb = M.gb
    assert gb.global_index(2, 4, 1) == 9
    assert gb.blocks_needed(10, 4) == 3 and gb.blocks_needed(8, 4) == 2 and gb.blocks_needed(1, 256) == 1
    assert gb.blocks_needed(1024 * 768, 256) == 3072


def test_vec_add_launch_covers_every_element_once(M):
    gb = M.gb
    a, b = [1.0, 2.0, 3.0, 4.0, 5.0], [10.0, 20.0, 30.0, 40.0, 50.0]
    c, who = gb.launch_vec_add(a, b, gb.blocks_needed(5, 2), 2)
    assert c == [11.0, 22.0, 33.0, 44.0, 55.0]
    assert who == [(0, 0), (0, 1), (1, 0), (1, 1), (2, 0)]           # block 2's thread 1 is idle
    c2, _ = gb.launch_vec_add(a, b, 2, 2)                            # too few blocks: element 4 missed
    assert c2[4] == 0.0


# ================================================================== gpu architecture

def test_warps_and_divergence(M):
    gb = M.gb
    assert gb.WARP == 32 and gb.warps_per_block(256) == 8 and gb.warps_per_block(100) == 4
    assert gb.warp_steps([True] * 32, 10, 10) == 10
    assert gb.warp_steps([False] * 32, 10, 10) == 10
    assert gb.warp_steps([True] * 31 + [False], 10, 10) == 20        # one odd thread doubles the time


def test_occupancy_from_registers(M):
    gb = M.gb
    assert gb.occupancy(256, 64) == 0.5                              # 4 blocks x 8 warps = 32 of 64
    assert gb.occupancy(256, 32) == 1.0                              # 8 blocks: all 64 warp slots
    assert gb.occupancy(256, 128) == 0.25


# ================================================================== memory hierarchy

def test_memory_levels_grow_outward(M):
    gb = M.gb
    sizes = [b for _, b in gb.memory_levels()]
    assert sizes == sorted(sizes) and sizes[0] == 262_144 and sizes[-1] == 80_000_000_000


def test_coalesced_vs_scattered(M):
    gb = M.gb
    assert gb.transactions(gb.warp_addresses(1)) == (4, 128, 1.0)
    assert gb.transactions(gb.warp_addresses(8)) == (32, 1024, 0.125)
    assert gb.transactions(gb.warp_addresses(2)) == (8, 256, 0.5)


# ================================================================== roofline

def test_roofline_numbers(M):
    gb = M.gb
    ridge = gb.ridge_point(gb.H100["bf16_dense_flops"], gb.H100["hbm_bytes_per_s"])
    assert round(ridge) == 295
    assert round(gb.matmul_intensity(*gb.GPT2_MLP)) == 384 and gb.matmul_intensity(*gb.GPT2_MLP) > ridge
    assert gb.layernorm_intensity() == 2.0
    assert gb.attainable(2.0, 989e12, 3.35e12) == 6.7e12              # memory-bound: 0.7% of peak
    assert gb.attainable(384, 989e12, 3.35e12) == 989e12             # compute-bound: at the flat roof
    assert gb.attainable(100, 1000, 1) == 100 and gb.attainable(2000, 1000, 1) == 1000


# ================================================================== tiled matmul

def test_tiling_cuts_reads_by_tile_size(M):
    gb = M.gb
    assert gb.naive_reads(4) == 128 and gb.tiled_reads(4, 2) == 64 and gb.tiled_reads(4, 4) == 32
    assert gb.tiled_reads(64, 16) * 16 == gb.naive_reads(64)


def test_tiled_matmul_is_exact_and_counts_loads(M):
    gb, torch = M.gb, M.torch
    A = [[float(i * 4 + j) for j in range(4)] for i in range(4)]
    B = [[float((i + j) % 3) for j in range(4)] for i in range(4)]
    want = (torch.tensor(A) @ torch.tensor(B)).tolist()
    for t in (1, 2, 4):
        C, loads = gb.tiled_matmul(A, B, t)
        assert C == want and loads == gb.tiled_reads(4, t)


# ================================================================== tensor cores

def test_mma_4x4x4(M):
    gb = M.gb
    I = [[1.0 if i == j else 0.0 for j in range(4)] for i in range(4)]
    A = [[float(i + j) for j in range(4)] for i in range(4)]
    ones = [[1.0] * 4 for _ in range(4)]
    D, fmas = gb.mma_4x4x4(A, I, ones)
    assert fmas == 64 and D == [[a + 1 for a in row] for row in A]
    assert gb.mma_count(8, 8, 8) == 8 and gb.mma_count(*gb.GPT2_MLP) == 256 * 192 * 768
    assert round(gb.peak_ratio(), 1) == 14.8


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
STEP = {"gpu-overview", "cuda-kernels", "gpu-architecture", "memory-hierarchy", "roofline",
        "tiled-matmul", "tensor-cores"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "gpu_basics.py"), encoding="utf-8") as f:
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
    assert seen == STEP


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 8 lines each, <= 6 code lines per id)."""
    with open(os.path.join(LEARN, "gpu_basics.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at, code = {}, {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
                body = [ln.strip() for ln in lines[open_at[m.group(2)] + 1:n]]
                code[m.group(2)] = code.get(m.group(2), 0) + sum(1 for ln in body if ln and not ln.startswith("#"))
            else:
                open_at[m.group(2)] = n
    assert all(v <= 6 for v in code.values()), code
