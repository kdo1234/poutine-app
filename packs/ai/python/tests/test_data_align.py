"""Tests for data_align.py (rejection sampling, Constitutional AI, data curation): each
function's key claim, under real PyTorch and under minitorch (the `M` fixture below runs every
test twice).

Run:  python -m pytest packs/ai/python/tests/test_data_align.py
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
    """Import data_align.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("data_align", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            da = importlib.import_module("data_align")
    finally:
        sys.modules.pop("data_align", None)
        if saved is not None:
            sys.modules["data_align"] = saved
    ns = SimpleNamespace(torch=lib, da=da, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== rejection sampling

def test_best_of_n_picks_each_rows_best(M):
    torch, da = M.torch, M.da
    best, top = da.best_of_n(torch.tensor([[0.2, 0.9, 0.5, 0.4], [0.3, 0.1, 0.2, 0.8]]))
    assert best.tolist() == [1, 3]
    assert [round(v, 6) for v in top.tolist()] == [0.9, 0.8]
    # Edge case: one sample per prompt, so there is nothing to choose between.
    assert da.best_of_n(torch.tensor([[0.3], [0.7]]))[0].tolist() == [0, 0]


def test_keep_best_gives_sft_pairs_and_drops_weak_prompts(M):
    da = M.da
    prompts, replies, scores = da.toy_rollouts()
    assert da.keep_best(prompts, replies, scores) == [
        ("finish: the cat sat on the", "mat ."), ("who is juliet ?", "a capulet .")]
    # The second prompt's best reply scores 0.7: below 0.8, so nothing of it is kept.
    assert da.keep_best(prompts, replies, scores, min_score=0.8) == [("finish: the cat sat on the", "mat .")]


def test_more_samples_help_less_each_time(M):
    c = M.da.chance_of_a_good_reply
    assert math.isclose(c(0.3, 1), 0.3) and round(c(0.3, 4), 2) == 0.76 and round(c(0.3, 16), 3) == 0.997
    gains = [c(0.3, n + 1) - c(0.3, n) for n in range(1, 10)]
    assert all(a > b > 0 for a, b in zip(gains, gains[1:]))       # diminishing returns
    assert c(0.0, 100) == 0.0                                       # nothing good to find


# ================================================================== constitutional AI

def test_ai_preference_is_a_two_way_softmax(M):
    torch, da = M.torch, M.da
    p = da.ai_preference(torch.tensor(2.0), torch.tensor(1.0)).item()
    assert abs(p - math.exp(2) / (math.exp(2) + math.exp(1))) < 1e-6 and round(p, 2) == 0.73
    assert abs(da.ai_preference(torch.tensor(1.0), torch.tensor(1.0)).item() - 0.5) < 1e-6
    # Same as sigmoid of the gap: the reward model page's 0.73 for a gap of 1.
    assert abs(p - 1 / (1 + math.exp(-1))) < 1e-6


def test_soft_preference_loss(M):
    torch, da = M.torch, M.da
    ra, rb = torch.tensor([2.0]), torch.tensor([1.0])
    hard = -math.log(1 / (1 + math.exp(-1)))                        # Bradley-Terry, 0.313
    assert abs(da.soft_preference_loss(ra, rb, 1.0).item() - hard) < 1e-5
    # With a soft label, the loss is smallest when the reward gap reproduces that label.
    p = 1 / (1 + math.exp(-1))
    at = da.soft_preference_loss(ra, rb, p).item()
    for gap in (0.0, 0.5, 2.0, 3.0):
        assert da.soft_preference_loss(torch.tensor([gap]), torch.tensor([0.0]), p).item() > at
    # A 0.5 label pushes the two rewards together.
    assert da.soft_preference_loss(torch.tensor([0.0]), torch.tensor([0.0]), 0.5).item() < \
        da.soft_preference_loss(torch.tensor([3.0]), torch.tensor([0.0]), 0.5).item()


def test_prompts_carry_the_principle_and_end_on_the_choice(M):
    da = M.da
    principle = da.CONSTITUTION[0]
    judge = da.judge_prompt(principle, "q ?", "reply one", "reply two")
    assert principle in judge and "(A) reply one" in judge and "(B) reply two" in judge
    assert judge.endswith("(")                                     # next token: A or B
    assert principle in da.critique_request(principle, "q ?", "r") and \
        da.critique_request(principle, "q ?", "r").endswith("Critique:")
    assert da.revision_request(principle, "q ?", "r", "too blunt").endswith("Rewrite:")


# ================================================================== data curation

def test_shingles_and_jaccard_match_the_page(M):
    da = M.da
    a, b = da.shingles("the cat sat on the mat"), da.shingles("the cat sat on the rug")
    assert a == {"the cat", "cat sat", "sat on", "on the", "the mat"}
    assert len(a & b) == 4 and len(a | b) == 6 and math.isclose(da.jaccard(a, b), 4 / 6)
    assert da.jaccard(a, a) == 1.0 and da.jaccard(a, {"x y"}) == 0.0
    assert da.jaccard(set(), set()) == 0.0                         # edge case: nothing to compare


def test_minhash_estimates_jaccard(M):
    da = M.da
    a, b = da.shingles("the cat sat on the mat"), da.shingles("the cat sat on the rug")
    est = da.minhash_similarity(da.minhash(a), da.minhash(b))
    assert abs(est - 4 / 6) < 0.1 and round(100 * est) == 68
    assert da.minhash_similarity(da.minhash(a), da.minhash(set(a))) == 1.0
    far = da.shingles("water boils at sea level because heat")
    assert da.minhash_similarity(da.minhash(a), da.minhash(far)) < 0.1
    assert da.minhash(a) == da.minhash(set(a))                     # deterministic


def test_exact_dedup_misses_near_copies_that_minhash_catches(M):
    da = M.da
    pages = da.toy_crawl()
    good, near = pages[0][1], pages[2][1]
    assert da.exact_dedup([good, good.upper(), near]) == [good, near]
    assert da.near_dedup([good, near]) == [good]
    assert da.near_dedup([good, pages[6][1]]) == [good, pages[6][1]]     # different pages stay


def test_filters_each_catch_their_kind_of_page(M):
    da = M.da
    pages = dict(da.toy_crawl())
    assert not da.url_ok("https://casino-spam.example/win") and da.url_ok("https://kitchen.example/boil")
    assert da.english_share(pages["https://sprache.example/"]) < 0.65
    assert da.english_share(pages["https://kitchen.example/boil"]) >= 0.65
    assert not da.quality_ok(pages["https://menu.example/"])       # no punctuation, repeated lines
    assert da.quality_ok(pages["https://kitchen.example/boil"])
    assert not da.quality_ok("Too short.")


def test_curate_drops_one_page_per_stage(M):
    da = M.da
    kept, dropped = da.curate(da.toy_crawl())
    assert dropped == {"url blocklist": 1, "not English": 1, "quality rules": 1,
                       "exact copies": 1, "near copies": 1}
    assert [t.splitlines()[0] for t in kept] == ["Why does water boil at 100 degrees at sea level?",
                                                 "This page explains fractions."]


def test_edu_score_is_between_0_and_5(M):
    torch, da = M.torch, M.da
    w = torch.tensor([1.0, -1.0])
    hi = da.edu_score(torch.tensor([3.0, 0.0]), w, 0.0).item()
    lo = da.edu_score(torch.tensor([0.0, 3.0]), w, 0.0).item()
    assert 0 < lo < 2.5 < hi < 5 and abs(da.edu_score(torch.zeros(2), w, 0.0).item() - 2.5) < 1e-6


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
TRAIL = {"rejection-sampling", "constitutional-ai", "data-curation"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "data_align.py"), encoding="utf-8") as f:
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
    with open(os.path.join(LEARN, "data_align.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
