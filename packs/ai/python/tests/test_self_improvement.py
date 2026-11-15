"""Tests for self_improvement.py (Phase 10, models improving models): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_self_improvement.py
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
    """Import self_improvement.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("self_improvement", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            si = importlib.import_module("self_improvement")
    finally:
        sys.modules.pop("self_improvement", None)
        if saved is not None:
            sys.modules["self_improvement"] = saved
    ns = SimpleNamespace(torch=lib, si=si, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== generation vs verification

def test_solving_takes_many_steps_checking_one(M):
    si = M.si
    assert si.find_factors(391) == (17, 23, 16)
    assert si.check_factors(391, 17, 23) == (True, 1)
    assert si.check_factors(391, 1, 391)[0] is False
    assert si.check_factors(391, 17, 22)[0] is False
    assert si.find_factors(13) == (1, 13, 2)          # a prime: no factor found


def test_perfect_checker_is_one_minus_all_wrong(M):
    si = M.si
    for n in [1, 4, 16]:
        assert abs(si.best_of_n_success(0.3, n) - (1 - 0.7 ** n)) < 1e-12
    assert round(si.best_of_n_success(0.3, 4), 2) == 0.76


def test_noisy_checker_caps_the_gain(M):
    si = M.si
    cap = si.checker_cap(0.3, 0.9, 0.1)
    assert abs(cap - 0.27 / 0.34) < 1e-12
    values = [si.best_of_n_success(0.3, n, 0.9, 0.1) for n in [1, 4, 16, 64, 500]]
    assert values == sorted(values) and abs(values[-1] - cap) < 1e-9
    assert round(values[1], 2) == 0.64 and si.best_of_n_success(0.3, 500) > 0.999


def test_no_gap_no_gain(M):
    si = M.si
    assert abs(si.checker_cap(0.3, 0.5, 0.5) - 0.3) < 1e-12
    assert abs(si.best_of_n_success(0.3, 200, 0.5, 0.5) - 0.3) < 1e-9


def test_simulation_matches_the_formula(M):
    si = M.si
    played = si.simulate_best_of_n(0.3, 4, 0.9, 0.1)
    assert abs(played - si.best_of_n_success(0.3, 4, 0.9, 0.1)) < 0.03
    assert played == si.simulate_best_of_n(0.3, 4, 0.9, 0.1)     # seeded


# ================================================================== synthetic data and collapse

def test_fit(M):
    si = M.si
    assert si.fit([1.0, 3.0]) == (2.0, 1.0)
    assert si.fit([5.0, 5.0]) == (5.0, 0.0)


def test_replacing_collapses_and_accumulating_does_not(M):
    si = M.si
    replace, keep = si.collapse(40), si.collapse(40, keep_real=True)
    assert len(replace) == 41 and replace[0] == keep[0]
    assert [round(replace[g], 2) for g in (0, 10, 20)] == [1.06, 0.81, 0.12]
    assert replace[40] < 0.02 and 0.9 < keep[40] < 1.1
    assert replace == si.collapse(40)                               # seeded
    for seed in range(5):                                           # not luck of one seed
        assert si.collapse(60, seed=seed)[-1] < 0.1
        assert si.collapse(60, keep_real=True, seed=seed)[-1] > 0.5


def test_expected_variance_and_tails(M):
    si = M.si
    assert abs(si.expected_variance(10) - 0.9 ** 10) < 1e-12
    assert round(si.tail_share(1.0), 4) == 0.0455
    spread = math.sqrt(si.expected_variance(10))
    assert si.tail_share(spread) < si.tail_share(1.0) / 50           # tails fall much faster than the spread


def test_torch_and_minitorch_agree():
    a, b = _load("torch").si, _load("minitorch").si
    assert a.collapse(30) == b.collapse(30)
    assert a.best_of_n_success(0.3, 7, 0.8, 0.2) == b.best_of_n_success(0.3, 7, 0.8, 0.2)


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "self_improvement.py"), encoding="utf-8") as f:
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
    assert found == {"generation-verification-gap", "synthetic-data"}
