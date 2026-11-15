"""Tests for generalization.py (Phase 9, memorizing vs. generalizing): each function's key claim.

generalization.py does its maths in plain Python floats, so one run covers both backends;
`test_imports_under_minitorch` checks it also loads, and gives the same numbers, with minitorch
installed as `torch`, as in the app.

Run:  python -m pytest packs/ai/python/tests/test_generalization.py
"""

import importlib
import math
import os
import random
import re
import sys

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

import generalization as g  # noqa: E402


def test_imports_under_minitorch():
    saved = sys.modules.pop("generalization", None)
    try:
        with minitorch.as_torch():
            mod = importlib.import_module("generalization")
            assert [round(x, 3) for x in mod.bias_variance(3)] == [round(x, 3) for x in g.bias_variance(3)]
            assert round(mod.typical_test_error(20), 2) == 13.28
            assert mod.clock_add(30, 40, 47) == 23
    finally:
        sys.modules.pop("generalization", None)
        if saved is not None:
            sys.modules["generalization"] = saved


# ================================================================== least squares by hand

def test_solve_matches_a_known_system():
    x = g.solve([[2.0, 1.0], [1.0, 3.0]], [3.0, 5.0])
    assert all(abs(a - b) < 1e-12 for a, b in zip(x, [0.8, 1.4]))
    with pytest.raises(ValueError):
        g.solve([[1.0, 2.0], [2.0, 4.0]], [1.0, 2.0])


def test_fit_least_squares_both_sides_of_the_threshold():
    # p < n: the ordinary least-squares line through (0, 1), (1, 3), (2, 5) is exact: 1 + 2x
    c = g.fit_least_squares([[1.0, 0.0], [1.0, 1.0], [1.0, 2.0]], [1.0, 3.0, 5.0])
    assert all(abs(a - b) < 1e-9 for a, b in zip(c, [1.0, 2.0]))
    # p > n: one example, the smallest exact fit is along x
    w = g.fit_least_squares([[3.0, 4.0]], [5.0])
    assert all(abs(a - b) < 1e-12 for a, b in zip(w, [0.6, 0.8]))


def test_min_norm_is_smaller_than_other_exact_fits():
    rng = random.Random(3)
    Phi = [[rng.gauss(0, 1) for _ in range(6)] for _ in range(3)]
    y = [1.0, -2.0, 0.5]
    w = g.fit_least_squares(Phi, y)
    assert g.mean_squared(g.matvec(Phi, w), y) < 1e-20                  # fits exactly
    # add any direction the data can't see (orthogonal to every row): still exact, but bigger
    null = [rng.gauss(0, 1) for _ in range(6)]
    rows = []                                                            # Gram-Schmidt on the rows
    for row in Phi:
        r = list(row)
        for q in rows:
            d = sum(a * b for a, b in zip(r, q))
            r = [a - d * b for a, b in zip(r, q)]
        n = math.sqrt(sum(a * a for a in r))
        rows.append([a / n for a in r])
    for q in rows:
        d = sum(a * b for a, b in zip(null, q))
        null = [a - d * b for a, b in zip(null, q)]
    other = [a + b for a, b in zip(w, null)]
    assert g.mean_squared(g.matvec(Phi, other), y) < 1e-20
    assert sum(a * a for a in w) < sum(a * a for a in other)


# ================================================================== part 1: bias and variance

def test_decompose_worked_example_and_identity():
    b, v = g.decompose([0.6, 0.7, 0.5, 0.6], 1.0)
    assert abs(b - 0.16) < 1e-12 and abs(v - 0.005) < 1e-12
    b, v = g.decompose([1.4, 0.5, 1.3, 0.8], 1.0)
    assert abs(b) < 1e-12 and abs(v - 0.135) < 1e-12
    preds = [0.3, -1.2, 2.5, 0.0, 0.7]
    b, v = g.decompose(preds, 0.4)
    assert abs(b + v - sum((p - 0.4) ** 2 for p in preds) / len(preds)) < 1e-12


def test_bias_falls_and_variance_rises_with_degree():
    parts = [g.bias_variance(d) for d in range(10)]
    bias = [b for b, _ in parts]
    var = [v for _, v in parts]
    assert all(b2 >= b1 for b1, b2 in zip(var, var[1:]))              # variance only rises
    assert bias[0] > 0.4 and bias[3] < 0.01                            # a wave needs degree 3
    total = [b + v for b, v in parts]
    assert total.index(min(total)) == 3                                # the bottom of the U
    assert total[9] > 10 * total[3]                                    # interpolating 10 points: variance
    assert [round(x, 2) for d in (1, 3, 9) for x in g.bias_variance(d)] == [0.23, 0.02, 0.01, 0.03, 0.0, 0.6]


