"""Tests for prompting.py (Phase 8, step 44, "Prompting well"): each function's key claim, under
real PyTorch and under minitorch (the `M` fixture below runs every test twice; the module is plain
Python, so both must agree). Nothing here is a real model or touches the network.

Run:  python -m pytest packs/ai/python/tests/test_prompting.py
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
    """Import prompting.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("prompting", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            pr = importlib.import_module("prompting")
    finally:
        sys.modules.pop("prompting", None)
        if saved is not None:
            sys.modules["prompting"] = saved
    ns = SimpleNamespace(pr=pr, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== in-context learning

def test_prompt_round_trips(M):
    pr = M.pr
    p = pr.few_shot_prompt([("cat", "cats"), ("dog", "dogs")], "mat", "Write the plural.")
    assert p == "Write the plural.\ncat -> cats\ndog -> dogs\nmat ->"
    assert pr.read_prompt(p) == ("Write the plural.", [("cat", "cats"), ("dog", "dogs")], "mat")
    assert pr.read_prompt(pr.few_shot_prompt([], "mat")) == ("", [], "mat")


def test_tasks(M):
    pr = M.pr
    assert [pr.apply_task(t, "mat") for t in pr.TASKS] == ["mat", "mats", "MAT", "tam"]
    with pytest.raises(ValueError):
        pr.apply_task("shout", "mat")


def test_examples_pick_the_task_and_weights_stay(M):
    pr = M.pr
    before = dict(pr.PRIORS)
    zero = pr.few_shot_prompt([], "mat")
    assert pr.task_scores(zero) == pytest.approx(before) and pr.complete(zero) == "mat"
    one = pr.few_shot_prompt([("mom", "mom")], "mat")
    s = pr.task_scores(one)
    assert sum(s.values()) == pytest.approx(1.0)
    assert s["plural"] / s["copy"] == pytest.approx(0.03 / 0.4) and pr.complete(one) == "mat"
    few = pr.few_shot_prompt([("mom", "mom"), ("cat", "tac")], "mat")
    s = pr.task_scores(few)
    assert s["copy"] / s["reverse"] == pytest.approx(0.04 / 0.1) and pr.complete(few) == "tam"
    assert pr.PRIORS == before
    # With the examples gone, the old default is back: nothing was stored.
    assert pr.complete(zero) == "mat"


def test_zero_shot_instruction(M):
    pr = M.pr
    assert pr.complete(pr.few_shot_prompt([], "mat", "Write it backwards.")) == "tam"
    assert pr.complete(pr.few_shot_prompt([], "mat", "Uppercase:")) == "MAT"
    assert pr.complete(pr.few_shot_prompt([], "mat", "Say something.")) == "mat"


def test_order_matters_only_with_recency(M):
    pr = M.pr
    mixed = [("cat", "cats"), ("dog", "DOG")]
    run = lambda ex, r: pr.complete(pr.few_shot_prompt(ex, "mat"), recency=r)
    assert [run(mixed, 1), run(mixed[::-1], 1)] == ["mats", "mats"]
    assert [run(mixed, 2), run(mixed[::-1], 2)] == ["MAT", "mats"]


def test_fine_tune_toy_changes_the_weights(M):
    pr = M.pr
    before = dict(pr.PRIORS)
    tuned = pr.fine_tune_toy(pr.PRIORS, [("mom", "mom"), ("cat", "tac")])
    assert pr.PRIORS == before and tuned != before
    assert sum(tuned.values()) == pytest.approx(1.0)
    assert pr.complete(pr.few_shot_prompt([], "mat"), tuned) == "tam"


def test_miss_one_teaches_nothing(M):
    pr = M.pr
    old = pr.MISS
    try:
        pr.MISS = 1.0
        few = pr.few_shot_prompt([("mom", "mom"), ("cat", "tac")], "mat")
        assert pr.task_scores(few) == pytest.approx(pr.PRIORS) and pr.complete(few) == "mat"
    finally:
        pr.MISS = old


# ================================================================== chain of thought

def test_shortcut_and_steps(M):
    pr = M.pr
    tokens = pr.PROBLEMS[pr.QUESTION]
    assert pr.left_to_right(tokens) == 20
    assert pr.steps(tokens) == [("2 × 4 = 8", 8), ("3 + 8 = 11", 11)]
    assert pr.steps(pr.PROBLEMS[pr.EXEMPLAR])[-1][1] == 13
    assert pr.steps([3, "*", 5, "-", 12]) == [("3 × 5 = 15", 15), ("15 − 12 = 3", 3)]
    assert pr.steps([8, "/", 2, "+", 1])[-1][1] == 5 and pr.left_to_right([7, "/", 2]) * 2 == 7


def test_prompts_trigger_the_working(M):
    pr = M.pr
    q = pr.QUESTION
    assert pr.toy_solve(pr.cot_prompt(q)) == ("The answer is 20.", 20)
    assert pr.toy_solve(pr.cot_prompt(q, step_by_step=True)) == ("2 × 4 = 8. 3 + 8 = 11. The answer is 11.", 11)
    assert pr.toy_solve(pr.cot_prompt(q, exemplars=[pr.EXEMPLAR]))[1] == 11
    # Examples with answers only: the format copied is "answer only".
    assert pr.toy_solve(pr.cot_prompt(q, exemplars=[pr.EXEMPLAR], shown_steps=False))[1] == 20
    p = pr.cot_prompt(q, exemplars=[pr.EXEMPLAR])
    assert p.startswith("Q: A mat has") and "A: 2 × 5 = 10. 10 + 3 = 13. The answer is 13." in p
    assert p.endswith("How many toys does it have now?\nA:")


def test_vote(M):
    pr = M.pr
    assert pr.vote([10, 11, 11, 10, 11]) == 11
    assert pr.vote([12, 11, 11, 12]) == 12, "ties go to the answer seen first"
    assert pr.vote(["x"]) == "x"


def test_self_consistency_is_deterministic_and_helps(M):
    pr = M.pr
    q = pr.QUESTION
    assert pr.self_consistency(q, 5, seed=1) == ([10, 11, 11, 10, 11], 11)
    assert pr.self_consistency(q, 5, seed=1) == pr.self_consistency(q, 5, seed=1)
    assert pr.self_consistency(q, 7, slip=0.0)[0] == [11] * 7
    rates = [pr.vote_right_rate(q, n) for n in (1, 3, 5, 9)]
    assert rates == [0.69, 0.78, 0.85, 0.935]
    assert rates == sorted(rates)
    assert pr.vote_right_rate(q, 9, slip=0.6) > pr.vote_right_rate(q, 1, slip=0.6)


# ================================================================== tree of thoughts

def test_propose(M):
    pr = M.pr
    first = pr.propose((pr.PUZZLE, ()))
    assert len(first) == 19                                   # 6 pairs × 3, plus 10 ÷ 5
    assert first[0] == ((6, 10, 9), ("5 + 4 = 9",))
    assert ((5, 10, 24), ("6 × 4 = 24",)) in first
    assert all(len(s[0]) == 3 for s in first)
    assert pr.propose(((7, 2), ())) == [((9,), ("7 + 2 = 9",)), ((5,), ("7 − 2 = 5",)), ((14,), ("7 × 2 = 14",))]


def test_judge(M):
    pr = M.pr
    assert pr.judge(((24,), ())) == "sure" and pr.judge(((25,), ())) == "impossible"
    assert pr.judge(((4, 20), ())) == "sure" and pr.judge(((5, 14), ())) == "impossible"
    assert pr.judge(((5, 10, 24), ())) == "sure", "the hasty guess"
    assert pr.judge(((1, 1, 2), ())) == "impossible", "too small to reach 24"
    assert pr.judge(((6, 10, 20), ())) == "maybe"


def test_searches(M):
    pr = M.pr
    win = ("5 × 4 = 20", "10 − 6 = 4", "20 + 4 = 24")
    assert pr.single_chain() == (("5 + 4 = 9", "10 + 6 = 16", "16 + 9 = 25"), False)
    assert [pr.tree_search_bfs(beam=b)[0] for b in (1, 2, 3)] == [None] * 3
    assert pr.tree_search_bfs(beam=1) == (None, 29)
    assert pr.tree_search_bfs(beam=4) == (win, 70) and pr.tree_search_bfs(beam=5)[0] == win
    assert pr.tree_search_dfs() == (win, 63)
    # A puzzle where the hasty guess is right: even b = 1 works.
    assert pr.tree_search_bfs((1, 1, 4, 6), beam=1)[0] == ("6 × 4 = 24", "1 − 1 = 0", "24 + 0 = 24")
    assert pr.tree_search_dfs(((1, 1, 4, 6), ()))[0] is not None
    # No solution: every search reports None.
    assert pr.tree_search_bfs((1, 1, 1, 1), beam=5)[0] is None
    assert pr.tree_search_dfs(((1, 1, 1, 1), ()))[0] is None


def test_every_win_is_arithmetic(M):
    pr = M.pr
    for eq in pr.tree_search_dfs()[0]:
        lhs, rhs = eq.split(" = ")
        assert eval(lhs.replace("×", "*").replace("÷", "/").replace("−", "-")) == int(rhs)


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"in-context-learning", "chain-of-thought", "tree-of-thought"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "prompting.py"), encoding="utf-8") as f:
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
    assert seen == PAGES
