"""Tests for frontier.py (Phase 7, where architectures are heading): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_frontier.py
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
    """Import frontier.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("frontier", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            fr = importlib.import_module("frontier")
    finally:
        sys.modules.pop("frontier", None)
        if saved is not None:
            sys.modules["frontier"] = saved
    ns = SimpleNamespace(torch=lib, fr=fr, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== state-space models

def test_selective_scan_keeps_the_code_fixed_decay_forgets_it(M):
    torch, fr = M.torch, M.fr
    tokens = fr.code_example()
    w, b = fr.code_weights()
    delta = fr.step_sizes(tokens, w, b)
    assert delta[0].item() > 9 and delta[1:].max().item() < 1e-3      # important: big step
    kept = fr.selective_scan(tokens[:, 0], delta).tolist()
    assert all(abs(v - 7.0) < 2e-3 for v in kept)                       # ~7 throughout
    faded = fr.fixed_scan(tokens[:, 0], 0.5).tolist()
    assert [round(v, 4) for v in faded] == [3.5, 1.75, 0.875, 0.4375]


def test_selective_scan_limits(M):
    torch, fr = M.torch, M.fr
    x = torch.tensor([7.0, 0.0, 0.0, 0.0])
    # delta = inf: decay 0, write everything; delta = 0: decay 1, keep everything
    out = fr.selective_scan(x, torch.tensor([float("inf"), 0.0, 0.0, 0.0]))
    assert out.tolist() == [7.0, 7.0, 7.0, 7.0]
    # all big steps: the state is always just the latest token
    out = fr.selective_scan(x, torch.full((4,), float("inf")))
    assert out.tolist() == [7.0, 0.0, 0.0, 0.0]


def test_selective_scan_matches_the_one_step_formula_and_stays_fixed_size(M):
    torch, fr = M.torch, M.fr
    torch.manual_seed(0)
    for T in (3, 50):
        x, delta = torch.randn(T, 4), torch.rand(T, 4)
        states = fr.selective_scan(x, delta)
        assert tuple(states.shape) == (T, 4)                           # one (4,) state per token
        h = torch.zeros(4)
        for t in range(T):
            a = torch.exp(-delta[t])
            h = a * h + (1 - a) * x[t]
        assert torch.allclose(states[-1], h, atol=1e-5)
    assert fr.memory_numbers(1000, 64) == (128000, 64)
    assert fr.memory_numbers(10, 64)[1] == fr.memory_numbers(10 ** 6, 64)[1]


# ================================================================== flash attention

def test_flash_attention_gives_the_running_example_weights(M):
    fr = M.fr
    q, k, v = fr.running_example_scores()
    w = fr.flash_attention(q, k, v, tile=2)[0].tolist()                # moon, rug, mat
    assert [round(x, 2) for x in w] == [0.1, 0.24, 0.66]
    # the tile arithmetic from the page: sum 1.41 after tile 1, rescaled by e^(1-2), plus 1
    s1 = math.exp(0.1 - 1) + 1
    assert round(s1, 2) == 1.41 and round(s1 * math.exp(-1) + 1, 2) == 1.52


def test_flash_attention_is_exact_for_any_tile(M):
    torch, fr = M.torch, M.fr
    torch.manual_seed(1)
    q, k, v = torch.randn(5, 4), torch.randn(7, 4), torch.randn(7, 3)
    want = fr.attention(q, k, v)
    for tile in (1, 2, 3, 7, 10):                                       # 7 % 3 != 0: ragged tile
        assert torch.allclose(fr.flash_attention(q, k, v, tile), want, atol=1e-5), tile
    # huge scores would overflow exp() without the running max
    big = fr.flash_attention(q * 100, k, v, tile=2)
    assert not torch.isnan(big).any() and torch.allclose(big, fr.attention(q * 100, k, v), atol=1e-4)


def test_scores_stored(M):
    fr = M.fr
    assert fr.scores_stored(1024, 64, "standard") == 1024 * 1024
    assert fr.scores_stored(1024, 64, "flash") == 64 * 64


# ================================================================== diffusion language models

def test_unmasking_steps_match_the_page(M):
    fr = M.fr
    words, base = fr.unmask_example()
    steps = fr.unmask(base, per_step=2)
    assert [p for p, _ in steps] == [[0, 1], [2, 4], [3]]
    assert [c for _, c in steps] == [[0.6, 0.5, 0.3, 0.2, 0.4], [0.0, 0.0, 0.5, 0.2, 0.4],
                                     [0.0, 0.0, 0.0, 0.6, 0.0]]
    assert fr.show_steps(words, steps)[-1] == "it sat on the mat"
    assert fr.show_steps(words, steps)[0] == "it sat [MASK] [MASK] [MASK]"


def test_context_from_both_sides(M):
    torch, fr = M.torch, M.fr
    _, base = fr.unmask_example()
    known = torch.tensor([0.0, 0.0, 1.0, 0.0, 1.0])                   # "on" and "mat" known
    conf = fr.confidences(known, base).tolist()
    assert abs(conf[3] - (0.2 + 0.2 + 0.2)) < 1e-6                     # "the" sees both neighbours
    assert conf[2] < -5 and conf[4] < -5                               # known words never re-picked


def test_fewer_steps_with_more_per_step(M):
    fr = M.fr
    _, base = fr.unmask_example()
    assert len(fr.unmask(base, per_step=1)) == 5                       # like one token per pass
    assert len(fr.unmask(base, per_step=2)) == 3
    assert len(fr.unmask(base, per_step=5)) == 1
    assert sorted(i for p, _ in fr.unmask(base, per_step=1) for i in p) == [0, 1, 2, 3, 4]


# ================================================================== test-time compute

def test_majority_vote(M):
    fr = M.fr
    assert fr.majority_vote_accuracy(0.6, 1) == pytest.approx(0.6)
    assert fr.majority_vote_accuracy(0.6, 3) == pytest.approx(0.648)          # the reasoning page
    assert fr.majority_vote_accuracy(0.6, 5) == pytest.approx(0.68256)
    assert fr.majority_vote_accuracy(0.6, 2) == pytest.approx(0.36 + 0.48 / 2)  # tie: half
    gains = [fr.majority_vote_accuracy(0.6, n) for n in (1, 3, 5, 7, 9)]
    assert all(b > a for a, b in zip(gains, gains[1:]))                         # rises ...
    steps = [b - a for a, b in zip(gains, gains[1:])]
    assert all(b < a for a, b in zip(steps, steps[1:]))                         # ... less each time
    assert fr.majority_vote_accuracy(0.4, 3) == pytest.approx(0.352)            # below 0.5: falls
    assert fr.majority_vote_accuracy(0.4, 25) < 0.4


def test_best_of_n(M):
    fr = M.fr
    assert fr.perfect_checker_accuracy(0.6, 3) == pytest.approx(0.936)
    for n in (1, 2, 3, 6):
        assert fr.best_of_n_accuracy(0.6, n) == pytest.approx(fr.perfect_checker_accuracy(0.6, n))
        # a checker that passes everything is a random pick: accuracy p
        assert fr.best_of_n_accuracy(0.6, n, 1.0, 1.0) == pytest.approx(0.6)
    ceiling = fr.checker_ceiling(0.6, 0.9, 0.2)
    assert ceiling == pytest.approx(0.54 / 0.62)
    noisy = [fr.best_of_n_accuracy(0.6, n, 0.9, 0.2) for n in (1, 5, 20, 40)]
    assert all(b >= a - 1e-12 for a, b in zip(noisy, noisy[1:])) and noisy[-1] < ceiling + 1e-9
    assert abs(noisy[-1] - ceiling) < 1e-3
    assert fr.majority_vote_accuracy(0.6, 41) > noisy[-1]                       # vote keeps climbing


def test_weighted_best_of_n(M):
    fr = M.fr
    answers, scores = [12, 12, 12, 15, 14, 14], [0.1, 0.1, 0.1, 0.9, 0.8, 0.8]
    assert fr.weighted_best_of_n(answers, [1] * 6) == 12                        # equal scores: a vote
    assert answers[scores.index(max(scores))] == 15                              # plain best-of-N
    assert fr.weighted_best_of_n(answers, scores) == 14                          # 1.6 beats 0.9 and 0.3
    assert fr.weighted_best_of_n([3, 5, 7], [0.2, 0.9, 0.4]) == 5                # all distinct: best-of-N


def test_two_ssm_steps_merge_into_one(M):
    """Why training can use a parallel scan: two update steps make one step of the same kind."""
    torch, fr = M.torch, M.fr
    x, delta = torch.tensor([5.0, 7.0, 3.0]), torch.tensor([float("inf"), math.log(2), math.log(2)])
    states = fr.selective_scan(x, delta).tolist()                                # state 5, then 2 steps
    a, b = 0.5 * 0.5, 0.5 * (0.5 * 7.0) + 0.5 * 3.0                             # merged decay and write
    assert abs(states[-1] - (a * states[0] + b)) < 1e-5 and a == 0.25 and abs(states[-1] - 4.5) < 1e-5


def test_simulation_agrees_with_the_formula(M):
    torch, fr = M.torch, M.fr
    torch.manual_seed(0)
    assert abs(fr.simulate_vote(0.6, 5, trials=4000) - fr.majority_vote_accuracy(0.6, 5)) < 0.03


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"state-space-models", "flash-attention", "diffusion-language-models", "test-time-compute"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "frontier.py"), encoding="utf-8") as f:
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


def test_marker_regions_are_short():
    """Each region <= 8 lines, and <= 6 code lines per id in total (the pack build's excerpt limit)."""
    with open(os.path.join(LEARN, "frontier.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at, code = {}, {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                cid = m.group(2)
                assert n - open_at[cid] - 1 <= 8, f"{cid} region at line {n} too long"
                body = [ln for ln in lines[open_at[cid] + 1:n] if ln.strip() and not ln.strip().startswith("#")]
                code[cid] = code.get(cid, 0) + len(body)
            else:
                open_at[m.group(2)] = n
    assert all(n <= 6 for n in code.values()), code
