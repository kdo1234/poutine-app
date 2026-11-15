"""Tests for training_start.py (models course step 45: weight-init, vanishing-gradients,
lr-schedule; hardware course step 112: activation-checkpointing). The module is plain Python, so
the `M` fixture imports it under real PyTorch and under minitorch and both must agree exactly.

Run:  python -m pytest packs/ai/python/tests/test_training_start.py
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
PAGES = {"weight-init", "vanishing-gradients", "lr-schedule", "activation-checkpointing"}
MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")


def _load(backend):
    """Import training_start.py (and gpt2_reference.py) afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = {m: sys.modules.pop(m, None) for m in ("training_start", "gpt2_reference")}
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            ts = importlib.import_module("training_start")
            ref = importlib.import_module("gpt2_reference")
    finally:
        for m, mod in saved.items():
            sys.modules.pop(m, None)
            if mod is not None:
                sys.modules[m] = mod
    ns = SimpleNamespace(torch=lib, ts=ts, ref=ref, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== weight init

def test_variance_gain_by_hand(M):
    ts = M.ts
    assert ts.variance_gain(768, 1.0) == 768
    assert ts.variance_gain(128, 0.125) == 2.0 and ts.variance_gain(128, 0.0625) == 0.5
    assert abs(ts.variance_gain(128, ts.he_std(128), relu=True) - 1) < 1e-12


def test_init_rules(M):
    ts = M.ts
    assert abs(ts.xavier_std(768, 768) - 1 / math.sqrt(768)) < 1e-15
    assert ts.xavier_std(768, 3072) == math.sqrt(2 / (768 + 3072))
    assert ts.he_std(768) == math.sqrt(2 / 768)
    assert ts.gpt2_std(12) == 0.02 and abs(ts.gpt2_std(12, residual_proj=True) - 0.02 / math.sqrt(24)) < 1e-15


def test_activation_spreads_follow_the_gain(M):
    ts = M.ts
    fade, steady, blow = (ts.activation_stds(128, 8, s) for s in (0.0625, 1 / math.sqrt(128), 0.125))
    assert fade[-1] < 0.1 and blow[-1] > 10
    assert all(0.9 < v < 1.1 for v in steady)
    he = ts.activation_stds(128, 8, ts.he_std(128), relu=True)
    assert all(0.7 < v < 1.1 for v in he)
    # ReLU with the plain 1/sqrt(n) rule halves the variance each layer: it fades.
    assert ts.activation_stds(128, 8, 1 / math.sqrt(128), relu=True)[-1] < 0.15


def test_residual_stream_scaling(M):
    ts = M.ts
    assert ts.residual_stream_var(12, scaled=False) == 25
    for n in (1, 12, 48):
        assert abs(ts.residual_stream_var(n) - 2) < 1e-12        # the shrink keeps it depth-independent


def test_gpt2_reference_init_uses_those_stds():
    """gpt2_reference.init_weights: 0.02 everywhere, 0.02 / sqrt(2 n_layer) on c_proj (real torch)."""
    import torch
    M = _load("torch")
    torch.manual_seed(0)
    cfg = M.ref.GPTConfig(n_layer=12, n_embd=64, n_head=4, block_size=16)
    model = M.ref.GPT(cfg)
    for name, p in model.named_parameters():
        if name.endswith("c_proj.weight"):
            assert abs(p.std().item() - M.ts.gpt2_std(12, residual_proj=True)) < 0.0005
        elif name.endswith("c_fc.weight"):
            assert abs(p.std().item() - 0.02) < 0.002


# ================================================================== vanishing gradients

def test_sigmoid_slope(M):
    ts = M.ts
    assert ts.sigmoid(0.0) == 0.5 and ts.sigmoid_slope(0.0) == 0.25
    assert all(ts.sigmoid_slope(x) < 0.25 for x in (-3.0, -0.1, 0.1, 5.0))
    assert ts.sigmoid_slope(10.0) < 1e-4                         # saturated


def test_products(M):
    ts = M.ts
    assert ts.gradient_through([]) == 1.0
    assert ts.gradient_through([0.25] * 10) == 0.25 ** 10
    assert round(ts.gradient_through([1.25] * 10), 2) == 9.31
    assert ts.residual_factors([0.0, 0.02]) == [1.0, 1.02]


def test_sigmoid_chain_matches_autograd(M):
    torch, ts = M.torch, M.ts
    for depth, w in [(1, 1.0), (10, 1.0), (5, 3.0)]:
        x = torch.tensor([0.0], requires_grad=True)
        h = x
        for _ in range(depth):
            h = torch.sigmoid(h * w)
        h.sum().backward()
        out, g = ts.sigmoid_chain(depth, w)
        assert abs(h.item() - out) < 1e-6
        assert abs(x.grad.item() - g) <= 1e-5 * abs(g) + 1e-12


def test_clip_by_norm(M):
    ts = M.ts
    assert [round(v, 6) for v in ts.clip_by_norm([30.0, 40.0], 1.0)] == [0.6, 0.8]
    assert ts.clip_by_norm([0.3, 0.4], 1.0) == [0.3, 0.4]
    assert ts.clip_by_norm([0.0, 0.0], 1.0) == [0.0, 0.0]


# ================================================================== lr schedule

def test_schedule_matches_reference(M):
    ts, ref = M.ts, M.ref
    tc = ref.TrainConfig()
    for step in list(range(0, 2101, 7)) + [99, 100, 1050, 2000]:
        want = ref.get_lr(step, tc)
        got = ts.warmup_cosine(step, tc.learning_rate, tc.warmup_steps, tc.max_steps, tc.min_lr)
        assert abs(got - want) < 1e-15


def test_schedule_shape(M):
    ts = M.ts
    xs, ys = ts.lr_curve(3e-3, 100, 2000, 3e-4, range(0, 2001))
    assert ys[0] == 3e-5 and ys[99] == 3e-3 and ys[-1] == 3e-4
    assert all(a < b for a, b in zip(ys[:99], ys[1:100]))        # warmup climbs
    assert all(a >= b for a, b in zip(ys[99:], ys[100:]))        # decay never rises
    assert abs(ys[1050] - 0.00165) < 1e-12


def test_adam_first_step_is_full_size(M):
    ts = M.ts
    for g in (1e-3, 1.0, 50.0, -7.0):
        step = ts.adam_first_step(g, 3e-3)
        assert abs(abs(step) - 3e-3) < 1e-7 and (step < 0) == (g > 0)


def test_adam_first_step_matches_torch_adamw():
    """One real AdamW step (no weight decay) moves both parameters by the full lr."""
    import torch
    p = torch.nn.Parameter(torch.tensor([1.0, 1.0]))
    opt = torch.optim.AdamW([p], lr=3e-3, weight_decay=0.0)
    p.grad = torch.tensor([0.001, 50.0])
    opt.step()
    moved = (1.0 - p.detach()).tolist()
    M = _load("torch")
    assert all(abs(m + M.ts.adam_first_step(g, 3e-3)) < 1e-6 for m, g in zip(moved, (0.001, 50.0)))


# ================================================================== activation checkpointing

def test_activation_memory_gpt2_small(M):
    ts = M.ts
    per_block = ts.layer_activation_bytes(1024, 1, 768, 12)
    assert per_block == 1024 * 768 * 114                          # 34 + 5 * 12 * 1024 / 768 = 114
    assert ts.layer_input_bytes(1024, 1, 768) == 1572864
    assert ts.checkpointed_bytes(12, 1024, 1, 768, 12) == 12 * 1572864 + per_block
    assert ts.checkpointed_bytes(12, 1024, 8, 768, 12) == 8 * ts.checkpointed_bytes(12, 1024, 1, 768, 12)


def test_compute_and_segments(M):
    ts = M.ts
    assert ts.compute_cost(True) / ts.compute_cost(False) == 4 / 3
    assert min(range(1, 101), key=lambda k: ts.segment_memory(100, k)) == 10     # k = sqrt(n)
    assert ts.segment_memory(100, 10) == 20


@pytest.mark.parametrize("every", [1, 2, 3, 4, 5, 8, 16])
def test_checkpointed_backprop_same_gradient(M, every):
    ts = M.ts
    ws = [1.5, -0.7, 2.0, 0.9] * 4
    out1, g1, peak1, redo1 = ts.backprop_checkpointed(ws, 0.3, 1)
    out, g, peak, redo = ts.backprop_checkpointed(ws, 0.3, every)
    assert out == out1 and abs(g - g1) <= 1e-12 * abs(g1)
    assert peak1 == 16 and redo1 == 0
    kept = math.ceil(16 / every)
    assert redo == 16 - kept and peak == kept + min(every, 16) - 1


def test_checkpointed_gradient_by_finite_difference(M):
    ts = M.ts
    ws, x, eps = [1.2, -0.8, 1.7], 0.4, 1e-6
    _, g, _, _ = ts.backprop_checkpointed(ws, x, 2)
    f = lambda v: ts.backprop_checkpointed(ws, v, 2)[0]
    assert abs(g - (f(x + eps) - f(x - eps)) / (2 * eps)) < 1e-6


# ================================================================== markers

def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "training_start.py"), encoding="utf-8") as f:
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
    # lr-schedule's page shows gpt2_reference.get_lr (the Run-tab excerpt limit is 6 lines per id).
    assert seen == PAGES - {"lr-schedule"}


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 16 lines each)."""
    with open(os.path.join(LEARN, "training_start.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 16, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
