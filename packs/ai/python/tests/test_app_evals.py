"""Tests for app_evals.py (software course, step 211, evaluating your app): each function's key
claim, under real PyTorch and under minitorch (the `M` fixture runs every test twice; the module is
plain Python, so both must agree).

Run:  python -m pytest packs/ai/python/tests/test_app_evals.py
"""

import contextlib
import importlib
import math
import os
import re
import sys
from collections import Counter
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import app_evals.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("app_evals", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            ae = importlib.import_module("app_evals")
    finally:
        sys.modules.pop("app_evals", None)
        if saved is not None:
            sys.modules["app_evals"] = saved
    ns = SimpleNamespace(torch=lib, ae=ae, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== eval sets

def test_code_check_cites_or_abstains(M):
    ae = M.ae
    refund = {"id": 0, "question": "?", "expect": "refunds.md"}
    none = {"id": 0, "question": "?", "expect": None}
    assert ae.check({"text": "30 days", "sources": ["refunds.md", "shipping.md"]}, refund) == 1
    assert ae.check({"text": "30 days", "sources": ["shipping.md"]}, refund) == 0
    assert ae.check({"text": "I don't know.", "sources": []}, none) == 1
    assert ae.check({"text": "Yes.", "sources": ["refunds.md"]}, none) == 0


def test_regression_blocks_despite_higher_average(M):
    ae = M.ae
    v1, v2 = ae.run_eval(ae.scripted_bot(1)), ae.run_eval(ae.scripted_bot(2))
    assert v1 == {1: 1, 2: 0, 3: 1, 4: 1, 5: 1, 6: 0}
    assert v2 == {1: 1, 2: 1, 3: 1, 4: 1, 5: 0, 6: 1}
    assert ae.gate(v1, v2) == (0.667, 0.833, [5], False)
    assert ae.gate(v1, v1)[2:] == ([], True)
    assert ae.regressions(v2, v1) == [2, 6]


def test_kappa_corrects_for_chance(M):
    ae = M.ae
    h, j = ae.HUMAN, ae.JUDGE
    assert ae.confusion(h, j) == [[7, 1], [1, 1]]
    assert ae.percent_agreement(h, j) == 0.8
    assert abs(ae.chance_agreement(h, j) - (0.8 * 0.8 + 0.2 * 0.2)) < 1e-12
    assert abs(ae.cohens_kappa(h, j) - 0.375) < 1e-12
    assert ae.percent_agreement(h, ae.ALWAYS_PASS) == 0.8 and ae.cohens_kappa(h, ae.ALWAYS_PASS) == 0.0
    assert ae.cohens_kappa(h, h) == 1.0
    flipped = [1 - x for x in h]
    assert ae.cohens_kappa(h, flipped) < 0, "worse than chance is negative"


# ================================================================== RAG evals

def test_retrieval_metrics(M):
    ae = M.ae
    rel = ["refund-30d", "receipt"]
    assert ae.recall_at_k(ae.RANKED, rel, 1) == 0.0 and ae.recall_at_k(ae.RANKED, rel, 2) == 0.5
    assert ae.recall_at_k(ae.RANKED, rel, 3) == 1.0
    assert ae.reciprocal_rank(ae.RANKED, rel) == 0.5 and ae.reciprocal_rank(["ship"], rel) == 0.0
    assert abs(ae.mean([0.5, 1.0, 1 / 3]) - 0.6111) < 1e-4


def test_ndcg(M):
    ae = M.ae
    assert abs(ae.dcg([0, 1, 2, 0]) - (1 / math.log2(3) + 2 / 2)) < 1e-12
    assert abs(ae.dcg([2, 1, 0, 0]) - (2 + 1 / math.log2(3))) < 1e-12
    assert round(ae.ndcg(ae.RANKED, ae.GRADES), 2) == 0.62
    best = sorted(ae.GRADES, key=lambda c: -ae.GRADES[c])
    assert ae.ndcg(best, ae.GRADES) == 1.0
    assert ae.ndcg(["ship", "warranty"], {"ship": 0}) == 0.0
    assert round(ae.ndcg(ae.RANKED, ae.GRADES, k=1), 3) == 0.0


def test_faithfulness(M):
    ae = M.ae
    ctx = ae.CHUNKS["refund-30d"]
    cs = ae.claims(ae.ANSWER)
    assert len(cs) == 3 and [ae.supported(c, ctx) for c in cs] == [True, True, False]
    assert abs(ae.faithfulness(ae.ANSWER, ctx) - 2 / 3) < 1e-12
    assert ae.faithfulness(ctx, ctx) == 1.0
    assert ae.faithfulness("", ctx) == 0.0
    assert not ae.supported("Refunds are accepted within 60 days.", ctx), "a changed number is unsupported"


def test_diagnose(M):
    ae = M.ae
    assert [ae.diagnose(r, f) for _, r, f in ae.RAG_CASES] == ["ok", "fix retrieval", "fix generation", "fix retrieval"]


# ================================================================== online evals

def test_split_is_stable_and_even(M):
    ae = M.ae
    assert ae.arm("u42") == ae.arm("u42")
    counts = Counter(ae.arm(i) for i in range(1000))
    assert counts == {"A": 500, "B": 500}
    assert any(ae.arm(i) != ae.arm(i, salt="next-test") for i in range(20)), "a new test reshuffles users"


def test_ab_interval_narrows_with_traffic(M):
    ae = M.ae
    assert ae.diff_ci(620, 1000, 660, 1000) == (0.04, -0.002, 0.082)
    assert ae.diff_ci(2480, 4000, 2640, 4000) == (0.04, 0.019, 0.061)
    widths = [ae.diff_ci(int(0.62 * n), n, int(0.66 * n), n) for n in (500, 2000, 8000)]
    assert widths[0][2] - widths[0][1] > widths[1][2] - widths[1][1] > widths[2][2] - widths[2][1]


def test_decide_and_guardrails(M):
    ae = M.ae
    assert ae.broken_guardrails() == []
    assert ae.decide(ae.diff_ci(620, 1000, 660, 1000)) == "keep running"
    assert ae.decide(ae.diff_ci(2480, 4000, 2640, 4000)) == "ship"
    assert ae.decide((-0.04, -0.06, -0.02)) == "don't ship: worse"
    bad = dict(ae.GUARDRAILS, **{"complaint rate": (0.020, 0.031, 0.005)})
    assert ae.broken_guardrails(bad) == ["complaint rate"]
    assert ae.decide(ae.diff_ci(2480, 4000, 2640, 4000), bad) == "don't ship: guardrail"


def test_user_signals(M):
    ae = M.ae
    got = ae.user_signals(["thumbs_up", "retry", "retry", "escalate"])
    assert got == {"thumbs_up": 1, "thumbs_down": 0, "retry": 2, "edit": 0, "escalate": 1}


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "app_evals.py"), encoding="utf-8") as f:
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
    assert found == {"eval-sets", "rag-evals", "online-evals"}
