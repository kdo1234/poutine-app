"""Tests for app_infra.py (software course, steps 211-212: prompt test suites and vector databases):
each function's key claim, under real PyTorch and under minitorch (the `M` fixture runs every test
twice; the module is plain Python, so both must agree).

Run:  python -m pytest packs/ai/python/tests/test_app_infra.py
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
    """Import app_infra.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("app_infra", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            ai = importlib.import_module("app_infra")
    finally:
        sys.modules.pop("app_infra", None)
        if saved is not None:
            sys.modules["app_infra"] = saved
    ns = SimpleNamespace(torch=lib, ai=ai, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


def reply(text, sources=(), ms=1000, cost=0.001):
    import json
    return {"output": json.dumps({"text": text, "sources": list(sources)}), "latency_ms": ms, "cost": cost}


# ================================================================== prompt test suites

def test_deterministic_assertions(M):
    ai = M.ai
    r = reply("Refunds are accepted within 30 Days.", ["refunds.md"], ms=2500, cost=0.002)
    assert ai.check("icontains", "30 days", None, r) and not ai.check("contains", "30 days", None, r)
    assert ai.check("regex", r"\b30 Days\b", None, r) and not ai.check("regex", r"^No", None, r)
    assert ai.check("latency", None, 2500, r) and not ai.check("latency", None, 2499, r)
    assert ai.check("cost", None, 0.002, r) and not ai.check("cost", None, 0.0019, r)
    assert ai.check("not-icontains", "yes", None, r) and not ai.check("not-latency", None, 3000, r)
    with pytest.raises(ValueError):
        ai.check("no-such-type", None, None, r)


def test_is_json_and_schema(M):
    ai = M.ai
    good = reply("ok", ["a.md"])
    assert ai.check("is-json", None, None, good) and ai.check("is-json", ai.ANSWER_SCHEMA, None, good)
    missing = {"output": '{"text": "ok"}', "latency_ms": 1, "cost": 0}
    wrong_type = {"output": '{"text": "ok", "sources": "a.md"}', "latency_ms": 1, "cost": 0}
    plain = {"output": "Refunds within 30 days.", "latency_ms": 1, "cost": 0}
    assert ai.check("is-json", None, None, missing) and not ai.check("is-json", ai.ANSWER_SCHEMA, None, missing)
    assert not ai.check("is-json", ai.ANSWER_SCHEMA, None, wrong_type)
    assert not ai.check("is-json", None, None, plain)
    assert ai.check("icontains", "30 days", None, plain), "non-JSON output is checked as plain text"


def test_similarity_is_cosine_of_word_counts(M):
    ai = M.ai
    assert abs(ai.similarity("I don't know that.", "I don't know.") - 3 / math.sqrt(12)) < 1e-12
    assert ai.similarity("I don't know.", "i DON'T know") == pytest.approx(1.0)
    assert ai.similarity("Yes, gift cards can be refunded.", "I don't know.") == 0
    assert ai.similarity("", "anything") == 0.0


def test_rubric_stand_in(M):
    ai = M.ai
    rubric = "Says it doesn't know and cites no source"
    assert ai.check("llm-rubric", rubric, None, reply("I don't know.", []))
    assert not ai.check("llm-rubric", rubric, None, reply("I don't know.", ["refunds.md"]))
    assert not ai.check("llm-rubric", rubric, None, {"output": "not json", "latency_ms": 1, "cost": 0})


def test_suite_matrix_exit_code(M):
    ai = M.ai
    m = ai.run_suite()
    assert set(m) == {1, 2, 3} and all(len(row) == 4 for row in m.values())
    assert ai.failures(m) == [(2, ("v2", "small"))]
    assert round(ai.pass_rate(m), 3) == 0.917
    assert ai.exit_code(m) == 100 and ai.exit_code(m, 90) == 0 and ai.exit_code(m, 95) == 100
    assert ai.exit_code(ai.run_suite(prompts=["v2"], providers=["big"])) == 0
    assert ai.count_assertions() == (7, 2)
    assert ai.is_model_graded("llm-rubric") and ai.is_model_graded("not-similar") and not ai.is_model_graded("regex")


def test_deterministic_checks_alone_miss_the_invented_answer(M):
    ai = M.ai
    bad = ai.OUTPUTS[("v2", "small")][2]
    case = dict(ai.CASES[1], **{"assert": [a for a in ai.CASES[1]["assert"] if not ai.is_model_graded(a[0])]})
    assert all(ok for _, ok in ai.grade_case(case, bad)), "valid JSON: the schema can't see the false claim"
    assert not all(ok for _, ok in ai.grade_case(ai.CASES[1], bad))


# ================================================================== vector databases

def test_rows_and_filter_share(M):
    ai = M.ai
    assert len(ai.ROWS) == 400 and sum(ai.is_business(r) for r in ai.ROWS) == 40
    assert all(abs(sum(x * x for x in r["vec"]) - 1) < 1e-9 for r in ai.ROWS[:20])
    assert ai.make_rows() == ai.ROWS, "seeded: the same rows every time"


def test_post_filter_returns_too_few(M):
    ai = M.ai
    post = ai.post_filter(ai.ROWS, ai.QUERY, 10, ai.is_business, ef=40)
    assert len(post) == 4 and all(ai.ROWS[i]["plan"] == "business" for i in post)
    assert ai.expected_post_filter_rows(0.1) == 4 and ai.expected_post_filter_rows(0.5) == 10
    assert len(ai.post_filter(ai.ROWS, ai.QUERY, 10, lambda r: True, ef=40)) == 10


def test_pre_filter_and_iterative_scan(M):
    ai = M.ai
    pre = ai.pre_filter(ai.ROWS, ai.QUERY, 10, ai.is_business)
    business = [r for r in ai.ROWS if ai.is_business(r)]
    assert pre == ai.nearest(business, ai.QUERY, 10)
    ids, ef = ai.iterative_scan(ai.ROWS, ai.QUERY, 10, ai.is_business)
    assert ef == 80 and ids == pre
    none, ef = ai.iterative_scan(ai.ROWS, ai.QUERY, 10, lambda r: False)
    assert none == [] and ef == 640


def test_ivf_recall_rises_with_probes(M):
    ai = M.ai
    got = ai.measure_ivf(ai.ROWS, ai.random_queries(20))
    recalls, compared = [r for _, r, _ in got], [c for _, _, c in got]
    assert recalls == sorted(recalls) and compared == sorted(compared)
    assert got[0] == (1, 0.35, 24) and got[-1] == (8, 0.96, 162)
    index = ai.ivf_build(ai.ROWS, 20)
    found, n = ai.ivf_search(index, ai.QUERY, 10, probes=20)
    assert n == 400 and found == ai.nearest(ai.ROWS, ai.QUERY, 10), "probing every list is exact search"
    assert ai.recall_vs_exact([1, 2, 3, 9], [1, 2, 3, 4]) == 0.75


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "app_infra.py"), encoding="utf-8") as f:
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
    assert found == {"prompt-test-suites", "vector-databases"}
