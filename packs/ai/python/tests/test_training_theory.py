"""Tests for training_theory.py (Phase 10, the shape of training): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_training_theory.py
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
    """Import training_theory.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("training_theory", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            tt = importlib.import_module("training_theory")
    finally:
        sys.modules.pop("training_theory", None)
        if saved is not None:
            sys.modules["training_theory"] = saved
    ns = SimpleNamespace(torch=lib, tt=tt, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== Hessian eigenvalues

def test_eigenvectors_are_only_stretched(M):
    tt = M.tt
    assert tt.matvec(tt.H_EXAMPLE, tt.SHARP_DIR) == [10.0, 10.0]
    assert tt.matvec(tt.H_EXAMPLE, tt.FLAT_DIR) == [1.0, -1.0]


def test_hvp_matches_H_times_v_from_gradients_alone(M):
    tt = M.tt
    for w in ([0.0, 0.0], [0.3, -0.2], [2.0, 1.0]):
        for v in ([1.0, 0.0], [0.0, 1.0], [0.6, -0.8]):
            got, want = tt.hvp(tt.quadratic_loss, w, v), tt.matvec(tt.H_EXAMPLE, v)
            assert all(abs(a - b) < 1e-3 for a, b in zip(got, want))


def test_power_iteration_finds_lambda_max_and_its_direction(M):
    tt = M.tt
    est, v = tt.top_eigenvalue(tt.quadratic_loss, [0.3, -0.2], rounds=10)
    assert abs(est[0] - 5.5) < 1e-3 and abs(est[-1] - 10) < 1e-3
    assert all(b >= a - 1e-4 for a, b in zip(est, est[1:]))       # estimates only climb
    assert abs(abs(v[0]) - 2 ** -0.5) < 1e-3 and abs(v[0] - v[1]) < 1e-3


def test_learning_rate_limit_is_two_over_lambda_max(M):
    tt = M.tt
    assert tt.max_stable_lr(10) == 0.2
    assert tt.gd_run([1.0, 0.0], 0.199, 300)[-1] < 0.5
    assert tt.gd_run([1.0, 0.0], 0.201, 300)[-1] > 1.0
    assert tt.step_factor(0.15, 10) == -0.5 and tt.step_factor(0.25, 10) == -1.5


# ================================================================== loss landscapes

def test_sharp_basin_punishes_a_nudge_fifty_times_more(M):
    tt = M.tt
    assert abs(tt.worst_nearby(-1.0, 0.2) - 1.0) < 1e-9
    assert abs(tt.worst_nearby(2.0, 0.2) - 0.02) < 1e-9
    assert tt.two_basins(-1.0) == 0 == tt.two_basins(2.0)


def test_big_learning_rate_cannot_settle_in_the_sharp_basin(M):
    tt = M.tt
    assert tt.which_basin(tt.descend(-0.9, 0.039)) == "sharp"
    assert tt.which_basin(tt.descend(-0.9, 0.041)) == "flat"
    assert abs(tt.descend(-0.9, 0.05) - 2.0) < 1e-3


def test_sam_step_pushes_harder_in_the_sharp_basin(M):
    tt = M.tt
    extra_sharp = (-0.9 - 0.01 * tt.basin_slope(-0.9)) - tt.sam_step(-0.9, 0.01, 0.2)
    extra_flat = (2.1 - 0.01 * tt.basin_slope(2.1)) - tt.sam_step(2.1, 0.01, 0.2)
    assert abs(extra_sharp - 0.01 * 0.2 * 50) < 1e-9 and abs(extra_flat - 0.01 * 0.2 * 1) < 1e-9


def test_landscape_is_plottable_on_both_backends(M):
    xs, ys = M.tt.landscape(-1.75, 3.5, 43)
    assert len(xs) == len(ys) == 43 and min(ys) == 0.0


# ================================================================== catastrophic forgetting

def test_training_on_b_alone_forgets_a(M):
    tt = M.tt
    w_a, w_b, a_loss = tt.sequential("plain")
    assert [round(x, 4) for x in w_a] == [1.0, 1.0, 0.0]
    assert [round(x, 4) for x in w_b] == [-0.5, 1.0, -1.5]
    assert a_loss[0] > 0 and abs(a_loss[-1] - 2.25) < 1e-6


def test_replay_and_ewc_keep_both_tasks(M):
    tt = M.tt
    _, w_r, r_loss = tt.sequential("replay")
    _, w_e, e_loss = tt.sequential("ewc")
    assert [round(x, 4) for x in w_r] == [0.0, 2.0, -2.0] and r_loss[-1] < 1e-9
    assert [round(x, 4) for x in w_e] == [1.0, 1.0, -3.0] and e_loss[-1] < 1e-9
    assert tt.task_loss(w_r, tt.TASK_B) < 1e-9 and tt.task_loss(w_e, tt.TASK_B) < 1e-9
    assert max(r_loss) < 0.5 and max(e_loss) < 0.5                # never forgets much on the way


def test_fisher_marks_the_free_weight(M):
    assert M.tt.fisher(M.tt.TASK_A) == [1.0, 1.0, 0.0]


# ================================================================== pruning

def test_wanda_beats_magnitude_on_the_example(M):
    tt = M.tt
    assert [round(x, 4) for x in tt.input_sizes(tt.BATCH).tolist()] == [2.0, 16.0, 2.0, 2.0]
    mag, wanda = tt.magnitude_mask(tt.ROW, 2), tt.wanda_mask(tt.ROW, tt.BATCH, 2)
    assert mag.tolist() == [1.0, 0.0, 1.0, 0.0] and wanda.tolist() == [1.0, 1.0, 0.0, 0.0]
    assert abs(tt.output_error(tt.ROW, mag, tt.BATCH) - 2.92) < 1e-4
    assert abs(tt.output_error(tt.ROW, wanda, tt.BATCH) - 1.0) < 1e-4


def test_equal_inputs_make_wanda_plain_magnitude(M):
    tt = M.tt
    even = [[x / 8 if j == 1 else x for j, x in enumerate(r)] for r in tt.BATCH]
    for keep in (1, 2, 3):
        assert tt.wanda_mask(tt.ROW, even, keep).tolist() == tt.magnitude_mask(tt.ROW, keep).tolist()


def test_two_four_pattern(M):
    tt, torch = M.tt, M.torch
    assert tt.is_2_4(torch.tensor([1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0]))
    assert not tt.is_2_4(torch.tensor([1.0, 1.0, 1.0, 0.0]))


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "training_theory.py"), encoding="utf-8") as f:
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
    assert found == {"hessian-eigenvalues", "loss-landscapes", "catastrophic-forgetting", "pruning"}
