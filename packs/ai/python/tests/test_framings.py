"""Tests for framings.py (Phase 10, step 55: framings and critiques): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_framings.py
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
    """Import framings.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("framings", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            fr = importlib.import_module("framings")
    finally:
        sys.modules.pop("framings", None)
        if saved is not None:
            sys.modules["framings"] = saved
    ns = SimpleNamespace(torch=lib, fr=fr, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== software 2.0

def test_examples_come_from_the_hand_written_rule(M):
    fr = M.fr
    assert [round(y, 1) for y in fr.EXAMPLES_F] == [28.4, 30.2, 32.0, 33.8, 35.6]
    assert fr.to_fahrenheit(100) == 212 and fr.to_fahrenheit(-40) == -40


def test_first_step_by_hand(M):
    w, b = M.fr.fit_line(M.fr.EXAMPLES_C, M.fr.EXAMPLES_F, 1)
    assert abs(w - 0.72) < 1e-9 and abs(b - 6.4) < 1e-9


def test_gradient_descent_finds_the_hand_written_rule(M):
    fr = M.fr
    w, b = fr.fit_line(fr.EXAMPLES_C, fr.EXAMPLES_F, 200)
    assert abs(w - 1.8) < 1e-9 and abs(b - 32) < 1e-9
    program = fr.learned_program(fr.EXAMPLES_C, fr.EXAMPLES_F)
    for c in (-40, 0, 37, 100):
        assert abs(program(c) - fr.to_fahrenheit(c)) < 1e-6, "it generalises beyond -2..2"


def test_more_steps_get_closer(M):
    fr = M.fr
    gaps = [abs(fr.learned_program(fr.EXAMPLES_C, fr.EXAMPLES_F, s)(100) - 212) for s in (1, 5, 10, 20, 50)]
    assert all(b < a for a, b in zip(gaps, gaps[1:]))


def test_a_bad_example_is_a_bug_in_the_program(M):
    fr = M.fr
    bad = fr.with_bad_example(fr.EXAMPLES_F)
    assert round(bad[4], 1) == 45.6 and bad[:4] == fr.EXAMPLES_F[:4]
    w, b = fr.fit_line(fr.EXAMPLES_C, bad, 200)
    assert abs(w - 3.8) < 1e-6 and abs(b - 34) < 1e-6
    assert abs(fr.learned_program(fr.EXAMPLES_C, bad)(100) - 414) < 1e-4


# ================================================================== stochastic parrots

def test_bigram_counts(M):
    fr = M.fr
    counts = fr.bigram_counts(fr.CORPUS.split())
    assert counts["the"] == {"cat": 3, "mat": 1, "dog": 2, "rug": 1, "fish": 1}
    assert counts["sat"] == {"on": 2} and "." in counts["cat"]
    assert fr.bigram_counts([]) == {} and fr.bigram_counts(["one"]) == {}


def test_next_word_probs_sum_to_one(M):
    fr = M.fr
    counts = fr.bigram_counts(fr.CORPUS.split())
    p = fr.next_word_probs(counts, "the")
    assert p["cat"] == 0.375 and p["dog"] == 0.25 and abs(sum(p.values()) - 1) < 1e-12
    assert fr.next_word_probs(counts, "zebra") == {}


def test_the_parrot_only_remembers_the_last_word(M):
    fr = M.fr
    counts = fr.bigram_counts(fr.CORPUS.split())
    after_sat_on = fr.next_word_probs(counts, "the cat sat on the".split()[-1])
    after_chased = fr.next_word_probs(counts, "the dog chased the".split()[-1])
    assert after_sat_on == after_chased


def test_babble_is_fluent_but_new(M):
    fr = M.fr
    counts = fr.bigram_counts(fr.CORPUS.split())
    seen = fr.corpus_sentences()
    assert seen[0] == "the cat sat on the mat ." and len(seen) == 4
    assert fr.babble(counts, seed=16) == "the cat ate the mat ."
    assert fr.babble(counts, seed=5) == "the dog chased the fish ."
    sentences = [fr.babble(counts, seed=s) for s in range(20)]
    assert all(fr.all_pairs_seen(s, counts) for s in sentences)
    assert sum(s not in seen for s in sentences) >= 15, "mostly sentences it never saw"
    assert all(len(s.split()) <= 12 for s in sentences)


# ================================================================== moravec's paradox

def test_milestones(M):
    fr = M.fr
    hard = [y for _, kind, y in fr.MILESTONES if kind == fr.HARD_FOR_PEOPLE]
    easy = [y for _, kind, y in fr.MILESTONES if kind == fr.EASY_FOR_TODDLERS]
    assert hard == [1961, 1997] and easy == [2015, None]
    assert max(hard) < min(y for y in easy if y is not None)


def test_solved_by(M):
    fr = M.fr
    assert fr.solved_by(fr.MILESTONES, 1960) == []
    assert fr.solved_by(fr.MILESTONES, 1961) == ["integrate freshman calculus problems"]
    assert len(fr.solved_by(fr.MILESTONES, 2000)) == 2 and len(fr.solved_by(fr.MILESTONES, 2026)) == 3


def test_years_apart(M):
    fr = M.fr
    assert fr.years_apart(fr.MILESTONES, "integrate freshman calculus problems", "name the object in a photo") == 54
    assert fr.years_apart(fr.MILESTONES, "beat the world chess champion", "name the object in a photo") == 18


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "framings.py"), encoding="utf-8") as f:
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
    assert found == {"software-2", "stochastic-parrots", "moravec-paradox"}
