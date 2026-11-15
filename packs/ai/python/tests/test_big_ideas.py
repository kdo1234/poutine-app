"""Tests for big_ideas.py (Phase 10, why scale wins): each function's key claim, under real
PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_big_ideas.py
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
    """Import big_ideas.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("big_ideas", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            bi = importlib.import_module("big_ideas")
    finally:
        sys.modules.pop("big_ideas", None)
        if saved is not None:
            sys.modules["big_ideas"] = saved
    ns = SimpleNamespace(torch=lib, bi=bi, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== universal approximation

def test_relu_fit_weights_are_slope_changes(M):
    knots, weights, bias = M.bi.relu_fit(M.bi.square, 2)
    assert knots.tolist() == [0.0, 0.5] and weights.tolist() == [0.5, 1.0] and bias == 0.0


def test_relu_net_passes_through_the_dots(M):
    torch, bi = M.torch, M.bi
    fit = bi.relu_fit(bi.square, 4)
    dots = torch.tensor([0.0, 0.25, 0.5, 0.75, 1.0])
    for got, x in zip(bi.relu_net(dots, *fit).tolist(), dots.tolist()):
        assert abs(got - x * x) < 1e-6


def test_doubling_width_quarters_the_gap_on_x_squared(M):
    bi = M.bi
    gaps = [bi.max_error(bi.square, w) for w in (1, 2, 4, 8, 16)]
    for w, gap in zip((1, 2, 4, 8, 16), gaps):
        assert abs(gap - 1 / (4 * w * w)) < 1e-5
    assert all(b < a for a, b in zip(gaps, gaps[1:]))


def test_relu_fit_works_on_other_curves(M):
    bi = M.bi
    wiggly = lambda x: math.sin(6 * x)
    gaps = [bi.max_error(wiggly, w) for w in (2, 4, 8, 16, 32)]
    assert all(b < a for a, b in zip(gaps, gaps[1:])) and gaps[-1] < 0.01
    kink = lambda x: abs(x - 0.5)
    assert bi.max_error(kink, 2) < 1e-6                     # a knot sits on the kink: exact
    assert abs(bi.max_error(kink, 3) - 1 / 6) < 1e-5        # no knot there: off by 1/6
    assert abs(bi.max_error(lambda x: 3 * x - 1, 1, lo=-1.0, hi=2.0)) < 1e-5


# ================================================================== bitter lesson

def test_circle_rule_is_fixed_and_the_learner_improves(M):
    bi = M.bi
    assert bi.accuracy(bi.circle_rule) == 0.885
    accs = [bi.learner_accuracy(n) for n in (10, 30, 100, 300, 1000, 3000)]
    assert accs == [0.6375, 0.77, 0.8725, 0.9325, 0.9525, 0.9725]
    assert accs[2] < bi.accuracy(bi.circle_rule) < accs[3]   # the crossover


def test_nearest_rule_is_right_on_its_own_examples(M):
    bi = M.bi
    examples = bi.random_points(50, seed=7)
    rule = bi.nearest_rule(examples)
    assert bi.accuracy(rule, examples) == 1.0


def test_years_for(M):
    bi = M.bi
    assert bi.years_for(4) == 4.0 and bi.years_for(1024) == 20.0 and bi.years_for(1) == 0.0
    assert abs(bi.years_for(8, doubling_years=1.5) - 4.5) < 1e-12


# ================================================================== emergent abilities

def test_exact_match_is_p_to_the_k(M):
    bi = M.bi
    assert bi.exact_match(0.9, 1) == 0.9 and bi.exact_match(1.0, 50) == 1.0
    assert abs(bi.exact_match(0.9, 10) - 0.3486784401) < 1e-9
    assert abs(bi.exact_match(bi.per_token_needed(0.5, 10), 10) - 0.5) < 1e-12


def test_per_token_is_smooth_and_exact_match_jumps(M):
    bi = M.bi
    table = bi.emergence_table()
    ps = [p for _, p, _ in table]
    ems = [em for _, _, em in table]
    steps = [b - a for a, b in zip(ps, ps[1:])]
    assert all(abs(s - 0.1) < 1e-9 for s in steps)          # per token: the same step each time
    jumps = [b - a for a, b in zip(ems, ems[1:])]
    assert all(b > 2 * a for a, b in zip(jumps, jumps[1:]))  # exact match: each step much bigger
    assert bi.per_token_accuracy(1e20) == 1.0                # capped


# ================================================================== lottery ticket

def test_magnitude_mask_keeps_the_largest_by_size(M):
    torch, bi = M.torch, M.bi
    trained = torch.tensor(bi.TRAINED)
    assert bi.magnitude_mask(trained, 0.5).tolist() == [1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 0.0]
    assert bi.magnitude_mask(trained, 0.125).tolist() == [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0]
    assert bi.magnitude_mask(trained, 1.0).tolist() == [1.0] * 8


def test_winning_ticket_rewinds_to_init(M):
    torch, bi = M.torch, M.bi
    init, trained = torch.tensor(bi.INIT), torch.tensor(bi.TRAINED)
    ticket, mask = bi.winning_ticket(init, trained, 0.5)
    for t, i, m in zip(ticket.tolist(), bi.INIT, mask.tolist()):
        assert abs(t - (i if m else 0.0)) < 1e-6
    fresh = bi.random_reinit(mask)
    assert all(v == 0.0 for v, m in zip(fresh.tolist(), mask.tolist()) if not m)
    assert fresh.tolist() != ticket.tolist()
    assert fresh.tolist() == bi.random_reinit(mask).tolist()   # seeded: the same every run


def test_fraction_left(M):
    bi = M.bi
    assert bi.fraction_left(0) == 1.0 and abs(bi.fraction_left(3) - 0.512) < 1e-12
    assert round(bi.fraction_left(7), 2) == 0.21 and round(bi.fraction_left(15), 3) == 0.035


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "big_ideas.py"), encoding="utf-8") as f:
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
    assert found == {"universal-approximation", "bitter-lesson", "emergent-abilities", "lottery-ticket"}
