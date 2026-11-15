"""Tests for scaling_training.py (Phase 10, training at scale): each function's key claim, under
real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_scaling_training.py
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
    """Import scaling_training.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("scaling_training", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            st = importlib.import_module("scaling_training")
    finally:
        sys.modules.pop("scaling_training", None)
        if saved is not None:
            sys.modules["scaling_training"] = saved
    ns = SimpleNamespace(torch=lib, st=st, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== critical batch size

def test_steps_and_examples_follow_the_tradeoff(M):
    st = M.st
    for B in (1, 10, 100, 1000, 5000, 1e6):
        S, E = st.steps_needed(B, 10_000, 1000), st.examples_needed(B, 1e7, 1000)
        assert abs(st.tradeoff(S, 10_000, E, 1e7) - 1) < 1e-9
        assert abs(E / S - B) < 1e-6 * B                         # E = B * S
    assert st.steps_needed(1000, 10_000, 1000) == 20_000        # both twice the minimum
    assert st.examples_needed(1000, 1e7, 1000) == 2e7


def test_small_batches_scale_nearly_perfectly_big_ones_do_not(M):
    st = M.st
    s = lambda b: st.steps_needed(b, 10_000, 1000)
    assert s(20) / s(10) < 0.52                                   # doubling ~halves the steps
    assert s(20_000) / s(10_000) > 0.95                           # doubling barely helps
    assert s(1e9) > 10_000 and abs(s(1e9) - 10_000) < 1          # never below the minimum


def test_noise_scale_by_hand(M):
    torch, st = M.torch, M.st
    g = torch.tensor([[3.0, 0.0], [1.0, 2.0]])                   # G = [2, 1]; variances 1, 1
    assert abs(st.noise_scale(g) - 0.4) < 1e-6
    same = torch.tensor([[1.0, 2.0], [1.0, 2.0]])
    assert abs(st.noise_scale(same)) < 1e-9


def test_noise_scale_grows_as_the_loss_falls(M):
    st = M.st
    X, y = st.toy_data()
    assert X.shape == (8, 2) and y.shape == (8,)
    path = st.path_to_fit(X, y, (0.0, 0.5, 0.9, 0.99))
    losses = [st.loss(w, X, y) for w in path]
    scales = [st.noise_scale(st.per_example_grads(w, X, y)) for w in path]
    assert losses == sorted(losses, reverse=True)
    assert scales == sorted(scales) and scales[-1] > 100 * scales[0]
    assert [round(scales[0], 1), round(scales[2], 1), round(scales[3])] == [1.1, 4.9, 416]


def test_per_example_grads_match_autograd(M):
    torch, st = M.torch, M.st
    X, y = st.toy_data()
    w = torch.tensor([0.7, -0.2], requires_grad=True)
    ((X @ w - y) ** 2).mean().backward()
    mine = st.per_example_grads(w.detach(), X, y).mean(dim=0)
    assert torch.allclose(mine, w.grad, atol=1e-5)


def test_best_fit_is_the_least_squares_line(M):
    torch, st = M.torch, M.st
    X, y = st.toy_data()
    w = st.best_fit(X, y)
    G = st.per_example_grads(w, X, y).mean(dim=0)
    assert G.abs().max().item() < 1e-4                            # zero average gradient
    assert abs(w[0].item() - 1.5) < 0.2 and abs(w[1].item() - 0.5) < 0.2


def test_gpt3_batch_ramp(M):
    st = M.st
    assert st.batch_ramp(0) == 32_000 and st.batch_ramp(4e9) == 3_200_000
    assert st.batch_ramp(2e9) == (32_000 + 3_200_000) / 2
    assert st.batch_ramp(1e12) == 3_200_000


# ================================================================== muP

def test_mup_adam_lrs(M):
    st = M.st
    r = st.mup_adam_lrs(0.01, 256, 4096)
    assert r["input"] == 0.01 and abs(r["hidden"] - 0.000625) < 1e-15 and r["output"] == r["hidden"]
    assert st.mup_adam_lrs(0.01, 256, 256) == {"input": 0.01, "hidden": 0.01, "output": 0.01}


def test_output_init(M):
    st = M.st
    assert abs(st.output_init_std(256, 256) - 1 / 16) < 1e-15 and st.output_init_std(256, 256, mup=False) == 1 / 16
    assert abs(st.output_init_std(4096, 256) - 1 / 256) < 1e-15    # 1/sqrt(4096 * 16): 4x below usual
    assert st.output_init_std(4096, 256, mup=False) == 1 / 64


def test_first_adam_step_moves_output_by_lr_times_width(M):
    st = M.st
    for n in (8, 256, 1024, 4096):
        for k in (6, 8, 12):
            assert abs(st.first_step_change(n, 2.0 ** -k) - n * 2.0 ** -k) < 1e-4 * n * 2.0 ** -k


def test_best_lr_shifts_usually_and_stays_under_mup(M):
    st = M.st
    assert [st.best_lr(n) for n in (256, 1024, 4096)] == [2 ** -8, 2 ** -10, 2 ** -12]
    assert [st.best_lr(n, mup=True) for n in (64, 256, 1024, 4096)] == [2 ** -8] * 4
    assert st.best_lr(64) == 2 ** -6


def test_paper_constants():
    st = _load("torch").st
    assert abs(st.GPT3_LR[768] / st.GPT3_LR[4096] - 5.0) < 1e-9
    assert (st.MUP_PROXY_WIDTH, st.MUP_TARGET_WIDTH) == (256, 4096)


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "scaling_training.py"), encoding="utf-8") as f:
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
                found.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert found == {"critical-batch-size", "mup"}


def test_run_tab_excerpts_are_short():
    """The pack build shows at most 6 code lines per marker id, summed over its regions."""
    counts, current = {}, None
    with open(os.path.join(LEARN, "scaling_training.py"), encoding="utf-8") as f:
        for line in f:
            m = MARKER.search(line)
            if m and line.strip() == m.group(0):
                current = None if m.group(1) else m.group(2)
                continue
            if current and line.strip() and not line.strip().startswith("#"):
                counts[current] = counts.get(current, 0) + 1
    assert counts and all(n <= 6 for n in counts.values()), counts
