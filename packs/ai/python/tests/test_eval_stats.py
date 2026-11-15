"""Tests for eval_stats.py (Phase 10, evaluating models well): each function's key claim, under
real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_eval_stats.py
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
    """Import eval_stats.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("eval_stats", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            es = importlib.import_module("eval_stats")
    finally:
        sys.modules.pop("eval_stats", None)
        if saved is not None:
            sys.modules["eval_stats"] = saved
    ns = SimpleNamespace(torch=lib, es=es, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== eval statistics

def test_toy_eval_is_seeded_and_b_is_better(M):
    es = M.es
    a, b, groups = es.toy_eval()
    assert len(a) == len(b) == len(groups) == 100 and set(groups) == set(range(20))
    assert (es.mean(a), es.mean(b)) == (0.59, 0.69)
    assert es.toy_eval() == (a, b, groups)
    assert es.disagreements(a, b) == (12, 2)


def test_bootstrap_interval_brackets_the_score_and_matches_two_se(M):
    es = M.es
    scores = [1] * 80 + [0] * 20
    lo, hi = es.bootstrap_ci(scores)
    assert lo < 0.8 < hi
    assert abs((hi - lo) / 2 - 2 * es.naive_se(scores)) < 0.015      # about +/- 2 SE
    assert es.bootstrap_ci(scores) == (lo, hi)                       # seeded
    assert es.bootstrap_ci([1] * 30) == (1.0, 1.0)
    lo4, hi4 = es.bootstrap_ci(scores * 4)
    assert hi4 - lo4 < hi - lo


def test_resampling_passages_widens_the_interval(M):
    es = M.es
    a, _, groups = es.toy_eval()
    plain, clustered = es.bootstrap_ci(a), es.bootstrap_ci(a, groups=groups)
    assert clustered[1] - clustered[0] > plain[1] - plain[0]
    assert es.clustered_se(a, groups) > es.naive_se(a)
    rng = __import__("random").Random(0)
    assert len(es.resample(a, rng, groups)) == 100                   # 20 passages of 5


def test_clustered_se_all_or_nothing_passages(M):
    es = M.es
    lumpy = [v for v in [1] * 16 + [0] * 4 for _ in range(5)]
    groups = [g for g in range(20) for _ in range(5)]
    assert abs(es.naive_se(lumpy) - 0.04) < 1e-12
    assert abs(es.clustered_se(lumpy, groups) - math.sqrt(0.16 / 20)) < 1e-12
    assert abs(es.clustered_se(lumpy, list(range(100))) - es.naive_se(lumpy)) < 1e-12   # singletons


def test_paired_beats_unpaired_on_the_toy(M):
    es = M.es
    a, b, _ = es.toy_eval()
    lo, hi = es.bootstrap_ci(es.diffs(a, b))
    assert lo > 0                                                    # paired: B is better
    a_ci, b_ci = es.bootstrap_ci(a), es.bootstrap_ci(b)
    assert b_ci[0] < a_ci[1]                                         # separate intervals overlap
    assert es.sign_test(a, b) < 0.05


def test_sign_test(M):
    es = M.es
    a = [0] * 5 + [1] * 2 + [1] * 70 + [0] * 23
    b = [1] * 5 + [0] * 2 + [1] * 70 + [0] * 23
    assert abs(es.sign_test(a, b) - 58 / 128) < 1e-12
    assert es.sign_test(a, a) == 1.0
    assert es.sign_test([0] * 10, [1] * 10) == 2 / 1024


def test_more_samples_shrink_run_to_run_noise(M):
    es = M.es
    probs = es.toy_probs()
    one, five = es.run_to_run_sd(probs, 1), es.run_to_run_sd(probs, 5)
    assert abs(one / five - math.sqrt(5)) < 1e-12
    assert all(s in (0.0, 0.2, 0.4, 0.6, 0.8, 1.0) for s in es.sample_scores(probs, 5))
    assert es.sample_scores([1.0, 0.0], 4) == [1.0, 0.0]


def test_many_comparisons(M):
    es = M.es
    assert abs(es.false_win_chance(1) - 0.05) < 1e-12
    assert round(es.false_win_chance(20), 3) == 0.642
    assert es.false_win_chance(20, 0.05 / 20) < 0.05
    bests = [es.luckiest_variant(m) for m in (1, 5, 20)]
    assert bests == sorted(bests) and bests[-1] > 0.75                # truly 0.7 each


# ================================================================== benchmark landscape

def test_benchmark_table_and_scores(M):
    es = M.es
    names = [r[0] for r in es.table()]
    assert names[0] == "ARC-AGI" and names[-1] == "Humanity's Last Exam"
    assert {r[0] for r in es.BENCHMARKS} >= {"MMLU", "GPQA", "GSM8K", "MATH", "HumanEval", "SWE-bench", "FrontierMath"}
    assert all(b in names for b, *_ in es.SCORES)
    assert [s for _, _, s in es.scores_for("MMLU")] == [43.9, 86.4]
    assert es.scores_for("nothing") == []


def test_headroom_and_first_year(M):
    es = M.es
    assert es.headroom(86.4) == 7.11 and es.headroom(90.0) == 3.51 and es.headroom(95.0) < 0
    assert es.headroom(90.0, flawed=0.0) == 10.0
    hist = [(2020, 43.9), (2023, 86.4), (2025, 90.5)]
    assert es.first_year_within(hist, 93.5, 5) == 2025 and es.first_year_within(hist, 93.5, 1) is None


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "eval_stats.py"), encoding="utf-8") as f:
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
                stack.append((cid, n))
                found.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert found == {"eval-statistics", "benchmark-landscape"}
