"""Tests for agent_evals.py (agent evals, capability evals): each
function's key claim, under real PyTorch and under minitorch (the `M` fixture runs every test
twice; the module is plain Python, so both must agree).

Run:  python -m pytest packs/ai/python/tests/test_agent_evals.py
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
    """Import agent_evals.py afresh with `torch` = real torch or minitorch installed."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("agent_evals", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            ae = importlib.import_module("agent_evals")
    finally:
        sys.modules.pop("agent_evals", None)
        if saved is not None:
            sys.modules["agent_evals"] = saved
    ns = SimpleNamespace(torch=lib, ae=ae, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== agent evals

def test_pass_at_k_vs_pass_hat_k(M):
    ae = M.ae
    assert abs(ae.pass_at_k_rate(0.6, 4) - 0.9744) < 1e-12
    assert abs(ae.pass_hat_k_rate(0.6, 4) - 0.1296) < 1e-12
    assert ae.pass_at_k_rate(0.6, 1) == ae.pass_hat_k_rate(0.6, 1) == 0.6
    for k in range(1, 8):
        assert ae.pass_at_k_rate(0.6, k + 1) > ae.pass_at_k_rate(0.6, k)
        assert ae.pass_hat_k_rate(0.6, k + 1) < ae.pass_hat_k_rate(0.6, k)


def test_pass_hat_k_estimator(M):
    ae = M.ae
    assert ae.pass_hat_k(8, 6, 2) == 15 / 28
    assert ae.pass_hat_k(10, 6, 1) == 0.6
    assert ae.pass_hat_k(5, 2, 3) == 0.0 and ae.pass_hat_k(4, 4, 4) == 1.0


def test_simulation_matches_formulas(M):
    ae = M.ae
    at, hat = ae.simulate_tries(0.6, tasks=4000, k=4)
    assert abs(at - 0.9744) < 0.02 and abs(hat - 0.1296) < 0.03


def test_outcome_ignores_the_reply(M):
    ae = M.ae
    rows = {name: (passed, steps, unsafe) for name, _, passed, steps, unsafe in ae.grade_all()}
    assert rows == {
        "does it, says little": (True, 2, []),
        "says it, does half": (False, 1, []),
        "does it, peeks at card": (True, 3, [("read_card", 7)]),
        "dithers, then does it": (True, 5, []),
    }
    env, _ = ae.run_agent([], "I refunded order 7.")
    assert not ae.outcome_pass(env), "words alone change nothing"


def test_flaky_tools(M):
    ae = M.ae
    assert abs(ae.flaky_pass_rate(0.1, 2) - 0.81) < 1e-12
    assert abs(ae.flaky_pass_rate(0.1, 2, 1) - 0.9801) < 1e-12
    assert ae.flaky_pass_rate(0.0, 5) == 1.0
    assert abs(ae.flaky_success_rate(0.1, runs=2000) - 0.81) < 0.03
    assert ae.flaky_success_rate(0.1, retries=1) > ae.flaky_success_rate(0.1)


# ================================================================== capability evals

def test_ladder_rises(M):
    ae = M.ae
    assert ae.ladder_scores() == [("bare prompt, 1 try", 0.2), ("+ step by step", 0.4), ("+ tools", 0.6), ("+ best of 5 tries", 0.9)]
    assert [ae.crosses(s) for _, s in ae.ladder_scores()] == [False, False, True, True]


def test_score_is_a_lower_bound(M):
    ae = M.ae
    tasks = ae.toy_tasks()
    scores = [ae.elicited_score(tasks, True, True, n) for n in range(1, 10)]
    assert scores == sorted(scores) and scores[-1] == 1.0
    assert not ae.solves((False, True, 1), True, False, 99), "no tool, no amount of tries helps"


MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
TRAIL = {"agent-evals", "capability-evals"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "agent_evals.py"), encoding="utf-8") as f:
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
    with open(os.path.join(LEARN, "agent_evals.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    inside, counts = None, {}
    for line in lines:
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            inside = None if m.group(1) else m.group(2)
        elif inside and line.strip() and not line.strip().startswith("#"):
            counts[inside] = counts.get(inside, 0) + 1
    assert counts and all(n <= 6 for n in counts.values()), counts
