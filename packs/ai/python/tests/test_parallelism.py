"""Tests for parallelism.py (hardware course, steps 108-111): each function's key claim, with the
module imported under real PyTorch and under minitorch (the `M` fixture runs every test twice;
the module itself is plain Python, so both must agree exactly).

Run:  python -m pytest packs/ai/python/tests/test_parallelism.py
"""

import contextlib
import importlib
import os
import random
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}
PAGES = {"data-parallelism", "sharded-training", "model-parallelism", "tpu", "trainium", "ai-compilers"}


def _load(backend):
    """Import parallelism.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("parallelism", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            par = importlib.import_module("parallelism")
    finally:
        sys.modules.pop("parallelism", None)
        if saved is not None:
            sys.modules["parallelism"] = saved
    ns = SimpleNamespace(torch=lib, par=par, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


BATCH = [(1, 2), (2, 4), (3, 6), (4, 8)]          # y = 2x; the toy model is y = w * x


# ================================================================== data parallelism

def test_grad_by_hand(M):
    # w = 1: errors -1, -2, -3, -4; 2 * error * x = -2, -8, -18, -32; mean -15.
    assert M.par.grad_mse(1.0, BATCH) == -15.0
    assert M.par.grad_mse(1.0, BATCH[:2]) == -5.0 and M.par.grad_mse(1.0, BATCH[2:]) == -25.0


@pytest.mark.parametrize("n", [1, 2, 4])
def test_data_parallel_equals_one_big_batch(M, n):
    par = M.par
    grads = par.data_parallel_grad(1.0, BATCH, n)
    assert len(grads) == n and all(g == par.grad_mse(1.0, BATCH) for g in grads)


def test_accumulation_equals_one_big_batch(M):
    par = M.par
    for n in (1, 2, 4):
        assert par.accumulate_grad(0.5, BATCH, n) == pytest.approx(par.grad_mse(0.5, BATCH))


def test_copies_stay_identical_and_learn(M):
    par = M.par
    copies = par.train_data_parallel(1.0, BATCH, 2, lr=0.02, steps=5)
    assert copies[0] == copies[1]
    assert abs(copies[0] - 2) < abs(1.0 - 2)                     # moved toward the true w = 2


def test_uneven_split_is_refused(M):
    with pytest.raises(ValueError):
        M.par.split_batch(BATCH, 3)


def test_all_reduce_mean(M):
    assert M.par.all_reduce_mean([-5.0, -25.0]) == [-15.0, -15.0]


# ================================================================== sharded training

def test_zero_bytes(M):
    par = M.par
    assert par.zero_bytes_per_param(0, 8) == 16
    assert par.zero_bytes_per_param(1, 8) == 2 + 2 + 12 / 8
    assert par.zero_bytes_per_param(2, 8) == 2 + (2 + 12) / 8
    assert par.zero_bytes_per_param(3, 8) == 16 / 8
    assert all(par.zero_bytes_per_param(s, 1) == 16 for s in range(4))   # one GPU: nothing to split


def test_7b_on_8_gpus(M):
    gb = [round(M.par.gb_per_gpu(7e9, s, 8), 2) for s in range(4)]
    assert gb == [112.0, 38.5, 26.25, 14.0]


def test_stages_never_use_more_memory(M):
    par = M.par
    for n in (2, 4, 64):
        b = [par.zero_bytes_per_param(s, n) for s in range(4)]
        assert b == sorted(b, reverse=True) and b[0] > b[3]


def test_shard_gather_scatter(M):
    par = M.par
    params = [1, 2, 3, 4, 5, 6]
    pieces = par.shard(params, 3)
    assert pieces == [[1, 2], [3, 4], [5, 6]]
    assert par.all_gather(pieces) == [params] * 3
    grads = [[1, 1, 1, 1], [2, 2, 2, 2]]                            # two GPUs' full gradients
    assert par.reduce_scatter(grads, 2) == [[3, 3], [3, 3]]


# ================================================================== model parallelism

X, A, B = [[1, 2]], [[1, 0, 1, -1], [0, 1, 1, 0]], [[1, 0], [0, 1], [1, 1], [1, 0]]


def test_tensor_parallel_matches_one_gpu(M):
    par = M.par
    assert par.mlp(X, A, B) == [[4, 5]]
    assert par.tensor_parallel_mlp(X, A, B, 2) == [[4, 5]]
    assert par.tensor_parallel_mlp(X, A, B, 4) == [[4, 5]]


def test_tensor_parallel_random(M):
    par = M.par
    rng = random.Random(0)
    x = [[rng.randint(-3, 3) for _ in range(4)] for _ in range(3)]
    a = [[rng.randint(-3, 3) for _ in range(8)] for _ in range(4)]
    b = [[rng.randint(-3, 3) for _ in range(5)] for _ in range(8)]
    for n in (1, 2, 4, 8):
        assert par.tensor_parallel_mlp(x, a, b, n) == par.mlp(x, a, b)


def test_splitting_rows_first_needs_the_whole_hidden(M):
    # The wrong split (A by rows) gives partial pre-activations; ReLU of a partial sum is not the
    # partial of the ReLU, so the pieces no longer add up: why Megatron splits A by columns.
    par = M.par
    x, a, b = [[1, -1]], [[1], [2]], [[1]]                         # relu(1 - 2) = 0
    wrong = par.all_reduce_sum([par.matmul(par.relu(par.matmul([[xi]], [ai])), b) for xi, ai in zip(x[0], a)])
    assert par.mlp(x, a, b) == [[0]] and wrong != [[0]]


def test_pipeline_schedule_and_bubble(M):
    par = M.par
    grid = par.pipeline_schedule(4, 4)
    assert grid[0] == [1, 2, 3, 4, 0, 0, 0] and grid[3] == [0, 0, 0, 1, 2, 3, 4]
    assert par.bubble_fraction(4, 4) == pytest.approx(3 / 7)
    assert par.bubble_fraction(4, 16) == pytest.approx(3 / 19)
    assert par.bubble_fraction(1, 5) == 0                           # one stage: nobody waits


def test_expert_routing(M):
    par = M.par
    assert par.expert_gpu(5, 2) == 2
    assert par.all_to_all_counts([0, 1, 5, 7, 7, 2], 2, 4) == [2, 1, 1, 2]


# ================================================================== TPU

def _matmul(a, b):
    return [[sum(a[i][t] * b[t][j] for t in range(len(b))) for j in range(len(b[0]))] for i in range(len(a))]


def test_systolic_3x3(M):
    par = M.par
    X3 = [[1, 2, 3], [4, 5, 6], [7, 8, 9]]
    W3 = [[1, 0, 2], [0, 1, 0], [1, 1, 1]]
    C, ticks = par.systolic_matmul(X3, W3)
    assert C == _matmul(X3, W3) and ticks == 7 == par.systolic_ticks(3, 3, 3)


@pytest.mark.parametrize("m,k,n", [(1, 1, 1), (2, 3, 4), (5, 2, 3), (4, 4, 1)])
def test_systolic_any_shape(M, m, k, n):
    par = M.par
    rng = random.Random(m * 100 + k * 10 + n)
    X_ = [[rng.randint(-4, 4) for _ in range(k)] for _ in range(m)]
    W_ = [[rng.randint(-4, 4) for _ in range(n)] for _ in range(k)]
    C, ticks = par.systolic_matmul(X_, W_)
    assert C == _matmul(X_, W_) and ticks == m + k + n - 2


def test_ready_ticks_and_busy_cells(M):
    par = M.par
    assert [[par.ready_tick(m, n, 3) for n in range(3)] for m in range(3)] == [[3, 4, 5], [4, 5, 6], [5, 6, 7]]
    log = []
    par.systolic_matmul([[1, 1, 1]] * 3, [[1, 1, 1]] * 3, log=log)
    assert [b for _, b in log] == [1, 3, 6, 7, 6, 3, 1]              # fills, then drains; never all 9


# ================================================================== Trainium

def test_engine_overlap(M):
    par = M.par
    assert par.total_ticks(8, 4) == 11 and par.total_ticks(8, 4, overlap=False) == 32
    tl = par.engine_timeline(2)
    assert (1, "DMA in", 1) in tl and (2, "DMA in", 2) in tl and (2, "Tensor", 1) in tl
    grid = par.timeline_grid(4)
    assert grid[0] == [1, 2, 3, 4, 0, 0, 0] and grid[3] == [0, 0, 0, 1, 2, 3, 4]
    for tick in range(7):                                         # one tile per engine per tick
        tiles = [row[tick] for row in grid if row[tick]]
        assert len(tiles) == len(set(tiles))


# ================================================================== AI compilers

def test_trace_records_the_graph(M):
    par = M.par
    g = par.trace(par.mlp_up, "x", "w", "b")
    assert g.nodes == [("matmul", ["x", "w"], "v0"), ("add", ["v0", "b"], "v1"), ("gelu", ["v1"], "v2")]


def test_fuse_and_trips(M):
    par = M.par
    assert par.fuse(["matmul", "add", "gelu"]) == [["matmul"], ["add", "gelu"]]
    assert par.fuse(["add", "mul", "matmul", "gelu", "matmul"]) == [["add", "mul"], ["matmul"], ["gelu"], ["matmul"]]
    assert par.fuse([]) == []
    assert par.memory_trips([["matmul"], ["add"], ["gelu"]]) == 5
    assert par.memory_trips(par.fuse(["matmul", "add", "gelu"])) == 3


def test_branching_on_a_traced_value_breaks(M):
    par = M.par

    def f(x):
        if x > 0:
            return gelu(x)
        return x

    gelu = par.gelu
    with pytest.raises(TypeError, match="graph break"):
        par.trace(f, "x")


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "parallelism.py"), encoding="utf-8") as f:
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
    with open(os.path.join(LEARN, "parallelism.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
