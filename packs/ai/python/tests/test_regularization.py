"""Tests for regularization.py (Phase 9, fighting memorization): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_regularization.py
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
    """Import regularization.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("regularization", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            F = importlib.import_module("torch.nn.functional")
            rg = importlib.import_module("regularization")
    finally:
        sys.modules.pop("regularization", None)
        if saved is not None:
            sys.modules["regularization"] = saved
    ns = SimpleNamespace(torch=lib, F=F, nn=lib.nn, rg=rg, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== dropout

def test_dropout_zeroes_and_scales(M):
    torch, rg = M.torch, M.rg
    x = torch.tensor([1.0, 2.0, 3.0, 4.0])
    out = rg.dropout(x, 0.5, keep=torch.tensor([1.0, 0.0, 0.0, 1.0]))
    assert out.tolist() == [2.0, 0.0, 0.0, 8.0]
    out = rg.dropout(x, 0.25, keep=torch.tensor([1.0, 1.0, 0.0, 1.0]))
    assert torch.allclose(out, torch.tensor([4 / 3, 8 / 3, 0.0, 16 / 3]))


def test_dropout_off_in_eval_and_at_p_zero(M):
    torch, rg = M.torch, M.rg
    x = torch.tensor([[1.0, -2.0], [3.0, 0.5]])
    assert torch.equal(rg.dropout(x, 0.5, training=False), x)
    assert torch.equal(rg.dropout(x, 0.0), x)


def test_dropout_random_mask_share_and_mean(M):
    torch, rg = M.torch, M.rg
    torch.manual_seed(0)
    x = torch.ones(20000)
    out = rg.dropout(x, 0.3)
    assert out.shape == x.shape
    assert abs(rg.dropped_share(out) - 0.3) < 0.02
    kept = out[out != 0]
    assert torch.allclose(kept, torch.full(kept.shape, 1 / 0.7))
    assert abs(out.mean().item() - 1.0) < 0.03             # the average survives


def test_average_over_masks_is_the_input(M):
    rg = M.rg
    for p in (0.5, 0.2):
        avg = rg.average_over_masks([2.0, 4.0, 6.0], p)
        assert all(abs(a - b) < 1e-5 for a, b in zip(avg, [2.0, 4.0, 6.0]))


def test_matches_nn_dropout(M):
    torch, nn, rg = M.torch, M.nn, M.rg
    layer = nn.Dropout(0.5)
    layer.train()
    torch.manual_seed(1)
    out = layer(torch.ones(4000))
    assert set(round(v, 4) for v in out.tolist()) <= {0.0, 2.0}
    assert abs(rg.dropped_share(out) - 0.5) < 0.04
    layer.eval()
    assert torch.equal(layer(torch.ones(5)), torch.ones(5))


# ================================================================== weight decay

def test_l2_penalty_and_its_gradient(M):
    torch, rg = M.torch, M.rg
    assert abs(rg.l2_penalty([3.0, -1.0], 0.1) - 0.5) < 1e-12        # 0.05 * (9 + 1)
    w = torch.tensor([3.0, -1.0], requires_grad=True)
    (0.1 / 2 * (w * w).sum()).backward()               # the penalty, written with tensors
    assert torch.allclose(w.grad, torch.tensor([rg.l2_grad(3.0, 0.1), rg.l2_grad(-1.0, 0.1)]))


def test_decay_step_shrinks_by_a_fixed_factor(M):
    rg = M.rg
    assert abs(rg.decay_step(2.0, 0.1, 0.1) - 1.98) < 1e-12
    w = 1.0
    for _ in range(100):
        w = rg.decay_step(w, 0.1, 0.1)
    assert abs(w - 0.99 ** 100) < 1e-12 and round(w, 2) == 0.37
    assert rg.decay_step(0.0, 0.1, 0.1) == 0.0                        # zero stays zero


def test_coupled_l2_decays_unevenly_adamw_evenly(M):
    rg = M.rg
    base = rg.noisy_run(10.0, rg.no_decay_step)
    assert round(base, 2) == 0.98 and round(rg.noisy_run(0.1, rg.no_decay_step), 2) == 0.98
    big, small = rg.noisy_run(10.0, rg.adam_l2_step), rg.noisy_run(0.1, rg.adam_l2_step)
    assert round(big, 2) == 0.96 and round(small, 2) == 0.17           # big gradients barely decay
    w_big, w_small = rg.noisy_run(10.0, rg.adamw_step), rg.noisy_run(0.1, rg.adamw_step)
    assert round(w_big, 2) == round(w_small, 2) == 0.80                # AdamW: the same pull
    assert abs(rg.pull_per_step(1.0, 0.1, 0.01, 10.0, coupled=False) - 0.001) < 1e-12
    assert abs(rg.pull_per_step(1.0, 0.1, 0.01, 10.0, coupled=True) - 0.0001) < 1e-12
    assert abs(rg.pull_per_step(1.0, 0.1, 0.01, 0.1, coupled=True) - 0.01) < 1e-12


def test_steps_match_torch_optimizers(M):
    torch = M.torch
    rg = M.rg
    grads = [0.5, -1.5, 2.0, 0.1]
    cases = [("AdamW", rg.adamw_step)]
    if M.name == "torch":
        cases.append(("Adam", rg.adam_l2_step))
    for name, step in cases:
        p = torch.nn.Parameter(torch.tensor([1.0]))
        opt = getattr(torch.optim, name)([{"params": [p], "weight_decay": 0.1}], lr=0.01, betas=(0.9, 0.999), eps=1e-8)
        w, m, v = 1.0, 0.0, 0.0
        for t, g in enumerate(grads, 1):
            p.grad = torch.tensor([g])
            opt.step()
            w, m, v = step(w, g, m, v, t, 0.01, 0.1)
            assert abs(p.item() - w) < 1e-5, (name, t)


def test_decay_groups_skip_biases_and_gains(M):
    torch, nn, rg = M.torch, M.nn, M.rg

    class Tiny(nn.Module):
        def __init__(self):
            super().__init__()
            self.fc = nn.Linear(3, 2)
            self.gain = nn.Parameter(torch.ones(2))          # a LayerNorm-style scale

    decay, no_decay = rg.decay_groups(Tiny())
    assert decay == ["fc.weight"]
    assert sorted(no_decay) == ["fc.bias", "gain"]


# ================================================================== label smoothing

def test_smooth_targets(M):
    torch, rg = M.torch, M.rg
    q = rg.smooth_targets(torch.tensor([0, 2]), 3, 0.1)
    assert q.shape == (2, 3)
    assert torch.allclose(q[0], torch.tensor([0.9 + 0.1 / 3, 0.1 / 3, 0.1 / 3]))
    assert torch.allclose(q.sum(dim=-1), torch.ones(2))
    assert torch.allclose(rg.smooth_targets(torch.tensor([1]), 4, 0.0), torch.tensor([[0.0, 1.0, 0.0, 0.0]]))


def test_smoothed_loss_matches_cross_entropy(M):
    torch, F, rg = M.torch, M.F, M.rg
    logits = torch.tensor([[2.0, 1.0, 0.1], [0.5, -1.0, 3.0]])
    targets = torch.tensor([0, 2])
    plain = F.cross_entropy(logits, targets)
    assert abs(rg.smoothed_loss(logits, targets, 0.0).item() - plain.item()) < 1e-5
    if M.name == "torch":
        ref = F.cross_entropy(logits, targets, label_smoothing=0.1)
        assert abs(rg.smoothed_loss(logits, targets, 0.1).item() - ref.item()) < 1e-5
    assert rg.smoothed_loss(logits, targets, 0.1).item() > plain.item()


def test_worked_example_numbers(M):
    rg = M.rg
    assert round(-math.log(0.66), 2) == 0.42
    assert round(rg.smoothed_loss_from_probs([0.66, 0.24, 0.10], 0, 0.1), 2) == 0.51
    sure = [0.998, 0.001, 0.001]
    assert round(-math.log(0.998), 3) == 0.002
    assert round(rg.smoothed_loss_from_probs(sure, 0, 0.1), 2) == 0.46
    q = [0.9 + 0.1 / 3, 0.1 / 3, 0.1 / 3]
    best = rg.best_loss(3, 0.1)
    assert abs(rg.smoothed_loss_from_probs(q, 0, 0.1) - best) < 1e-12
    assert round(best, 2) == 0.29 and best > 0
    for p in ([0.9, 0.05, 0.05], sure, [0.95, 0.025, 0.025]):     # q beats any other guess
        assert rg.smoothed_loss_from_probs(p, 0, 0.1) > best


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"dropout", "weight-decay", "label-smoothing"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "regularization.py"), encoding="utf-8") as f:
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
    """A page shows each region; keep them readable (<= 8 lines each)."""
    with open(os.path.join(LEARN, "regularization.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
