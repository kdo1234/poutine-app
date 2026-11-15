"""Tests for representation.py (steps 50 and 51: contrastive learning, vision-language-action models):
each function's key claim, under real PyTorch and under minitorch (the `M` fixture runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_representation.py
"""

import contextlib
import importlib
import math
import os
import re
import sys
import time
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import representation.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("representation", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            rep = importlib.import_module("representation")
    finally:
        sys.modules.pop("representation", None)
        if saved is not None:
            sys.modules["representation"] = saved
    ns = SimpleNamespace(torch=lib, rep=rep, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== contrastive learning

def _example(torch):
    return torch.tensor([1.0, 0.0]), torch.tensor([[0.8, 0.6], [0.0, 1.0], [-1.0, 0.0]])


def test_info_nce_worked_example(M):
    torch, rep = M.torch, M.rep
    a, c = _example(torch)
    assert [round(v, 4) for v in rep.similarities(a, c).tolist()] == [0.8, 0.0, -1.0]
    p = math.exp(0.8) / (math.exp(0.8) + 1 + math.exp(-1))
    assert abs(rep.positive_share(a, c) - p) < 1e-5
    assert abs(rep.info_nce(a, c).item() + math.log(p)) < 1e-5          # 0.479
    assert abs(math.exp(-rep.info_nce(a, c, 0.5).item()) - rep.positive_share(a, c, 0.5)) < 1e-5
    assert round(rep.info_nce(a, c, 0.5).item(), 2) == 0.21
    assert round(rep.info_nce(a, c[:2]).item(), 2) == 0.37                # one fewer negative: easier


def test_info_nce_is_cross_entropy_and_scale_free(M):
    torch, rep = M.torch, M.rep
    a, c = _example(torch)
    # Rescaling vectors changes nothing: only direction counts.
    assert abs(rep.info_nce(a * 5, c * 3).item() - rep.info_nce(a, c).item()) < 1e-5
    # Equal scores give pure guessing, log k; a huge temperature approaches it.
    same = torch.tensor([[1.0, 1.0], [2.0, 2.0], [0.5, 0.5]])
    assert abs(rep.info_nce(torch.tensor([1.0, 1.0]), same).item() - rep.guessing_loss(3)) < 1e-5
    assert abs(rep.info_nce(a, c, 1000.0).item() - math.log(3)) < 1e-3
    # A tiny temperature: the positive, already the best match, takes almost everything.
    assert rep.info_nce(a, c, 0.01).item() < 1e-6


def test_batch_info_nce(M):
    torch, rep = M.torch, M.rep
    a = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
    b = torch.tensor([[0.8, 0.6], [0.6, 0.8]])
    # Two pairs, one direction: each row's softmax over [0.8, 0.6] -> -log(0.55) = 0.60.
    assert round(rep.batch_info_nce(a, b).item(), 2) == 0.60
    # Collapse: identical rows can't beat guessing, log N.
    flat = torch.ones(4, 3)
    assert abs(rep.batch_info_nce(flat, flat).item() - math.log(4)) < 1e-5


def test_more_negatives_make_a_harder_test(M):
    torch, rep = M.torch, M.rep
    torch.manual_seed(0)
    losses = []
    for n in (2, 8, 32):
        a, b = rep.two_views(torch.randn(n, 8), noise=0.3)
        assert tuple(a.shape) == (n, 8) and tuple(b.shape) == (n, 8)
        loss = rep.batch_info_nce(a, b, 0.5).item()
        assert loss < math.log(n)                                         # better than guessing
        losses.append(loss)
    assert losses[0] < losses[1] < losses[2]


# ================================================================== vision-language-action

def test_action_tokens_worked_example(M):
    torch, rep = M.torch, M.rep
    action = torch.tensor([0.3, -0.52, 0.9])
    tok = rep.action_to_tokens(action)
    assert tok.dtype == torch.long and tok.tolist() == [166, 61, 243]
    assert rep.action_text(tok) == "166 61 243"
    back = rep.tokens_to_action(tok)
    assert back.tolist() == [0.30078125, -0.51953125, 0.90234375]
    assert max(abs(v) for v in (back - action).tolist()) <= rep.max_rounding_error() + 1e-7
    assert rep.max_rounding_error() == 1 / 256
    t8 = rep.action_to_tokens(action, bins=8)
    assert t8.tolist() == [5, 1, 7] and rep.tokens_to_action(t8, bins=8).tolist() == [0.375, -0.625, 0.875]


def test_action_tokens_edges(M):
    torch, rep = M.torch, M.rep
    # The ends of the range, and values past them, clamp to the first and last bins.
    assert rep.action_to_tokens(torch.tensor([-1.0, 1.0, 1.5, -3.0])).tolist() == [0, 255, 255, 0]
    assert rep.tokens_to_action(torch.tensor([0, 255])).tolist() == [-1 + 1 / 256, 1 - 1 / 256]
    # Round trip on a fine grid never errs by more than half a bin.
    xs = torch.linspace(-1.0, 1.0, 101)
    err = (rep.tokens_to_action(rep.action_to_tokens(xs)) - xs).abs().max().item()
    assert err <= rep.max_rounding_error() + 1e-6
    # Written text reads back; a mismatched bin count decodes to the wrong numbers.
    assert rep.parse_action_text("166 61 243").tolist() == [0.30078125, -0.51953125, 0.90234375]
    assert rep.parse_action_text("166 61 243", bins=8).tolist()[0] > 1.0
    # Two bins: everything decodes to -0.5 or 0.5.
    assert rep.tokens_to_action(rep.action_to_tokens(torch.tensor([0.3, -0.52, 0.9]), bins=2), bins=2).tolist() == [0.5, -0.5, 0.5]


def test_vla_viz_matches(M):
    torch, rep = M.torch, M.rep
    action = torch.tensor([0.3, -0.52, 0.9])
    assert [round(v, 4) for v in rep.tokens_to_action(rep.action_to_tokens(action)).tolist()] == [0.3008, -0.5195, 0.9023]


def test_every_demo_is_fast(M):
    torch, rep = M.torch, M.rep
    t0 = time.perf_counter()
    torch.manual_seed(0)
    a, b = rep.two_views(torch.randn(32, 8))
    rep.batch_info_nce(a, b, 0.5)
    rep.tokens_to_action(rep.action_to_tokens(torch.linspace(-1.0, 1.0, 256)))
    assert time.perf_counter() - t0 < 1.0


# ================================================================== the whole file

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
STEP = {"contrastive-learning", "vla"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "representation.py"), encoding="utf-8") as f:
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
    assert seen == STEP


def test_marker_regions_are_short():
    """Each page's regions, summed, stay within the Run tab's 6-line excerpt limit."""
    with open(os.path.join(LEARN, "representation.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at, total = {}, {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            cid = m.group(2)
            if m.group(1):
                body = [ln for ln in lines[open_at[cid] + 1:n] if ln.strip() and not ln.strip().startswith("#")]
                total[cid] = total.get(cid, 0) + len(body)
            else:
                open_at[cid] = n
    assert total and all(v <= 6 for v in total.values()), total
