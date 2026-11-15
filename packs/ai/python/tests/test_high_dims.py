"""Tests for high_dims.py (Phase 10, step 61: PCA, the curse of dimensionality, Bayesian
thinking): each function's key claim, under real PyTorch and under minitorch (the `M` fixture
below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_high_dims.py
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
    """Import high_dims.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("high_dims", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            hd = importlib.import_module("high_dims")
    finally:
        sys.modules.pop("high_dims", None)
        if saved is not None:
            sys.modules["high_dims"] = saved
    ns = SimpleNamespace(torch=lib, hd=hd, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


def close(a, b, tol=1e-4):
    return all(abs(x - y) < tol for x, y in zip(a, b))


# ================================================================== PCA

def test_pca_of_the_four_points(M):
    torch, hd = M.torch, M.hd
    mean, comps, sigmas = hd.pca(torch.tensor(hd.POINTS), 2)
    assert mean.tolist() == [5.0, 2.0]
    assert close(sigmas, [6.0, 2.0])
    r = 1 / math.sqrt(2)
    assert close(comps[:, 0].tolist(), [r, r]) and close(comps[:, 1].tolist(), [r, -r])
    assert close(hd.variance_shares(sigmas), [0.9, 0.1])
    assert abs((comps[:, 0] * comps[:, 1]).sum().item()) < 1e-5          # at right angles


def test_pca_matches_real_svd_on_random_data():
    """Against torch.linalg.svd (real torch only): same singular values, same directions up to sign."""
    import torch
    sys.modules.pop("high_dims", None)
    hd = importlib.import_module("high_dims")
    torch.manual_seed(0)
    X = torch.randn(30, 4) * torch.tensor([3.0, 2.0, 1.0, 0.5])
    _, comps, sigmas = hd.pca(X, 3)
    _, S, Vh = torch.linalg.svd(X - X.mean(dim=0), full_matrices=False)
    assert close(sigmas, S[:3].tolist(), 1e-3)
    for i in range(3):
        assert abs(abs((comps[:, i] * Vh[i]).sum().item()) - 1) < 1e-3


def test_reconstruction_error_is_the_dropped_variance(M):
    torch, hd = M.torch, M.hd
    X = torch.tensor(hd.POINTS)
    mean, comps, sigmas = hd.pca(X, 2)
    Z = hd.project(X, mean, comps[:, :1])
    assert close([z[0] for z in Z.tolist()], [3 * math.sqrt(2), -3 * math.sqrt(2), 0.0, 0.0])
    R = hd.reconstruct(Z, mean, comps[:, :1])
    assert close(R.view(-1).tolist(), [8, 5, 2, -1, 5, 2, 5, 2])
    assert abs(hd.squared_error(X, R) - sigmas[1] ** 2) < 1e-3                 # 4 = sigma_2^2
    full = hd.reconstruct(hd.project(X, mean, comps), mean, comps)
    assert hd.squared_error(X, full) < 1e-6                                    # keep all: exact


def test_scale_hijacks_pca_and_standardizing_fixes_it(M):
    torch, hd = M.torch, M.hd
    X = hd.rescaled(torch.tensor(hd.POINTS), 1, 10.0)
    _, comps, sigmas = hd.pca(X, 2)
    assert abs(comps[1, 0].item()) > 0.99                                      # PC1 ~ the y axis
    assert hd.variance_shares(sigmas)[0] > 0.99
    _, comps, sigmas = hd.pca(hd.standardize(X), 2)
    assert close(hd.variance_shares(sigmas), [0.9, 0.1])
    S = hd.standardize(X)
    assert close(S.mean(dim=0).tolist(), [0.0, 0.0]) and close((S * S).mean(dim=0).tolist(), [1.0, 1.0])


# ================================================================== curse of dimensionality

def test_volume_lives_in_the_shell_and_leaves_the_ball(M):
    hd = M.hd
    assert [round(hd.shell_share(d), 3) for d in (2, 10)] == [0.19, 0.651]
    assert hd.shell_share(100) > 0.9999
    assert round(hd.ball_share(2), 3) == 0.785 and round(hd.ball_share(3), 3) == 0.524
    assert round(hd.ball_share(10), 4) == 0.0025 and hd.ball_share(100) < 1e-69
    assert hd.ball_share(1) == pytest.approx(1.0)
    assert all(hd.ball_share(d + 1) < hd.ball_share(d) for d in range(1, 50))
    assert hd.grid_points(3) == 1000 and hd.grid_points(10) == 10 ** 10


def test_random_directions_are_nearly_orthogonal(M):
    hd = M.hd
    spreads = [hd.dot_spread(d) for d in (2, 10, 100, 1000)]
    assert spreads == sorted(spreads, reverse=True)
    for d, s in zip((10, 100, 1000), spreads[1:]):
        assert abs(s * math.sqrt(d) - 1) < 0.15                               # spread ~ 1/sqrt(d)
    assert round(spreads[-1], 3) == 0.034


def test_nearest_and_farthest_converge(M):
    hd = M.hd
    ratios = [hd.distance_contrast(d)[2] for d in (2, 10, 100, 1000)]
    assert ratios == sorted(ratios, reverse=True)
    assert ratios[0] > 5 and ratios[-1] < 0.15
    near, far, r = hd.distance_contrast(1000)
    assert near < far and abs((far - near) / near - r) < 1e-12
    assert hd.distance_contrast(50, seed=3) == hd.distance_contrast(50, seed=3)  # seeded


# ================================================================== Bayesian thinking

def test_base_rate_posterior(M):
    hd = M.hd
    p = hd.posterior(0.01, 0.95, 0.05)
    assert round(p, 3) == 0.161
    assert hd.counts_per(10000, 0.01, 0.95, 0.05) == pytest.approx((100, 95, 495))
    assert abs(95 / (95 + 495) - p) < 1e-12
    assert round(hd.posterior(p, 0.95, 0.05), 3) == 0.785                    # a second positive
    assert hd.posterior(0.5, 0.95, 0.05) == pytest.approx(0.95)               # even odds: 95%
    assert hd.posterior(0.0, 0.95, 0.05) == 0.0                               # impossible stays so
    assert hd.posterior(0.3, 0.6, 0.6) == pytest.approx(0.3)                  # useless test: no change


def test_beta_updates_and_intervals(M):
    hd = M.hd
    assert hd.beta_update(1, 1, 7, 3) == (8, 4)
    assert hd.beta_update(*hd.beta_update(1, 1, 3, 1), 4, 2) == hd.beta_update(1, 1, 7, 3)   # order-free
    assert round(hd.beta_mean(8, 4), 3) == 0.667 and hd.beta_mean(4, 1) == 0.8
    lo, hi = hd.credible_interval(8, 4)
    assert (round(lo, 2), round(hi, 2)) == (0.44, 0.86)
    lo2, hi2 = hd.credible_interval(71, 31)
    assert (round(lo2, 2), round(hi2, 2)) == (0.62, 0.77) and hi2 - lo2 < hi - lo
    lo3, hi3 = hd.credible_interval(1, 1)
    assert round(lo3, 2) == 0.05 and round(hi3, 2) == 0.95                     # flat prior


def test_weight_decay_is_a_gaussian_prior(M):
    hd = M.hd
    for w, std in ((2.0, 1.0), (0.5, 0.1), (-3.0, 2.0)):
        decay = 1 / std ** 2
        assert hd.neg_log_gaussian_prior(w, std) == pytest.approx(decay / 2 * w * w)


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"pca", "curse-of-dimensionality", "bayesian-thinking"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "high_dims.py"), encoding="utf-8") as f:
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


def test_excerpts_stay_within_six_code_lines():
    """The pack build caps each id at 6 real code lines summed over its regions."""
    with open(os.path.join(LEARN, "high_dims.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    counts, inside = {}, None
    for line in lines:
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            inside = None if m.group(1) else m.group(2)
            continue
        s = line.strip()
        if inside and s and not s.startswith("#"):
            counts[inside] = counts.get(inside, 0) + 1
    assert counts and max(counts.values()) <= 6, counts
