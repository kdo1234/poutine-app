"""Tests for grading.py (BLEU and ROUGE, LLM-as-judge, arena ratings):
each function's key claim, under real PyTorch and under minitorch (the `M` fixture runs every
test twice; the module is plain Python, so both must agree).

Run:  python -m pytest packs/ai/python/tests/test_grading.py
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
    """Import grading.py afresh with `torch` = real torch or minitorch installed."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("grading", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            gr = importlib.import_module("grading")
    finally:
        sys.modules.pop("grading", None)
        if saved is not None:
            sys.modules["grading"] = saved
    ns = SimpleNamespace(torch=lib, gr=gr, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== BLEU and ROUGE

def test_words_and_ngrams(M):
    gr = M.gr
    assert gr.words("The cat, sat!") == ["the", "cat", "sat"]
    assert gr.ngrams("the cat the cat", 2) == [("the", "cat"), ("cat", "the"), ("the", "cat")]
    assert gr.ngrams("the cat", 3) == []


def test_clipping_stops_word_repeats(M):
    gr = M.gr
    # Papineni et al.'s example: "the" seven times. Unclipped precision would be 7/7.
    assert gr.clipped_precision("the the the the the the the", ["the cat is on the mat"], 1) == 2 / 7
    assert gr.clipped_precision("", ["the cat"], 1) == 0.0                      # edge: empty candidate


def test_overlap_rewards_the_wrong_answer(M):
    gr = M.gr
    rows = {label: (b, r1, r2, ok) for label, b, r1, r2, ok in gr.metric_table()}
    b, r1, r2, ok = rows["right, reworded"]
    assert ok and abs(b - 0.2 ** 0.5) < 1e-12 and r1 == 0.5 and r2 == 0.4
    b, r1, r2, ok = rows["wrong, same words"]
    assert not ok and abs(b - 0.8 ** 0.5) < 1e-12 and r1 == 1.0 and r2 == 0.8
    assert rows["wrong, same words"][0] > rows["right, reworded"][0]           # the metric's failure


def test_brevity_penalty(M):
    gr = M.gr
    assert gr.brevity_penalty(6, 6) == 1.0 and gr.brevity_penalty(9, 6) == 1.0
    assert abs(gr.brevity_penalty(2, 6) - gr.math.exp(-2)) < 1e-12
    assert gr.brevity_penalty(0, 6) == 0.0
    # "the cat": both precisions are 1, yet BLEU is only exp(-2).
    assert gr.clipped_precision("the cat", [gr.toy_reference()], 2) == 1.0
    assert abs(gr.bleu("the cat", [gr.toy_reference()]) - gr.math.exp(-2)) < 1e-12


def test_a_second_reference_helps_the_paraphrase(M):
    gr = M.gr
    ref = gr.toy_reference()
    one = gr.bleu("a kitten rested on the mat", [ref])
    two = gr.bleu("a kitten rested on the mat", [ref, "a kitten rested on a rug"])
    assert two > one
    assert gr.bleu("dogs bark", [ref]) == 0.0                                    # no shared words
    assert gr.rouge_n("anything", "", 1) == 0.0


# ================================================================== LLM-as-judge

def test_position_bias_and_swap_check(M):
    gr = M.gr
    raw, swap, human = gr.judge_report()
    assert raw == ["A", "A", "A", "B"] and human == ["A", "B", "A", "B"]
    assert swap == ["A", "tie", "A", "B"]
    assert gr.agreement(raw, human) == (0.75, 4)
    assert gr.agreement(swap, human) == (1.0, 3)
    assert gr.first_shown_win_rate(gr.toy_pairs()) == 0.625
    assert gr.first_shown_win_rate(gr.toy_pairs(), position_bias=0.0, length_bias=0.0) == 0.5
    assert gr.agreement(["tie"], ["A"]) == (0.0, 0)                            # edge: nothing decided


def test_unbiased_judge_matches_humans(M):
    gr = M.gr
    raw, swap, human = gr.judge_report(position_bias=0.0)
    assert raw == human and swap == human


def test_length_bias_lets_padding_win(M):
    gr = M.gr
    short, padded = ("On the mat.", 9), ("Well, after much thought, I really believe it sat on the dog.", 5)
    assert gr.swapped_verdict(short, padded, position_bias=0.0) == "A"
    assert gr.swapped_verdict(short, padded, position_bias=0.0, length_bias=0.5) == "B"
    # Single-answer grading has no order, so no position bias.
    assert gr.judge_score(*short) == 9 and gr.judge_score(*padded, 0.5) == 5 + 0.5 * 12


# ================================================================== arena ratings

def test_elo_update(M):
    gr = M.gr
    assert gr.elo_update(1000, 1000) == (1016.0, 984.0)
    assert abs(gr.elo_expected(1400, 1000) - 10 / 11) < 1e-12                  # 400 points: 10 to 1
    w, l = gr.elo_update(1400, 1000)
    assert abs(w - (1400 + 32 / 11)) < 1e-9 and abs(l - (1000 - 32 / 11)) < 1e-9  # expected win: small move
    w, l = gr.elo_update(1000, 1400)
    assert abs(w - (1000 + 320 / 11)) < 1e-9                                   # upset: big move


def test_elo_depends_on_order_bradley_terry_does_not(M):
    gr = M.gr
    models = ["A", "B", "C"]
    grouped, mixed = gr.toy_votes(), gr.interleaved_votes()
    assert sorted(grouped) == sorted(mixed) and len(grouped) == 11
    e1, e2 = gr.elo_ratings(grouped, models), gr.elo_ratings(mixed, models)
    assert round(e1["A"]) == 1044 and round(e2["A"]) == 1056
    assert abs(sum(e1.values()) - 3000) < 1e-9                                 # Elo only moves points around
    b1, b2 = gr.bradley_terry(grouped, models), gr.bradley_terry(mixed, models)
    for m in models:
        assert abs(b1[m] - b2[m]) < 1e-9
    assert abs(b1["A"] - (1000 + 400 * gr.math.log10(2))) < 1e-6
    assert abs(b1["B"] - 1000) < 1e-6 and abs(b1["C"] - (1000 - 400 * gr.math.log10(2))) < 1e-6
    assert abs(gr.elo_expected(b1["A"], b1["B"]) - 2 / 3) < 1e-6               # strengths 4 : 2


def test_rating_range(M):
    gr = M.gr
    models = ["A", "B", "C"]
    rng = gr.rating_range(gr.toy_votes(), models, n=100, seed=0)
    fit = gr.bradley_terry(gr.toy_votes(), models)
    for m in models:
        low, high = rng[m]
        assert low < fit[m] < high and high - low > 100                        # 11 votes: a wide range
    assert rng == gr.rating_range(gr.toy_votes(), models, n=100, seed=0)       # seeded: repeatable


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
TRAIL = {"text-metrics", "llm-as-judge", "arena-ratings"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "grading.py"), encoding="utf-8") as f:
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
    """The Run tab shows at most 6 code lines per concept, over all its regions."""
    with open(os.path.join(LEARN, "grading.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    inside, count = None, {}
    for line in lines:
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            inside = None if m.group(1) else m.group(2)
        elif inside and line.strip() and not line.strip().startswith("#"):
            count[inside] = count.get(inside, 0) + 1
    assert count and all(v <= 6 for v in count.values()), count
