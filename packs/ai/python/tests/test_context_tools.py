"""Tests for context_tools.py (Phase 8, step 44, "Prompting and context"): constrained decoding
and agent memory, under real PyTorch and under minitorch (the `M` fixture below runs every test
twice). Nothing here is a real model or touches the network.

Run:  python -m pytest packs/ai/python/tests/test_context_tools.py
"""

import contextlib
import importlib
import json
import os
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import context_tools.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("context_tools", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            ct = importlib.import_module("context_tools")
            torch = importlib.import_module("torch")
    finally:
        sys.modules.pop("context_tools", None)
        if saved is not None:
            sys.modules["context_tools"] = saved
    ns = SimpleNamespace(ct=ct, torch=torch, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


OPEN = '{"place": "'


# ================================================================== constrained decoding

def test_state_machine(M):
    ct = M.ct
    assert len(ct.all_states()) == 16
    s = ct.walk(ct.START, OPEN)
    assert s == (1, 0)
    assert ct.walk(s, "mat") == (1, 1) and ct.done(ct.walk(s, 'mat"}'))
    assert ct.walk(s, "Mat") is None and ct.walk(s, '"}') is None     # capital; empty word
    assert ct.walk(ct.walk(s, 'mat"}'), "mat") is None                  # finished takes nothing
    assert ct.walk(ct.START, "Sure! ") is None
    assert ct.fits('{"place": "moon"}') and ct.fits('{"place": "matmat"}')
    assert not ct.fits('{"place": "Mat"}') and not ct.fits('{"place": ""}') and not ct.fits('{"place": "mat')


def test_mask_matches_page(M):
    ct, torch = M.ct, M.torch
    s = ct.walk(ct.START, OPEN)
    logits = ct.next_logits(OPEN)
    masked = ct.masked_logits(logits, s).tolist()
    assert [x == float("-inf") for x in masked] == [True, True, True, False, False, True, False]
    p = [round(x, 2) for x in torch.softmax(ct.masked_logits(logits, s), dim=-1).tolist()]
    assert p == [0.0, 0.0, 0.0, 0.66, 0.1, 0.0, 0.24]
    unmasked = [round(x, 2) for x in torch.softmax(logits, dim=-1).tolist()]
    assert unmasked == [0.03, 0.03, 0.57, 0.21, 0.03, 0.05, 0.08]        # the page's viz row


def test_index_is_the_walk(M):
    ct = M.ct
    index = ct.build_index()
    assert set(index) == set(ct.all_states())
    for state, toks in index.items():
        assert toks == ct.allowed(state)
    assert index[ct.START] == [OPEN]
    assert index[(1, 1)] == ["mat", "moon", '"}', 'mat"}']
    assert index[(len(ct.PARTS), 0)] == []


def test_generate(M):
    ct = M.ct
    assert ct.generate(constrained=False) == 'Sure! {"place": "Mat"}'
    assert ct.generate() == '{"place": "mat"}'
    assert not ct.fits(ct.generate(max_steps=2))                         # cut off mid-grammar
    for seed in range(30):
        out = ct.generate(seed=seed)
        assert ct.fits(out) and json.loads(out)["place"].islower()


def test_valid_but_not_right(M):
    ct = M.ct
    parse, mat = ct.valid_share(n=200)
    assert parse == 1.0 and mat < 1.0
    free_parse, _ = ct.valid_share(n=200, constrained=False)
    assert free_parse < 0.5
    text, tries = ct.validate_and_retry(seed=0)
    assert ct.fits(text) and tries > 1


# ================================================================== agent memory

def test_window(M):
    ct = M.ct
    assert ct.window(ct.TURNS, 10) == ct.TURNS[-2:]
    assert ct.window(ct.TURNS, 14) == ct.TURNS[-2:]
    assert ct.window(ct.TURNS, 100) == ct.TURNS
    assert ct.window(ct.TURNS, 4) == [] and ct.window([], 10) == []


def test_scores(M):
    ct = M.ct
    scores = [round(ct.memory_score(n), 2) for n in ct.NOTES]
    assert scores == [2.34, 1.08, 1.19]
    assert ct.relevance("had toast for breakfast", "what did I have for breakfast") == 1.0
    assert round(ct.memory_score(ct.NOTES[0], decay=0.5), 2) == 1.6


def test_strategies(M):
    ct = M.ct
    w = ct.build_context("window")
    assert ct.used(w) == 20 and ct.toy_answer(w) == "I don't know"
    s = ct.build_context("summary")
    assert ct.used(s) <= 20 and ct.toy_answer(s) == "Miso"
    m = ct.build_context("memory")
    assert m == [ct.SYSTEM, "cat is called Miso", ct.TURNS[-1], ct.QUESTION] and ct.used(m) == 19
    assert ct.toy_answer(ct.build_context("window", budget=40)) == "Miso"
    for strategy in ("window", "summary", "memory"):
        for budget in (10, 15, 20, 30, 40):
            assert ct.used(ct.build_context(strategy, budget=budget)) <= budget
    b = ct.build_context("memory", question="what did I have for breakfast")
    assert b[1] == "had toast for breakfast"


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"constrained-decoding", "agent-memory"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "context_tools.py"), encoding="utf-8") as f:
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