def test_degree_nine_passes_through_every_training_point():
    ys = g.noisy_labels(0)
    c = g.poly_fit(g.X_TRAIN, ys, 9)
    assert max(abs(g.poly_predict(c, x) - y) for x, y in zip(g.X_TRAIN, ys)) < 1e-6


def test_cross_validation_picks_near_the_true_best():
    picks = [g.cv_pick(s)[0] for s in range(5)]
    assert picks == [4, 3, 4, 3, 3]
    best, scores = g.cv_pick(1)
    assert best == 3 and len(scores) == 8
    # every point is held out exactly once
    assert sorted(i for f in range(5) for i in range(10) if i % 5 == f) == list(range(10))


# ================================================================== part 2: double descent

def test_double_descent_curve_matches_the_page():
    assert [round(g.typical_test_error(p), 3) for p in g.DD_WIDTHS] == g.DD_TEST
    i20, i14 = g.DD_WIDTHS.index(20), g.DD_WIDTHS.index(14)
    assert g.DD_TEST.index(max(g.DD_TEST)) == i20                      # peak at p = n
    assert min(g.DD_TEST[:i20]) == g.DD_TEST[i14]                      # classic sweet spot
    assert g.DD_TEST[-1] < g.DD_TEST[i14]                              # second descent goes lower
    right = g.DD_TEST[i20:]
    assert all(b <= a for a, b in zip(right, right[1:]))               # falls all the way down


def test_training_error_is_zero_from_the_threshold_on():
    assert g.width_errors(14)[0] > 0.01
    for p in (20, 40, 400):
        assert g.width_errors(p)[0] < 1e-9


def test_noise_free_peak_is_smaller():
    saved = g.DD_NOISE
    try:
        g.DD_NOISE = 0
        assert 1.0 < g.typical_test_error(20) < 13.0
    finally:
        g.DD_NOISE = saved


# ================================================================== part 3: grokking

def test_recorded_curves_are_consistent():
    s = g.GROK_STEPS
    for series in (g.GROK_TRAIN_ACC, g.GROK_VAL_ACC, g.GROK_TRAIN_ACC_NO_DECAY, g.GROK_VAL_ACC_NO_DECAY):
        assert len(series) == len(s) and all(0 <= a <= 1 for a in series)
    assert s[:6] == [0, 100, 200, 300, 400, 500] and s[-1] == 15000
    assert g.first_step_at(s, g.GROK_TRAIN_ACC) == 300
    assert g.first_step_at(s, g.GROK_VAL_ACC) == 8500
    assert g.first_step_at(s, g.GROK_VAL_ACC, 0.5) == 6000
    assert max(g.GROK_VAL_ACC[: s.index(3000) + 1]) < 1 / 47          # below guessing while memorizing
    assert g.first_step_at(s, g.GROK_TRAIN_ACC_NO_DECAY, 1.0) == 300
    assert max(g.GROK_VAL_ACC_NO_DECAY) < 0.02                          # never generalizes
    assert g.first_step_at([0, 1], [0.1, 0.2]) is None


def test_clock_add_is_modular_addition():
    for p in (7, 47):
        assert all(g.clock_add(a, b, p) == (a + b) % p for a in range(p) for b in range(p))
    assert all(g.clock_add(a, b, 47, k=5) == (a + b) % 47 for a in range(0, 47, 5) for b in range(47))
    scores = g.clock_scores(30, 40, 47)
    assert abs(scores[23] - 1.0) < 1e-12 and all(v < 1 - 1e-6 for c, v in enumerate(scores) if c != 23)


def test_clock_fails_when_k_shares_a_factor_with_p():
    assert g.clock_add(25, 0, 48, k=2) != 25                           # 1 and 25 share an angle


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")
TRAIL = {"bias-variance", "double-descent", "grokking"}


def test_markers_well_formed_and_short():
    ids = known_concept_ids()
    stack, seen, code = [], set(), {}
    with open(os.path.join(LEARN, "generalization.py"), encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if re.match(r"\s*#\s*</?concept:", line):
                m = MARKER.search(line)
                assert m and line.strip() == m.group(0), f"line {n}: {line!r}"
                closing, cid = m.group(1) == "/", m.group(2)
                assert cid in ids, f"line {n}: unknown concept id {cid!r}"
                if closing:
                    assert stack and stack[-1][0] == cid, f"line {n}: unbalanced close {cid}"
                    assert n - stack[-1][1] > 1, f"line {n}: empty region {cid}"
                    stack.pop()
                else:
                    assert not stack, f"line {n}: nested region {cid}"
                    stack.append((cid, n))
                    seen.add(cid)
            elif stack and line.strip() and not line.strip().startswith("#"):
                code[stack[-1][0]] = code.get(stack[-1][0], 0) + 1
    assert not stack, f"unclosed region(s): {stack}"
    assert seen == TRAIL
    assert all(n <= 6 for n in code.values()), code                    # the Run tab's excerpt limit
