"""Tests for model_families.py (step 50, "Other model families"): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_model_families.py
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
    """Import model_families.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("model_families", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            mf = importlib.import_module("model_families")
    finally:
        sys.modules.pop("model_families", None)
        if saved is not None:
            sys.modules["model_families"] = saved
    ns = SimpleNamespace(torch=lib, mf=mf, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== BERT

def test_attention_masks(M):
    torch, mf = M.torch, M.mf
    gpt, bert = mf.attention_mask(6), mf.attention_mask(6, causal=False)
    assert tuple(gpt.shape) == (6, 6) and gpt.dtype == torch.bool
    assert mf.sees(gpt) == [1, 2, 3, 4, 5, 6] and sum(mf.sees(gpt)) == 21
    assert mf.sees(bert) == [6] * 6 and sum(mf.sees(bert)) == 36
    # GPT's row 0 sees only itself; the future (above the diagonal) is hidden.
    assert gpt[0].tolist() == [True, False, False, False, False, False]
    assert not gpt[2, 3].item() and bert[2, 3].item()
    assert mf.sees(mf.attention_mask(1)) == [1]                     # edge: one token


def test_bert_viz_matches_the_mask(M):
    """The page's matrix: the dashed (hidden) cells are exactly what GPT's mask hides."""
    mf = M.mf
    gpt = mf.attention_mask(6)
    hidden = [[r, c] for r in range(6) for c in range(6) if not gpt[r, c].item()]
    assert hidden == [[0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [1, 2], [1, 3], [1, 4], [1, 5],
                      [2, 3], [2, 4], [2, 5], [3, 4], [3, 5], [4, 5]]
    assert 36 - len(hidden) == 21


def test_mlm_fate_split(M):
    mf = M.mf
    assert mf.MLM_RATIO == 0.15 and mf.MLM_SPLIT == (0.8, 0.1, 0.1)
    assert [mf.mlm_fate(u) for u in (0.0, 0.79, 0.8, 0.89, 0.9, 0.999)] == \
        ["mask", "mask", "random", "random", "keep", "keep"]
    assert mf.mlm_counts(1000) == {"chosen": 150, "mask": 120, "random": 15, "keep": 15}


def test_mlm_corrupt(M):
    torch, mf = M.torch, M.mf
    torch.manual_seed(0)
    ids = torch.arange(4000) % 50
    inputs, chosen = mf.mlm_corrupt(ids, mask_id=99, vocab_size=50)
    assert tuple(inputs.shape) == (4000,) and inputs.dtype == torch.long and chosen.dtype == torch.bool
    n = int(chosen.long().sum().item())
    assert 500 < n < 700                                           # about 15% of 4000 = 600
    ins, orig, pick = inputs.tolist(), ids.tolist(), chosen.tolist()
    # Unchosen tokens are never touched.
    assert all(i == o for i, o, p in zip(ins, orig, pick) if not p)
    masked = sum(1 for i, p in zip(ins, pick) if p and i == 99)
    assert 0.7 < masked / n < 0.9                                   # about 80% become [MASK]
    assert all(0 <= i < 50 or i == 99 for i in ins)
    # Edge: ratio 0 chooses nothing and changes nothing.
    none_in, none_chosen = mf.mlm_corrupt(ids[:10], 99, 50, ratio=0.0)
    assert none_in.tolist() == ids[:10].tolist() and not any(none_chosen.tolist())


# ================================================================== VAE

def test_reparameterization(M):
    torch, mf = M.torch, M.mf
    mu = torch.tensor([1.0, 0.0], requires_grad=True)
    sigma = torch.tensor([0.5, 1.0], requires_grad=True)
    z = mf.sample_latent(mu, sigma, torch.tensor([2.0, -1.0]))
    assert z.tolist() == [2.0, -1.0]
    z.sum().backward()
    assert mu.grad.tolist() == [1.0, 1.0] and sigma.grad.tolist() == [2.0, -1.0]   # dz/dsigma = eps


def test_kl_to_standard_normal(M):
    torch, mf = M.torch, M.mf
    mu, sigma = torch.tensor([[1.0, 0.0]]), torch.tensor([[0.5, 1.0]])
    kl = mf.kl_to_standard_normal(mu, sigma)
    assert tuple(kl.shape) == (1,)
    assert abs(kl.item() - (0.125 - math.log(0.5))) < 1e-6         # 0.818, the worked example
    assert mf.kl_to_standard_normal(torch.tensor([0.0]), torch.tensor([1.0])).item() == 0.0
    # Shrinking the spread toward a point costs more and more.
    vals = mf.kl_curve([1.0, 0.5, 0.1, 0.01])
    assert vals[0] == 0.0 and all(a < b for a, b in zip(vals, vals[1:])) and vals[-1] > 4


def test_vae_viz_numbers(M):
    mf = M.mf
    sig = [0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 2.5, 3.0]
    assert [round(v, 3) for v in mf.kl_curve(sig)] == [1.808, 0.918, 0.318, 0.069, 0.0, 0.22, 0.807, 1.709, 2.901]
    assert [round(v, 3) for v in mf.kl_curve(sig, 1.0)] == [2.308, 1.418, 0.818, 0.569, 0.5, 0.72, 1.307, 2.209, 3.401]


def test_vae_loss(M):
    torch, mf = M.torch, M.mf
    x = torch.tensor([[1.0, 2.0], [0.0, 0.0]])
    x_hat = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
    mu, sigma = torch.zeros(2, 1), torch.ones(2, 1)
    assert abs(mf.vae_loss(x, x_hat, mu, sigma).item() - 2.5) < 1e-6       # (4 + 1) / 2, KL 0
    mu1 = torch.tensor([[1.0], [1.0]])
    assert abs(mf.vae_loss(x, x_hat, mu1, sigma).item() - 3.0) < 1e-6      # + 0.5 each


# ================================================================== GAN

def test_gan_losses_worked_example(M):
    torch, mf = M.torch, M.mf
    d_real = mf.discriminator(torch.tensor([3.0]), 1.0, -1.5)
    d_fake = mf.discriminator(torch.tensor([0.0]), 1.0, -1.5)
    assert round(d_real.item(), 2) == 0.82 and round(d_fake.item(), 2) == 0.18
    assert round(mf.d_loss(d_real, d_fake).item(), 2) == 0.40
    assert round(mf.g_loss(d_fake).item(), 2) == 1.70
    # A fooled discriminator (0.5 everywhere) gives both losses their balance values.
    half = torch.tensor([0.5])
    assert abs(mf.d_loss(half, half).item() - 2 * math.log(2)) < 1e-6
    assert abs(mf.g_loss(half).item() - math.log(2)) < 1e-6


def test_toy_gan_overshoots_and_swings_back(M):
    mf = M.mf
    hist = mf.toy_gan(steps=400)
    assert len(hist) == 401 and hist[0] == (0.0, 0.0, 0.0)
    b = [h[0] for h in hist]
    assert [round(v, 2) for v in b[::20]] == [0.0, 1.58, 3.01, 3.99, 4.51, 4.54, 4.13, 3.43, 2.71, 2.25,
                                             2.17, 2.43, 2.85, 3.25, 3.5, 3.54, 3.4, 3.15, 2.88, 2.71, 2.67]
    assert max(b) > 4.5 and min(b[100:]) < 2.2                      # circles 3, doesn't settle
    # A larger step settles near 3; starting on the answer never moves.
    assert abs(mf.toy_gan(steps=200, lr=0.5)[-1][0] - 3.0) < 0.05
    assert mf.toy_gan(steps=50, b=3.0)[-1] == (3.0, 0.0, 0.0)
    # A head-started discriminator makes the fake overshoot far past 3.
    assert max(h[0] for h in mf.toy_gan(w=5.0, c=-10.0)) > 9


def test_generator_gradient_points_toward_real(M):
    torch, mf = M.torch, M.mf
    fake = torch.tensor([0.0], requires_grad=True)
    mf.g_loss(mf.discriminator(fake, 1.0, -1.5)).backward()
    assert fake.grad[0].item() < 0                                  # descent moves the fake up


def test_every_demo_is_fast(M):
    t0 = time.perf_counter()
    M.mf.toy_gan(steps=200)
    M.mf.mlm_corrupt(M.torch.arange(200), 99, 200)
    assert time.perf_counter() - t0 < 1.0


# ================================================================== the whole file

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
STEP = {"bert", "vae", "gan"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "model_families.py"), encoding="utf-8") as f:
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
    with open(os.path.join(LEARN, "model_families.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
