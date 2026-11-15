"""Tests for measuring.py (Goodhart's law, benchmark contamination, process vs outcome rewards):
each function's key claim, under real PyTorch and under minitorch (the `M` fixture runs every
test twice; the module is plain Python, so both must agree).

Run:  python -m pytest packs/ai/python/tests/test_measuring.py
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
    """Import measuring.py afresh with `torch` = real torch or minitorch installed."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("measuring", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            ms = importlib.import_module("measuring")
    finally:
        sys.modules.pop("measuring", None)
        if saved is not None:
            sys.modules["measuring"] = saved
    ns = SimpleNamespace(torch=lib, ms=ms, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== Goodhart's law

def test_proxy_keeps_rising_while_gold_peaks_then_falls(M):
    ms = M.ms
    curve = ms.overoptimization_curve([0, 1, 2, 3, 4])
    proxy = [p for _, p, _ in curve]
    gold = [g for _, _, g in curve]
    assert proxy == [0, 1, 2, 3, 4]
    assert gold == [0, 0.75, 1.0, 0.75, 0]
    assert all(a < b for a, b in zip(proxy, proxy[1:]))              # the proxy never stops rising
    assert gold.index(max(gold)) == 2                                   # gold peaks at a / (2 b)
    assert ms.gold_reward(6) < 0                                        # far enough out, worse than start


def test_kl_leash_stops_the_drift(M):
    ms = M.ms
    ds = [0, 1, 2, 3, 4]
    assert ms.leashed_drift(0.0, ds) == 4                  # no leash: drift as far as allowed
    assert ms.leashed_drift(0.125, ds) == 4
    assert ms.leashed_drift(0.25, ds) == 2                 # the leash that matches the gold peak
    assert ms.leashed_drift(0.5, ds) == 1
    assert ms.leashed_drift(100.0, ds) == 0                # never leave the SFT model
    assert ms.leashed_drift(0.25, [3, 1]) == 3             # tie: the first


def test_flawed_reward_model_prefers_the_worst_reply(M):
    ms = M.ms
    replies = ms.toy_replies()
    rewards = [ms.length_praise_reward(t, c) for t, _, c in replies]
    quality = [q for _, q, _ in replies]
    assert [round(r, 2) for r in rewards] == [0.05, 0.35, 1.1, 1.5]
    assert rewards.index(max(rewards)) == quality.index(min(quality))   # hacked: babble wins
    assert quality.index(max(quality)) == 1


# ================================================================== contamination

def test_words_and_ngrams(M):
    ms = M.ms
    assert ms.words("The cat, sat!") == ["the", "cat", "sat"]
    assert ms.ngrams("the cat sat on", 2) == {("the", "cat"), ("cat", "sat"), ("sat", "on")}
    assert ms.ngrams("the cat", 3) == set()                             # shorter than n


def test_ngram_overlap_on_the_toy_items(M):
    ms = M.ms
    train = ms.toy_training_text()
    got = {label: ms.ngram_overlap(item, train) for label, item in ms.toy_test_items()}
    assert got == {"copied": 1.0, "reworded": 0.5, "fresh": 0.0}
    runs = ms.seen_runs("Complete this line: the cat sat on the", train)
    assert [s for _, s in runs] == [0, 0, 0, 1, 1, 1]
    assert ms.ngram_overlap("the cat", train, 3) == 0.0                 # edge: no n-grams at all
    # Longer runs are stricter: of the reworded item's 4 five-word runs, only "the cat sat on the" matches.
    assert ms.ngram_overlap("Complete this line: the cat sat on the", train, 5) == 0.25
    assert ms.ngram_overlap("Complete this line: the cat sat on the", train, 6) == 0.0


def test_thirteen_gram_rule_needs_a_long_copy(M):
    ms = M.ms
    long_train = " ".join(f"w{i}" for i in range(30))
    copy = " ".join(f"w{i}" for i in range(5, 18))                      # exactly 13 shared words
    assert ms.is_dirty(copy, long_train)
    assert not ms.is_dirty(" ".join(f"w{i}" for i in range(5, 17)), long_train)   # 12 words: too short
    for _, item in ms.toy_test_items():
        assert not ms.is_dirty(item, ms.toy_training_text())           # short items slip past 13-grams


def test_canary_filter_keeps_unmarked_leaks(M):
    ms = M.ms
    crawl = ms.toy_crawl()
    kept = ms.drop_canaries(crawl)
    assert len(crawl) == 3 and len(kept) == 2
    assert all(ms.CANARY not in doc for doc in kept)
    # The quiz page carried no canary, so the leaked question survives the filter.
    copied = ms.toy_test_items()[0][1]
    assert max(ms.ngram_overlap(copied, doc) for doc in kept) == 1.0


def test_score_gap(M):
    old, new, gap = M.ms.score_gap([1] * 8 + [0] * 2, [1] * 5 + [0] * 5)
    assert old == 0.8 and new == 0.5 and abs(gap - 0.3) < 1e-12
    assert M.ms.score_gap([1, 0], [1, 0])[2] == 0.0


# ================================================================== process vs outcome

def test_outcome_reward_ignores_the_steps(M):
    ms = M.ms
    sols = ms.toy_solutions()
    assert [ms.outcome_reward(a, 156) for _, _, a, _ in sols] == [1.0, 0.0, 1.0]
    assert sols[0][1] != sols[2][1]                          # different working, same reward


def test_process_score_is_the_product(M):
    ms = M.ms
    scores = [round(ms.process_score(p), 3) for _, _, _, p in ms.toy_solutions()]
    assert scores == [0.81, 0.081, 0.045]
    assert ms.process_score([]) == 1.0                       # no steps: nothing wrong yet
    assert ms.process_score([0.9, 0.0, 1.0]) == 0.0          # one surely-wrong step sinks it
    assert ms.process_score([0.97] * 40) < ms.process_score([0.7] * 3)   # the product favours short


def test_best_of_n(M):
    ms = M.ms
    sols = ms.toy_solutions()
    assert ms.best_of_n([ms.process_score(p) for _, _, _, p in sols]) == 0
    assert ms.best_of_n([ms.outcome_reward(a, 156) for _, _, a, _ in sols]) == 0   # a tie: first
    assert ms.best_of_n([0.2, 0.9, 0.9]) == 1


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
TRAIL = {"goodharts-law", "benchmark-contamination", "process-vs-outcome-rewards"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "measuring.py"), encoding="utf-8") as f:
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
    """A page shows each region; keep them readable (<= 8 lines each)."""
    with open(os.path.join(LEARN, "measuring.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
