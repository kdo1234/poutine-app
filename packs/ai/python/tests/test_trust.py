"""Tests for trust.py (the alignment problem, differential privacy, watermarking): each
function's key claim, under real PyTorch and under minitorch (the `M` fixture runs every test
twice; the module is plain Python, so both must agree).

Run:  python -m pytest packs/ai/python/tests/test_trust.py
"""

import contextlib
import importlib
import math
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
    """Import trust.py afresh with `torch` = real torch or minitorch installed."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("trust", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            tr = importlib.import_module("trust")
    finally:
        sys.modules.pop("trust", None)
        if saved is not None:
            sys.modules["trust"] = saved
    ns = SimpleNamespace(torch=lib, tr=tr, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== alignment

def test_both_goals_fit_training(M):
    tr = M.tr
    assert tr.fits_training() == {"go right": 1.0, "get the coin": 1.0}


def test_new_levels_tell_the_goals_apart(M):
    tr = M.tr
    assert tr.scoreboard() == [("go right", 1.0, 0.5), ("get the coin", 1.0, 1.0)]
    assert tr.outcome_grid() == [[1, 1, 1, 0, 0, 0, 1, 1, 1], [1] * 9]


def test_play_edges(M):
    tr = M.tr
    assert tr.play(tr.go_right, 0) == 0                    # coin behind it: never reached
    assert tr.play(tr.go_to_coin, 0) == 1
    assert tr.play(tr.go_right, 6, max_moves=2) == 0       # too few moves
    assert tr.play(tr.go_right, 6, max_moves=3) == 1
    # A training set with the coin on both sides does separate the goals.
    assert tr.fits_training([0, 6]) == {"go right": 0.5, "get the coin": 1.0}


# ================================================================== differential privacy

def test_clip_keeps_short_and_shrinks_long(M):
    tr = M.tr
    assert tr.clip([0.3, 0.4], 1.0) == [0.3, 0.4]
    assert [round(x, 9) for x in tr.clip([3.0, 4.0], 1.0)] == [0.6, 0.8]
    assert tr.clip([0.0, 0.0], 1.0) == [0.0, 0.0]          # edge: a zero gradient
    assert abs(tr.length(tr.clip([30.0, 40.0], 2.0)) - 2.0) < 1e-9


def test_one_person_can_push_at_most_C(M):
    tr = M.tr
    g = tr.toy_grads()
    assert tr.one_person_push(g, 3) == 5.0
    assert abs(tr.one_person_push(g, 3, 1.0) - 1.0) < 1e-9
    assert all(tr.one_person_push(g, i, 1.0) <= 1.0 + 1e-9 for i in range(4))


def test_dp_sgd_without_noise_is_the_clipped_average(M):
    tr = M.tr
    got = tr.dp_sgd_gradient(tr.toy_grads(), 1.0, 0.0, random.Random(0))
    assert [round(x, 9) for x in got] == [0.375, 0.55]


def test_dp_sgd_noise_size(M):
    tr = M.tr
    rng = random.Random(3)
    draws = [tr.dp_sgd_gradient([[0.0, 0.0]] * 4, 1.0, 2.0, rng)[0] for _ in range(4000)]
    std = math.sqrt(sum(d * d for d in draws) / len(draws))
    assert abs(std - 0.5) < 0.03                            # sigma * C / B = 2 * 1 / 4


def test_noise_vs_signal_grows(M):
    rows = M.tr.noise_vs_signal([0.0, 0.5, 1.0, 2.0])
    assert rows[0] == (0.0, 0.0)
    errs = [e for _, e in rows]
    assert all(a < b for a, b in zip(errs, errs[1:]))


def test_memorized_rate(M):
    assert M.tr.memorized_rate([1, 1, 5, 3]) == 0.5
    assert M.tr.memorized_rate([1, 2]) == 0.0


# ================================================================== watermarking

def test_green_list_is_seeded_and_the_right_size(M):
    tr = M.tr
    a = tr.green_list(3)
    assert len(a) == 5 and a == tr.green_list(3)
    assert len({frozenset(tr.green_list(p)) for p in range(10)}) > 1   # the split moves with the previous token
    assert tr.green_list(3) != tr.green_list(3, key=7)
    assert len(tr.green_list(0, gamma=0.2)) == 2


def test_delta_moves_probability_to_green(M):
    tr = M.tr
    green = tr.green_list(2)
    p0, p4 = tr.watermarked_probs(2, 0.0), tr.watermarked_probs(2, 4.0)
    assert abs(sum(p4) - 1.0) < 1e-9
    assert sum(p4[i] for i in green) > sum(p0[i] for i in green)


def test_z_score(M):
    tr = M.tr
    assert tr.z_score(18, 36) == 0.0
    assert tr.z_score(30, 36) == 4.0
    assert abs(tr.z_score(35, 36) - 17 / 3) < 1e-12


def test_detect_on_the_page_numbers(M):
    tr = M.tr
    marked, plain = tr.generate(36, 4.0), tr.generate(36, 0.0)
    assert tr.count_green(marked) == (35, 36) and tr.detect(marked)[1]
    assert tr.count_green(plain) == (19, 36) and not tr.detect(plain)[1]
    para = tr.paraphrase(marked)
    assert tr.count_green(para) == (26, 36) and not tr.detect(para)[1]
    assert tr.count_green([0]) == (0, 0)                     # edge: nothing to score


def test_detect_needs_the_key(M):
    tr = M.tr
    marked = tr.generate(36, 4.0)
    assert tr.detect(marked, key=7)[0] < 4.0                 # a wrong key sees chance-level green


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
TRAIL = {"alignment-problem", "differential-privacy", "watermarking"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "trust.py"), encoding="utf-8") as f:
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
    assert seen == TRAIL


def test_marker_regions_are_short():
    """At most 6 lines of real code per concept id, summed over its regions (the Run tab limit)."""
    with open(os.path.join(LEARN, "trust.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    inside, counts = None, {}
    for line in lines:
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            inside = None if m.group(1) else m.group(2)
        elif inside and line.strip() and not line.strip().startswith("#"):
            counts[inside] = counts.get(inside, 0) + 1
    assert counts and all(n <= 6 for n in counts.values()), counts
