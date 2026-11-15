"""Tests for training_stability.py (models course step 45: gradient-clipping, batch-norm; step 52:
loss-spikes). The module is plain Python, so the `M` fixture imports it under real PyTorch and under
minitorch and both must agree exactly.

Run:  python -m pytest packs/ai/python/tests/test_training_stability.py
"""

import contextlib
import importlib
import math
import os
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}
PAGES = {"gradient-clipping", "batch-norm", "loss-spikes"}
MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")


def _load(backend):
    """Import training_stability.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("training_stability", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            st = importlib.import_module("training_stability")
    finally:
        sys.modules.pop("training_stability", None)
        if saved is not None:
            sys.modules["training_stability"] = saved
    ns = SimpleNamespace(torch=lib, st=st, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== gradient clipping

def test_global_norm_and_clip_by_hand(M):
    st = M.st
    assert st.global_norm([[3.0], [4.0]]) == 5.0 and st.global_norm([[3.0, 0.0], [4.0]]) == 5.0
    clipped, total = st.clip_global_norm([[3.0], [4.0]], 1.0)
    assert total == 5.0 and [round(t[0], 6) for t in clipped] == [0.6, 0.8]
    assert abs(st.global_norm(clipped) - 1.0) < 1e-6
    assert st.clip_global_norm([[0.3], [0.4]], 1.0)[0] == [[0.3], [0.4]]         # under the limit
    assert st.clip_global_norm([[0.0], [0.0]], 1.0)[0] == [[0.0], [0.0]]         # zero gradient


def test_clip_by_norm_keeps_direction_by_value_bends_it(M):
    st = M.st
    grads = [[3.0, -1.0], [4.0]]
    before = st.direction(grads)
    after = st.direction(st.clip_global_norm(grads, 0.5)[0])
    assert all(abs(a - b) < 1e-9 for a, b in zip(before, after))
    bent = st.direction(st.clip_by_value(grads, 1.0))
    assert max(abs(a - b) for a, b in zip(before, bent)) > 0.1
    assert st.clip_by_value([[3.0, -5.0, 0.2]], 1.0) == [[1.0, -1.0, 0.2]]


def test_clip_matches_clip_grad_norm_(M):
    torch = M.torch
    for g1, g2, max_norm in [([3.0], [4.0, 0.0], 1.0), ([0.3], [0.4, 0.0], 1.0), ([30.0], [0.0, 40.0], 2.0)]:
        w1, w2 = torch.nn.Parameter(torch.zeros(1)), torch.nn.Parameter(torch.zeros(2))
        w1.grad, w2.grad = torch.tensor(g1), torch.tensor(g2)
        total = torch.nn.utils.clip_grad_norm_([w1, w2], max_norm)
        mine, mine_total = M.st.clip_global_norm([g1, g2], max_norm)
        assert abs(total.item() - mine_total) < 1e-4
        got = w1.grad.tolist() + w2.grad.tolist()
        assert all(abs(a - b) < 1e-5 for a, b in zip(got, mine[0] + mine[1]))


def test_reference_training_uses_max_norm_one():
    import gpt2_reference as ref
    assert ref.TrainConfig().grad_clip == 1.0


# ================================================================== batch norm vs layer norm

X = [[1.0, 2.0, 3.0], [3.0, 6.0, 9.0]]


def _r(T):
    return [[round(v, 2) + 0.0 for v in row] for row in T]


def test_axes_by_hand(M):
    st = M.st
    assert _r(st.layer_norm(X)) == [[-1.22, 0.0, 1.22], [-1.22, 0.0, 1.22]]
    assert _r(st.batch_norm(X)) == [[-1.0, -1.0, -1.0], [1.0, 1.0, 1.0]]
    assert st.column_stats(X) == [(2.0, 1.0), (4.0, 4.0), (6.0, 9.0)]
    assert _r(st.batch_norm(X[:1])) == [[0.0, 0.0, 0.0]]                        # a batch of one


def test_batch_norm_mixes_examples_layer_norm_does_not(M):
    st = M.st
    Y = [X[0], [0.0, 0.0, 30.0]]
    assert st.layer_norm(Y)[0] == st.layer_norm(X)[0]
    assert _r(st.batch_norm(Y))[0] == [1.0, 1.0, -1.0]


def test_against_torch_norm_layers():
    """Real torch: BatchNorm1d in training mode and LayerNorm, both without the learned scale and shift."""
    import torch
    st = _load("torch").st
    data = [[0.5, -1.0, 2.0, 4.0], [1.5, 3.0, -2.0, 0.0], [2.0, 0.0, 1.0, 1.0]]
    x = torch.tensor(data)
    bn = torch.nn.BatchNorm1d(4, affine=False)
    ln = torch.nn.LayerNorm(4, elementwise_affine=False)
    bn.train()
    got_bn, got_ln = bn(x).tolist(), ln(x).tolist()
    for got, mine in ((got_bn, st.batch_norm(data)), (got_ln, st.layer_norm(data))):
        assert all(abs(a - b) < 1e-5 for ra, rb in zip(got, mine) for a, b in zip(ra, rb))
    with pytest.raises(ValueError):
        bn(x[:1])                                    # torch refuses batch norm training on one example


def test_running_statistics(M):
    st = M.st
    running = [(0.0, 1.0)] * 3
    running = st.update_running(running, X)
    assert [(round(m, 6), round(v, 6)) for m, v in running] == [(0.2, 1.0), (0.4, 1.3), (0.6, 1.8)]
    out = st.batch_norm_eval(X[:1], [(2.0, 1.0), (4.0, 4.0), (6.0, 9.0)])
    assert _r(out) == [[-1.0, -1.0, -1.0]]                                      # one example, no zeros


# ================================================================== loss spikes

def test_adam_update_by_hand(M):
    st = M.st
    step, m, v = st.adam_update(1.0, 0.001, 0.000001)
    assert abs(m - 0.1009) < 1e-12 and abs(v - 0.001000999) < 1e-12
    assert round(step, 2) == 3.19


def test_burst_after_calm(M):
    st = M.st
    slow = st.calm_then_burst(b2=0.999)
    fast = st.calm_then_burst(b2=0.95)
    assert abs(slow[0] - 1) < 1e-4 and abs(fast[0] - 1) < 1e-4
    assert round(max(slow), 2) == 6.57 and slow.index(max(slow)) == 12
    assert all(a < b for a, b in zip(slow[:12], slow[1:13]))                    # climbs for 12 steps
    assert round(fast[1], 2) == 0.45 and max(fast[1:]) < 1.1
    # Steady big gradients from the start: Adam's step is 1 learning rate, not 6.6.
    assert abs(st.calm_then_burst(calm=1.0, burst=1.0)[-1] - 1) < 1e-6


def test_burst_matches_torch_adam_long_after_start():
    """Real torch.optim.Adam, bias correction nearly 1 after 20000 calm steps, then a burst."""
    import torch
    p = torch.nn.Parameter(torch.tensor([0.0], dtype=torch.float64))
    opt = torch.optim.Adam([p], lr=1.0, betas=(0.9, 0.999), eps=1e-8)
    for _ in range(20000):
        opt.zero_grad(); p.grad = torch.tensor([0.001], dtype=torch.float64); opt.step()
    moves = []
    for _ in range(13):
        before = p.item()
        p.grad = torch.tensor([1.0], dtype=torch.float64); opt.step()
        moves.append(before - p.item())
    mine = _load("torch").st.calm_then_burst(burst_steps=12)[1:]
    assert all(abs(a - b) < 1e-3 * b for a, b in zip(moves, mine))


def test_restart_plan(M):
    assert M.st.restart_plan(5000) == (4900, 4900, 5200)
    assert M.st.restart_plan(5000, back=100, skip=500) == (4900, 4900, 5400)


# ================================================================== markers

def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "training_stability.py"), encoding="utf-8") as f:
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
    """The Run tab shows at most 6 code lines per id (gradient-clipping also has 1 in gpt2_reference.py)."""
    with open(os.path.join(LEARN, "training_stability.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    counts, open_id = {}, None
    for line in lines:
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            open_id = None if m.group(1) else m.group(2)
        elif open_id and line.strip() and not line.strip().startswith("#"):
            counts[open_id] = counts.get(open_id, 0) + 1
    assert counts["gradient-clipping"] <= 5 and counts["batch-norm"] <= 6 and counts["loss-spikes"] <= 6
