"""Tests for oversight.py (scalable oversight, weak-to-strong generalization): each
function's key claim, under real PyTorch and under minitorch (the `M` fixture runs every test
twice; the module is plain Python, so both must agree).

Run:  python -m pytest packs/ai/python/tests/test_oversight.py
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
    """Import oversight.py afresh with `torch` = real torch or minitorch installed."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("oversight", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            ov = importlib.import_module("oversight")
    finally:
        sys.modules.pop("oversight", None)
        if saved is not None:
            sys.modules["oversight"] = saved
    ns = SimpleNamespace(torch=lib, ov=ov, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== scalable oversight

def test_running_totals(M):
    ov = M.ov
    assert ov.running_totals(ov.NUMBERS) == [0, 17, 42, 50, 80, 92, 101, 122, 136]
    assert ov.running_totals(ov.NUMBERS, slip_at=5, slip=10)[4:] == [80, 102, 111, 132, 146]
    assert ov.running_totals([]) == [0]


def test_debate_finds_the_slip(M):
    ov = M.ov
    h = ov.running_totals(ov.NUMBERS)
    for slip_at in range(1, 9):
        liar = ov.running_totals(ov.NUMBERS, slip_at=slip_at, slip=10)
        asked, step, honest_wins = ov.debate(ov.NUMBERS, h, liar)
        assert step == slip_at and honest_wins
        assert len(asked) == 3                     # log2(8) rounds


def test_debate_on_the_page_numbers(M):
    ov = M.ov
    h, l = ov.running_totals(ov.NUMBERS), ov.running_totals(ov.NUMBERS, slip_at=5, slip=10)
    assert ov.transcript(ov.NUMBERS, h, l) == [(4, 80, 80, True), (6, 101, 111, False), (5, 92, 102, False)]
    assert ov.debate(ov.NUMBERS, h, l) == ([4, 6, 5], 5, True)


def test_any_wrong_chain_breaks_where_the_judge_looks(M):
    ov = M.ov
    h = ov.running_totals(ov.NUMBERS)
    liar = [0, 17, 52, 60, 80, 92, 101, 127, 141]  # wrong, right again, wrong
    _, step, honest_wins = ov.debate(ov.NUMBERS, h, liar)
    assert h[step - 1] == liar[step - 1] and h[step] != liar[step] and honest_wins
    assert liar[step - 1] + ov.NUMBERS[step - 1] != liar[step]   # the liar's own chain breaks there


def test_judge_alone_and_rounds(M):
    ov = M.ov
    assert ov.judge_alone_catch(8) == 0.125 and ov.judge_alone_catch(8, 4) == 0.5
    assert ov.judge_alone_catch(4, 10) == 1.0
    assert [ov.rounds_needed(n) for n in (1, 2, 8, 9, 1024)] == [0, 1, 3, 4, 10]


# ================================================================== weak-to-strong

def test_weak_teacher_accuracy(M):
    ov = M.ov
    assert ov.accuracy(ov.weak_label) == 0.7
    assert ov.accuracy(lambda x: ov.weak_label(x, ())) == 1.0
    assert ov.weak_label(0.15) == 1 and ov.weak_label(0.75) == 0 and ov.weak_label(0.35) == 0


def test_student_beats_teacher(M):
    ov = M.ov
    weak, cut, w2s, ceil_cut, ceil, gap = ov.experiment()
    assert (weak, cut, w2s, ceil_cut, ceil) == (0.7, 0.4, 0.9, 0.5, 1.0)
    assert w2s > weak and abs(gap - 2 / 3) < 1e-9


def test_copyable_vs_scattered_errors(M):
    ov = M.ov
    assert abs(ov.experiment((4,))[5]) < 1e-9          # a rule-like error is copied: PGR 0
    assert abs(ov.experiment((1, 7))[5] - 1.0) < 1e-9  # scattered errors are fixed: PGR 1
    assert ov.experiment(())[5] is None                # no gap to recover


def test_pgr(M):
    ov = M.ov
    assert abs(ov.pgr(0.6, 0.75, 0.9) - 0.5) < 1e-9
    assert ov.pgr(0.6, 0.6, 0.9) == 0.0 and abs(ov.pgr(0.6, 0.9, 0.9) - 1.0) < 1e-9
    assert ov.pgr(0.6, 0.5, 0.9) < 0                   # worse than the teacher


def test_fit_student_ties_and_disagreements(M):
    ov = M.ov
    labels = [ov.weak_label(x) for x in ov.TRAIN_X]
    assert [ov.disagreements(b, ov.TRAIN_X, labels) for b in (0.35, 0.4, 0.45, 0.5)] == [5, 4, 5, 6]
    assert ov.fit_student([], xs=[]) == 0.0           # edge: nothing to fit, the first cut


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
TRAIL = {"scalable-oversight", "weak-to-strong"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "oversight.py"), encoding="utf-8") as f:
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
    with open(os.path.join(LEARN, "oversight.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    inside, counts = None, {}
    for line in lines:
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            inside = None if m.group(1) else m.group(2)
        elif inside and line.strip() and not line.strip().startswith("#"):
            counts[inside] = counts.get(inside, 0) + 1
    assert counts and all(n <= 6 for n in counts.values()), counts
