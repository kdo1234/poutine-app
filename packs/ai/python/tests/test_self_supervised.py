"""Tests for self_supervised.py (step 37, "Learning without labels"): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_self_supervised.py
"""

import contextlib
import importlib
import math
import os
import re
import sys
import time
from types import SimpleNamespace

import numpy as np
import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import self_supervised.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("self_supervised", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            F = importlib.import_module("torch.nn.functional")
            ss = importlib.import_module("self_supervised")
    finally:
        sys.modules.pop("self_supervised", None)
        if saved is not None:
            sys.modules["self_supervised"] = saved
    ns = SimpleNamespace(torch=lib, F=F, ss=ss, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


def arr(t):
    return np.array(t.detach().tolist(), dtype=np.float64)


# ================================================================== masked prediction

def test_random_mask_hides_the_asked_share(M):
    torch, ss = M.torch, M.ss
    torch.manual_seed(0)
    for n, ratio, expect in ((4, 0.75, 3), (196, 0.75, 147), (10, 0.15, 2), (4, 0.0, 0)):
        hidden = ss.random_mask(n, ratio)
        assert tuple(hidden.shape) == (n,) and hidden.dtype == torch.bool
        assert int(hidden.long().sum().item()) == expect
    # Random: different calls hide different patches.
    masks = {tuple(ss.random_mask(16, 0.5).tolist()) for _ in range(5)}
    assert len(masks) > 1


def test_masked_loss_counts_only_hidden_patches(M):
    torch, ss = M.torch, M.ss
    target = torch.tensor([[5.0], [7.0], [6.0], [2.0]])
    guess = torch.tensor([[5.0], [6.0], [6.0], [4.0]])
    hidden = torch.tensor([False, True, True, True])
    loss = ss.masked_loss(guess, target, hidden)
    assert abs(loss.item() - 5 / 3) < 1e-6                         # (1 + 0 + 4) / 3
    # A wild guess for the VISIBLE patch changes nothing.
    wild = torch.tensor([[100.0], [6.0], [6.0], [4.0]])
    assert abs(ss.masked_loss(wild, target, hidden).item() - 5 / 3) < 1e-6
    # Per patch, the error is averaged over the patch's numbers.
    two = ss.masked_loss(torch.tensor([[0.0, 2.0]]), torch.tensor([[0.0, 0.0]]), torch.tensor([True]))
    assert abs(two.item() - 2.0) < 1e-6


def test_fill_with_average(M):
    torch, ss = M.torch, M.ss
    patches = torch.tensor([[5.0, 1.0], [7.0, 1.0], [6.0, 1.0], [2.0, 1.0]])
    hidden = torch.tensor([False, True, False, True])
    out = arr(ss.fill_with_average(patches, hidden))
    np.testing.assert_allclose(out, [[5, 1], [5.5, 1], [6, 1], [5.5, 1]])   # visible copied


# ================================================================== representation collapse

def test_copying_neighbours_is_enough_only_for_small_gaps(M):
    """PLAN §20.2: 15% hidden can be copied from neighbours; 75% can't."""
    torch, ss = M.torch, M.ss
    ramp = ss.ramp_picture()
    assert arr(ramp).tolist() == [[r + c for c in range(4)] for r in range(4)]
    # one hidden cell between visible ones on a ramp: copying is exact
    assert ss.copy_loss(ramp, ss.grid_mask([(1, 1)])).item() == 0.0
    torch.manual_seed(0)
    small = np.mean([ss.copy_loss(ramp, ss.random_mask(16, 0.15).view(4, 4)).item() for _ in range(200)])
    big = np.mean([ss.copy_loss(ramp, ss.random_mask(16, 0.75).view(4, 4)).item() for _ in range(200)])
    assert small < 0.35 and big > 1.8 and big > 5 * small


def test_masked_prediction_viz_grid(M):
    """The page's 4 x 4 error grid: visible (1, 1), (2, 2), (0, 3), (3, 0); corners cost 9."""
    torch, ss = M.torch, M.ss
    ramp = ss.ramp_picture()
    visible = [(1, 1), (2, 2), (0, 3), (3, 0)]
    hidden = ss.grid_mask([(r, c) for r in range(4) for c in range(4) if (r, c) not in visible])
    err = (ss.fill_from_neighbours(ramp, hidden) - ramp) ** 2 * hidden.float()
    assert arr(err).tolist() == [[9, 1, 1, 0], [1, 0, 0, 1], [1, 0, 0, 1], [0, 1, 1, 9]]
    assert abs(ss.copy_loss(ramp, hidden).item() - 26 / 12) < 1e-6
    # with nothing visible, copying can only guess 0
    everything = ss.grid_mask([(r, c) for r in range(4) for c in range(4)])
    assert arr(ss.fill_from_neighbours(ramp, everything)).max() == 0.0


def test_spread_penalty(M):
    torch, ss = M.torch, M.ss
    same = ss.collapsed_encoder(torch.zeros(3, 4))
    assert ss.spread_penalty(same).item() == 1.0                     # no spread at all: full penalty
    assert ss.spread_penalty(torch.tensor([[1.0], [2.0], [3.0]])).item() == 0.0   # spread 1: none
    half = torch.tensor([[0.5], [1.0], [1.5]])                       # spread 0.5
    assert abs(ss.spread_penalty(half).item() - 0.5) < 1e-6
    # its slope pushes the outputs apart
    z = torch.tensor([[0.5], [1.0], [1.5]], requires_grad=True)
    ss.spread_penalty(z).backward()
    g = arr(z.grad).ravel()
    assert g[0] > 0 and g[2] < 0                                      # descent moves 0.5 down, 1.5 up


def test_collapsed_encoder_matches_perfectly_but_contrastive_loss_catches_it(M):
    torch, ss = M.torch, M.ss
    x = torch.tensor([[1.0, 0.0, 3.0], [0.0, 2.0, 1.0]])
    same = ss.collapsed_encoder(x)
    assert tuple(same.shape) == (2, 2)
    assert ss.matching_loss(same, same).item() == 0.0              # "perfect", learned nothing
    for n in (2, 3):
        c = ss.collapsed_encoder(torch.zeros(n, 3))
        assert abs(ss.contrastive_loss(c, c).item() - math.log(n)) < 1e-5   # log N: no help
    # Distinct, matched views score lower than collapsed ones under the contrastive loss.
    a = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
    good = ss.contrastive_loss(a, a).item()
    assert abs(good - math.log(1 + math.exp(-1))) < 1e-5            # 0.313 < log 2 = 0.693
    assert good < math.log(2)


def test_matching_loss(M):
    torch, ss = M.torch, M.ss
    a = torch.tensor([[1.0, 2.0], [0.0, 0.0]])
    b = torch.tensor([[1.0, 0.0], [3.0, 4.0]])
    assert abs(ss.matching_loss(a, b).item() - (4 + 25) / 2) < 1e-6


def test_gradient_descent_on_matching_alone_collapses(M):
    torch, ss = M.torch, M.ss
    hist = ss.collapse_run(torch.tensor([1.0, 2.0, 3.0]), noise=0.5, w=1.0, lr=0.1, steps=20)
    ws = [h[0] for h in hist]
    np.testing.assert_allclose(ws[:3], [1.0, 0.8, 0.64], atol=1e-6)  # the worked example
    np.testing.assert_allclose([h[1] for h in hist[:2]], [1.0, 0.64], atol=1e-6)   # loss = w^2
    assert all(abs(h[2] - 2 * h[0]) < 1e-5 for h in hist)          # spread of outputs = 2w
    assert ws[-1] < 0.012 and hist[-1][1] < 2e-4 and hist[-1][2] < 0.03   # everything ~0
    assert all(x > y for x, y in zip(ws, ws[1:]))                  # shrinks every step


def test_ema_update(M):
    torch, ss = M.torch, M.ss
    assert abs(ss.ema_update(torch.tensor(1.0), torch.tensor(0.8)).item() - 0.998) < 1e-6
    t = torch.tensor([1.0, 0.0])
    for _ in range(100):
        t = ss.ema_update(t, torch.tensor([0.0, 1.0]))
    np.testing.assert_allclose(arr(t), [0.99 ** 100, 1 - 0.99 ** 100], atol=1e-5)   # 0.366 left
    same = ss.ema_update(torch.tensor([2.0]), torch.tensor([2.0]), decay=0.5)
    assert same.item() == 2.0                                      # nothing to catch up on


# ================================================================== JEPA

def test_jepa_worked_example(M):
    torch, ss = M.torch, M.ss
    visible, hidden = torch.tensor([[2.0, 1.0]]), torch.tensor([[2.0, -1.0]])
    one = torch.tensor([[1.0]])
    keeps_texture = torch.tensor([[1.0, 1.0]])
    shape_only = torch.tensor([[1.0, 0.0]])
    assert abs(ss.jepa_loss(visible, hidden, keeps_texture, one, keeps_texture).item() - 4.0) < 1e-6
    assert ss.jepa_loss(visible, hidden, shape_only, one, shape_only).item() == 0.0
    # An encoder that outputs 0 for everything also scores 0: collapse is still possible.
    zero = torch.tensor([[0.0, 0.0]])
    assert ss.jepa_loss(visible, hidden, zero, one, zero).item() == 0.0


def test_jepa_target_gets_no_gradient(M):
    torch, ss = M.torch, M.ss
    visible, hidden = ss.toy_pictures()
    enc = torch.tensor([[1.0, 1.0]], requires_grad=True)
    target_enc = torch.tensor([[1.0, 1.0]], requires_grad=True)
    ss.jepa_loss(visible, hidden, enc, torch.tensor([[1.0]]), target_enc).backward()
    assert target_enc.grad is None
    assert enc.grad is not None


def test_toy_pictures_hidden_texture_is_unpredictable(M):
    ss = M.ss
    visible, hidden = ss.toy_pictures()
    assert tuple(visible.shape) == (8, 2) and tuple(hidden.shape) == (8, 2)
    assert (visible[:, 0] == hidden[:, 0]).all().item()           # same shape in both parts
    assert abs(ss.best_pixel_loss(visible, hidden) - 1.0) < 1e-6  # texture always costs 1


def test_jepa_training_drops_texture_keeps_shape(M):
    ss = M.ss
    enc, pred, target_enc, history = ss.jepa_train(steps=20)
    assert len(history) == 21 and abs(history[0][0] - 2.0) < 1e-6
    losses = [h[0] for h in history]
    assert losses[-1] < 0.02 < 1.0                                 # below the pixel floor of 1
    assert all(x > y for x, y in zip(losses, losses[1:]))
    shape_w, texture_w = enc.view(-1).tolist()
    assert shape_w > 1.0 and abs(texture_w) < 0.05                 # learned what matters
    assert abs(target_enc[0, 1].item()) < 0.1 and target_enc[0, 0].item() > 1.0   # followed by EMA
    # Step 0 is the starting encoder, [1, 1].
    assert history[0][1:] == (1.0, 1.0)


# ================================================================== the whole file

def test_every_demo_is_fast(M):
    ss = M.ss
    t0 = time.perf_counter()
    ss.jepa_train(steps=20)
    ss.collapse_run(M.torch.tensor([1.0, 2.0, 3.0]), steps=20)
    assert time.perf_counter() - t0 < 1.0


MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
STEP = {"masked-prediction", "representation-collapse", "jepa"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "self_supervised.py"), encoding="utf-8") as f:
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
    """A page shows each region; keep them readable (<= 8 lines each)."""
    with open(os.path.join(LEARN, "self_supervised.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
