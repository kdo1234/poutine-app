"""Tests for low_rank.py (SVD and low rank; model merging): each function's key claim, under real
PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_low_rank.py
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


def _load(backend):
    """Import low_rank.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("low_rank", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            lr = importlib.import_module("low_rank")
    finally:
        sys.modules.pop("low_rank", None)
        if saved is not None:
            sys.modules["low_rank"] = saved
    ns = SimpleNamespace(torch=lib, lr=lr, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


def close(a, b, tol=1e-4):
    return all(abs(x - y) < tol for x, y in zip(a, b))


# ================================================================== svd

def test_example_has_two_pieces_10_and_2(M):
    torch, lr = M.torch, M.lr
    W = torch.tensor(lr.W_EXAMPLE)
    (s1, u1, v1), (s2, u2, v2) = lr.pieces(W, 2)
    assert abs(s1 - 10.0) < 1e-4 and abs(s2 - 2.0) < 1e-4
    assert close([abs(x) for x in u1.view(-1).tolist()], [0.5] * 4)
    assert close([abs(x) for x in v2.view(-1).tolist()], [0.5] * 4)
    assert abs(float((u1 * u2).sum())) < 1e-4 and abs(float((v1 * v2).sum())) < 1e-4   # at right angles
    assert abs(lr.size(u1) - 1) < 1e-5 and abs(lr.size(v1) - 1) < 1e-5


def test_rank1_copy_and_leftover(M):
    torch, lr = M.torch, M.lr
    W = torch.tensor(lr.W_EXAMPLE)
    one = lr.low_rank(W, 1)
    assert close(sum(one.tolist(), []), [2.5] * 16)
    assert close(sum((W - one).tolist(), []), [0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5] * 2)
    assert abs(lr.size(W - one) - 2.0) < 1e-4                 # = the dropped sigma
    assert lr.size(W - lr.low_rank(W, 2)) < 1e-4              # rank 2 rebuilds W exactly
    assert abs(lr.size(W) ** 2 - 104) < 1e-3 and abs(lr.kept_share([10, 2], 1) - 100 / 104) < 1e-12


def test_top_r_beats_other_rank1_copies(M):
    """Eckart-Young on the example: no other rank-1 matrix is closer than the top piece."""
    torch, lr = M.torch, M.lr
    W = torch.tensor(lr.W_EXAMPLE)
    best = lr.size(W - lr.low_rank(W, 1))
    rng = random.Random(3)
    for _ in range(50):
        u = torch.tensor([[rng.uniform(-3, 3)] for _ in range(4)])
        v = torch.tensor([[rng.uniform(-3, 3)] for _ in range(4)])
        assert lr.size(W - u @ v.T) >= best - 1e-4


def test_random_matrix_error_is_dropped_sigmas(M):
    torch, lr = M.torch, M.lr
    rng = random.Random(0)
    W = torch.tensor([[rng.uniform(-1, 1) for _ in range(5)] for _ in range(6)])   # (6, 5)
    sig = [s for s, _, _ in lr.pieces(W, 5, steps=200)]
    assert all(a >= b - 1e-5 for a, b in zip(sig, sig[1:]))
    for r in range(1, 5):
        err = lr.size(W - lr.low_rank(W, r, steps=200))
        assert abs(err - sum(s * s for s in sig[r:]) ** 0.5) < 1e-3


def test_matches_real_svd():
    import torch as real
    lr = _load("torch").lr
    rng = random.Random(1)
    W = real.tensor([[rng.uniform(-1, 1) for _ in range(4)] for _ in range(4)])
    ours = [s for s, _, _ in lr.pieces(W, 4, steps=300)]
    assert close(ours, real.linalg.svdvals(W).tolist(), 1e-3)


def test_numbers_needed():
    lr = _load("torch").lr
    assert lr.numbers_needed(4, 1) == (16, 8)
    assert lr.numbers_needed(1000, 10) == (1_000_000, 20_000)
    assert lr.numbers_needed(4096, 8) == (16_777_216, 65_536)   # LoRA's page, same count


# ================================================================== model merging

def test_task_vectors_soup_and_arithmetic(M):
    torch, lr = M.torch, M.lr
    base, m, c = torch.tensor(lr.BASE), torch.tensor(lr.MATH), torch.tensor(lr.CODE)
    tm, tc = lr.task_vector(m, base), lr.task_vector(c, base)
    assert tm.tolist() == [0.5, 0.0, 1.0, 0.0] and tc.tolist() == [0.0, -1.0, 0.0, 0.5]
    assert lr.soup([m, c]).tolist() == [1.25, 1.5, 0.5, -0.75]
    assert lr.soup([m, c]).tolist() == lr.merge(base, [tm, tc], 0.5).tolist()   # soup = half of each
    assert lr.merge(base, [tm, tc]).tolist() == [1.5, 1.0, 1.0, -0.5]
    assert lr.merge(base, [tm], -1.0).tolist() == [0.5, 2.0, -1.0, -1.0]
    assert lr.merge(base, [tm]).tolist() == m.tolist() and lr.merge(base, []).tolist() == base.tolist()


def test_ties_merge(M):
    lr = M.lr
    a, b, c = [0.5, 0.0, 1.0, 0.0], [0.0, -1.0, 0.0, 0.5], [-0.4, 0.1, 0.8, 0.0]
    assert close(lr.ties_merge([a, b, c]), [0.5, -1.0, 0.9, 0.5])     # -0.4 outvoted, 0.1 trimmed
    assert close(lr.ties_merge([[2.0, 0.1], [-1.0, 0.2]], keep=0.5), [2.0, 0.0])


def test_merging_nets_without_a_shared_start_breaks(M):
    lr = M.lr
    assert lr.net(lr.SWAP_A) == -1.0 and lr.net(lr.SWAP_B) == -1.0            # same function
    for x in ([1.0, 3.0], [2.0, 0.5], [0.0, 1.0]):
        assert lr.net(lr.SWAP_A, x) == lr.net(lr.SWAP_B, x)
    assert lr.net(lr.average_nets(lr.SWAP_A, lr.SWAP_B)) == 2.0               # the average is not


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "low_rank.py"), encoding="utf-8") as f:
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
                found.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert found == {"svd", "model-merging"}
