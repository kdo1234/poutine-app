"""Tests for classic_ml.py (Phase 10, step 60, the classic toolkit): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_classic_ml.py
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


def _load(backend):
    """Import classic_ml.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("classic_ml", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            cm = importlib.import_module("classic_ml")
    finally:
        sys.modules.pop("classic_ml", None)
        if saved is not None:
            sys.modules["classic_ml"] = saved
    ns = SimpleNamespace(torch=lib, cm=cm, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== perceptron

def test_perceptron_converges_on_and_and_or(M):
    cm = M.cm
    for data in (cm.AND, cm.OR):
        w, b, hist, _ = cm.perceptron(data)
        assert hist[-1] == 0
        assert [cm.predict(w, b, x) for x, _ in data] == [y for _, y in data]
    w, b, hist, _ = cm.perceptron(cm.AND)
    assert (w, b) == ([3, 2], -4) and hist == [2, 3, 3, 2, 2, 3, 2, 1, 0]


def test_perceptron_cycles_on_xor(M):
    cm = M.cm
    w, b, hist, states = cm.perceptron(cm.XOR, epochs=50)
    assert hist == [4] * 50 and cm.first_repeat(states) == (0, 1)
    assert [cm.predict(w, b, x) for x, _ in cm.XOR] != [y for _, y in cm.XOR]


def test_hidden_layer_solves_xor(M):
    cm = M.cm
    assert [cm.xor_net(x) for x, _ in cm.XOR] == [0, 1, 1, 0]


def test_first_repeat(M):
    assert M.cm.first_repeat([1, 2, 3]) is None and M.cm.first_repeat([1, 2, 1]) == (0, 2)


# ================================================================== logistic regression

def test_logistic_fit_matches_the_textbook(M):
    cm = M.cm
    w, b = cm.fit_logistic(cm.HOURS, cm.PASSED)
    assert abs(w - 1.5046) < 1e-3 and abs(b + 4.0777) < 1e-3
    assert abs(math.exp(w) - 4.50) < 0.01


def test_logistic_loss_is_convex_one_minimum(M):
    cm = M.cm
    a = cm.fit_logistic(cm.HOURS, cm.PASSED)
    for start in [(5.0, 0.0), (-3.0, 4.0)]:
        w, b = cm.fit_logistic(cm.HOURS, cm.PASSED, w=start[0], b=start[1], steps=6000)
        assert abs(w - a[0]) < 1e-4 and abs(b - a[1]) < 1e-4
    assert cm.log_loss(*a, cm.HOURS, cm.PASSED) < cm.log_loss(a[0] + 0.1, a[1], cm.HOURS, cm.PASSED)


def test_probabilities_sum_to_positives_at_the_minimum(M):
    cm = M.cm
    w, b = cm.fit_logistic(cm.HOURS, cm.PASSED)
    assert abs(sum(cm.sigmoid(w * x + b) for x in cm.HOURS) - sum(cm.PASSED)) < 1e-6


def test_separable_data_needs_decay(M):
    cm = M.cm
    xs, ys = [1, 2, 3, 4, 5, 6], [0, 0, 0, 1, 1, 1]
    free = [cm.fit_logistic(xs, ys, steps=s)[0] for s in (1000, 10000)]
    held = [cm.fit_logistic(xs, ys, steps=s, decay=0.05)[0] for s in (1000, 10000)]
    assert free[1] > free[0] + 3
    assert abs(held[1] - held[0]) < 0.05 and held[1] < free[1]


def test_odds_and_log_odds(M):
    cm = M.cm
    assert cm.odds(0.75) == 3.0 and abs(cm.log_odds(cm.sigmoid(1.3)) - 1.3) < 1e-12


# ================================================================== gradient-boosted trees

def test_fit_stump_finds_the_big_jump(M):
    cm = M.cm
    assert cm.fit_stump(cm.X, [y - 5 for y in cm.Y]) == (4.5, -3.0, 3.0)
    assert cm.fit_stump([1, 2, 3], [0, 0, 9]) == (2.5, 0.0, 9.0)


def test_boosting_lowers_training_error_every_round(M):
    cm = M.cm
    _, errors = cm.boost(cm.X, cm.Y, rounds=10)
    assert errors[:3] == [9.5, 2.75, 1.0625]
    assert all(b < a for a, b in zip(errors, errors[1:]))


def test_boosting_overfits_held_out_points(M):
    cm = M.cm
    rows = cm.train_test_errors((1, 5, 20, 100))
    train = [t for _, t, _ in rows]
    held = [v for _, _, v in rows]
    assert all(b < a for a, b in zip(train, train[1:]))
    assert held.index(min(held)) == 1 and held[-1] > held[1] + 0.05


# ================================================================== k-means

def test_kmeans_worked_example(M):
    cm = M.cm
    cents, labels, trace = cm.kmeans([(1,), (2,), (3,), (10,), (11,), (12,)], [(1,), (2,)])
    assert cents == [(2.0,), (11.0,)] and labels == [0, 0, 0, 1, 1, 1]
    assert [round(t, 2) for t in trace[:4]] == [246, 89.2, 41.68, 4.0]


def test_kmeans_inertia_never_rises(M):
    cm = M.cm
    pts = cm.blobs()
    for seed in range(10):
        _, _, trace = cm.kmeans(pts, cm.random_init(pts, 3, seed))
        assert all(b <= a + 1e-9 for a, b in zip(trace, trace[1:]))


def test_kmeans_plus_plus_avoids_local_minima(M):
    cm = M.cm
    pts = cm.blobs()
    rand, plus = cm.restarts(pts), cm.restarts(pts, plus_plus=True)
    assert sum(r > 500 for r in rand) == 4
    assert max(plus) - min(plus) < 1e-6 and abs(min(rand) - min(plus)) < 1e-6


def test_elbow_at_three(M):
    cm = M.cm
    curve = [i for _, i in cm.elbow(cm.blobs())]
    drops = [a - b for a, b in zip(curve, curve[1:])]
    assert all(d > 0 for d in drops) and drops[1] > 5 * drops[2]


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "classic_ml.py"), encoding="utf-8") as f:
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
    assert found == {"perceptron", "logistic-regression", "gradient-boosted-trees", "k-means"}
