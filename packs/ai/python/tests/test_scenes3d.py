"""Tests for scenes3d.py (step 38, "Scenes in 3D"): each function's key claim, under real PyTorch
and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_scenes3d.py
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
    """Import scenes3d.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("scenes3d", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            s3 = importlib.import_module("scenes3d")
    finally:
        sys.modules.pop("scenes3d", None)
        if saved is not None:
            sys.modules["scenes3d"] = saved
    ns = SimpleNamespace(torch=lib, s3=s3, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


def arr(t):
    return np.array(t.detach().tolist(), dtype=np.float64)


# ================================================================== camera projection

def test_projection_divides_by_depth(M):
    torch, s3 = M.torch, M.s3
    posts = torch.tensor([[2.0, 1.0, 4.0], [2.0, 1.0, 8.0], [0.0, 0.0, 3.0]])
    uv = arr(s3.project(posts, f=100.0))
    assert uv.shape == (3, 2)
    np.testing.assert_allclose(uv, [[50.0, 25.0], [25.0, 12.5], [0.0, 0.0]], atol=1e-5)
    # Scaling a point away from the camera along its line of sight doesn't move its pixel.
    np.testing.assert_allclose(arr(s3.project(posts * 3.0, f=100.0)), uv, atol=1e-4)


def test_similar_triangles_picture(M):
    """The camera page's side view: f = 1, a post top 1 up at depth 4 lands at v = 0.25, at depth
    8 at v = 0.125, and v / f = y / z."""
    torch, s3 = M.torch, M.s3
    uv = arr(s3.project(torch.tensor([[0.0, 1.0, 4.0], [0.0, 1.0, 8.0]]), f=1.0))
    np.testing.assert_allclose(uv[:, 1], [0.25, 0.125])
    np.testing.assert_allclose(uv[:, 1] / 1.0, [1 / 4, 1 / 8])


def test_ray_direction_inverts_projection(M):
    torch, s3 = M.torch, M.s3
    size, f = 8, 8.0
    for col, row in [(0, 0), (5, 2), (7, 7)]:
        d = s3.ray_direction(col, row, size, f)
        for depth in (1.0, 3.5):
            pix = arr(s3.to_pixels(s3.project((d * depth).view(1, 3), f), size))[0]
            np.testing.assert_allclose(pix, [col, row], atol=1e-4)


# ================================================================== alpha compositing

def test_composite_worked_example_and_order(M):
    torch, s3 = M.torch, M.s3
    red_glass_blue_wall = torch.tensor([[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]])
    pixel, light = s3.composite(red_glass_blue_wall, torch.tensor([0.5, 1.0]))
    np.testing.assert_allclose(arr(pixel), [0.5, 0.0, 0.5], atol=1e-6)
    assert abs(float(light)) < 1e-6
    # Order matters: the opaque wall in front hides the glass completely.
    pixel, _ = s3.composite(torch.tensor([[0.0, 0.0, 1.0], [1.0, 0.0, 0.0]]), torch.tensor([1.0, 0.5]))
    np.testing.assert_allclose(arr(pixel), [0.0, 0.0, 1.0], atol=1e-6)


def test_composite_edge_cases_and_shares(M):
    torch, s3 = M.torch, M.s3
    colors = torch.tensor([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])
    pixel, light = s3.composite(colors, torch.zeros(3))            # all clear: black, all light left
    np.testing.assert_allclose(arr(pixel), [0.0, 0.0, 0.0])
    assert abs(float(light) - 1.0) < 1e-6
    alphas = torch.tensor([0.5, 0.5, 1.0])
    pixel, light = s3.composite(colors, alphas)
    np.testing.assert_allclose(arr(pixel), [0.5, 0.25, 0.25], atol=1e-6)
    np.testing.assert_allclose(arr(s3.shares(alphas)), [0.5, 0.25, 0.25], atol=1e-6)
    # Shares plus the light left always add to 1.
    a = torch.tensor([0.3, 0.6, 0.2])
    _, left = s3.composite(colors, a)
    assert abs(float(s3.shares(a).sum()) + float(left) - 1.0) < 1e-6


# ================================================================== differentiable rendering

def test_blob_render(M):
    torch, s3 = M.torch, M.s3
    row = arr(s3.render_blob(5.0, 1.0))
    assert row.shape == (8,) and row.argmax() == 5 and abs(row[5] - 1.0) < 1e-6
    assert abs(row[4] - math.exp(-0.5)) < 1e-6 and abs(row[4] - row[6]) < 1e-6


def test_worked_example_one_pixel_step(M):
    # pixel = 0.5 * b, target 0.4, b = 0.2: slope -0.3; one step at learning rate 2 fixes it.
    torch = M.torch
    b = torch.tensor([0.2], requires_grad=True)
    loss = ((0.5 * b - 0.4) ** 2).sum()
    loss.backward()
    assert abs(loss.item() - 0.09) < 1e-6 and abs(b.grad.item() + 0.3) < 1e-6
    assert abs((b - 2.0 * b.grad).item() - 0.8) < 1e-6


def test_fit_blob_finds_the_target(M):
    torch, s3 = M.torch, M.s3
    target = s3.render_blob(5.0, 1.0)
    scene, losses = s3.fit_blob(target, center=3.0, brightness=0.5, steps=30)
    np.testing.assert_allclose(arr(scene), [5.0, 1.0], atol=1e-2)
    assert losses[0] > 1.0 and losses[-1] < 1e-3 and len(losses) == 30
    # No overlap, no slope: a blob far from the target just fades instead of moving over.
    far, far_losses = s3.fit_blob(target, center=0.0, steps=30)
    assert abs(far[0].item()) < 0.5 and far[1].item() < 0.1 and far_losses[-1] > 1.5


def test_hard_edges_give_no_slope(M):
    torch = M.torch
    center = torch.tensor(3.0, requires_grad=True)
    x = torch.arange(0, 8).float()
    box = ((x - center).abs() < 1.0).float()          # a hard-edged blob: comparisons have no slope
    assert not box.requires_grad                       # nothing for backpropagation to follow


# ================================================================== NeRF

def test_ray_through_the_fog_ball(M):
    torch, s3 = M.torch, M.s3
    origin = torch.zeros(3)
    alpha, color = s3.ray_opacities(s3.fog_ball, origin, torch.tensor([0.0, 0.0, 1.0]), 2.0, 6.0, 8)
    assert tuple(alpha.shape) == (8,) and tuple(color.shape) == (8, 3)
    expected = [0, 0, 1 - math.exp(-1), 1 - math.exp(-1), 1 - math.exp(-1), 1 - math.exp(-1), 0, 0]
    np.testing.assert_allclose(arr(alpha), expected, atol=1e-5)      # fog only for 3 < z < 5
    col, light = s3.render_ray(s3.fog_ball, origin, torch.tensor([0.0, 0.0, 1.0]), 2.0, 6.0, 8)
    assert abs(float(light) - math.exp(-4)) < 1e-5                   # e^-(density x fog length)
    np.testing.assert_allclose(arr(col), (1 - math.exp(-4)) * np.array([1.0, 0.2, 0.2]), atol=1e-5)
    # A ray that misses the ball sees nothing.
    col, light = s3.render_ray(s3.fog_ball, origin, torch.tensor([0.5, 0.0, 1.0]))
    np.testing.assert_allclose(arr(col), [0, 0, 0])
    assert abs(float(light) - 1.0) < 1e-6


def test_nerf_worked_example(M):
    torch, s3 = M.torch, M.s3
    red = torch.tensor([[1.0, 0.0, 0.0]] * 4)
    pixel, light = s3.composite(red, torch.tensor([0.0, 0.5, 0.5, 0.0]))
    assert abs(pixel[0].item() - 0.75) < 1e-6 and abs(float(light) - 0.25) < 1e-6
    assert 100 * 100 * 200 == 2_000_000


def test_render_image_and_field_shapes(M):
    torch, s3 = M.torch, M.s3
    img = arr(s3.render_image(s3.fog_ball, size=8, f=8.0))
    assert img.shape == (8, 8, 3)
    assert img[3:5, 3:5, 0].min() > 0.9 and img[0, 0, 0] < 1e-6        # the ball in the middle
    np.testing.assert_allclose(img, img[::-1], atol=1e-5)              # symmetric top-bottom
    torch.manual_seed(0)
    density, color = s3.TinyField()(torch.randn(64, 3))
    assert tuple(density.shape) == (64,) and tuple(color.shape) == (64, 3)
    assert (arr(density) >= 0).all() and ((arr(color) > 0) & (arr(color) < 1)).all()


# ================================================================== Gaussian splatting

def test_footprint_size_and_tilt(M):
    s3 = M.s3
    round_ = arr(s3.footprint(0.0, 0.0, 1.0, 1.0, 0.0, 9))
    assert abs(round_[4, 4] - 1.0) < 1e-6 and abs(round_[4, 5] - round_[3, 4]) < 1e-6
    long_ = arr(s3.footprint(0.0, 0.0, 3.0, 0.5, 0.0, 9))
    assert long_[4, 6] > 0.7 and long_[2, 4] < 0.01                    # wide along x, thin along y
    tilted = arr(s3.footprint(0.0, 0.0, 3.0, 0.5, math.pi / 2, 9))
    np.testing.assert_allclose(tilted, long_.T, atol=1e-5)             # a quarter turn: tall and thin
    diag = arr(s3.footprint(0.0, 0.0, 3.0, 0.5, math.pi / 4, 9))
    assert diag[2, 6] > 0.5 and diag[6, 6] < 0.01                      # up-right, not down-right


def test_splat_worked_example(M):
    torch, s3 = M.torch, M.s3
    a_front = 0.5 * 0.8
    pixel, _ = s3.composite(torch.tensor([[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]), torch.tensor([a_front, 1.0]))
    np.testing.assert_allclose(arr(pixel), [0.4, 0.0, 0.6], atol=1e-6)
    blob = s3.splat((0.0, 0.0, 4.0), (0.5, 0.5), 0.0, (1, 0, 0), 1.0)
    far = s3.splat((0.0, 0.0, 8.0), (0.5, 0.5), 0.0, (1, 0, 0), 1.0)
    # size 0.5 at depth 4 with f = 8 spreads over 1 pixel; at depth 8, half a pixel.
    near_row, far_row = arr(s3.splat_alpha(blob, 9, 8.0))[4], arr(s3.splat_alpha(far, 9, 8.0))[4]
    assert abs(near_row[5] - math.exp(-0.5)) < 1e-5 and abs(far_row[5] - math.exp(-2)) < 1e-5


def test_render_splats_sorts_by_depth(M):
    torch, s3 = M.torch, M.s3
    red = s3.splat((0.0, 0.0, 4.0), (1.0, 1.0), 0.0, (1, 0, 0), 1.0)
    blue = s3.splat((0.0, 0.0, 6.0), (2.0, 2.0), 0.0, (0, 0, 1), 1.0)
    img_a, _ = s3.render_splats([red, blue], 9)
    img_b, _ = s3.render_splats([blue, red], 9)                         # list order doesn't matter
    np.testing.assert_allclose(arr(img_a), arr(img_b), atol=1e-6)
    np.testing.assert_allclose(arr(img_a)[4, 4], [1.0, 0.0, 0.0], atol=1e-6)   # red is nearer
    red["center"] = torch.tensor([0.0, 0.0, 8.0])                      # now red is behind
    img_c, _ = s3.render_splats([red, blue], 9)
    np.testing.assert_allclose(arr(img_c)[4, 4], [0.0, 0.0, 1.0], atol=1e-6)


def test_splats_are_differentiable(M):
    torch, s3 = M.torch, M.s3
    s = s3.splat((0.3, 0.0, 4.0), (1.0, 0.5), 0.3, (0.5, 0.5, 0.5), 0.7)
    for key in ("center", "color", "opacity"):
        s[key] = s[key].detach().requires_grad_()
    image, _ = s3.render_splats([s])
    image.sum().backward()
    for key in ("center", "color", "opacity"):
        assert s[key].grad is not None and np.abs(arr(s[key].grad)).sum() > 0, key


def test_prune_and_split(M):
    torch, s3 = M.torch, M.s3
    splats = s3.demo_splats() + [s3.splat((0, 0, 5.0), (1, 1), 0, (0, 1, 0), 0.01)]
    assert len(s3.prune(splats)) == 2
    big = s3.splat((0.0, 0.0, 4.0), (2.0, 0.5), 0.0, (1, 0, 0), 0.9)
    left, right = s3.split(big)
    np.testing.assert_allclose(arr(left["center"]), [-1.0, 0.0, 4.0], atol=1e-6)
    np.testing.assert_allclose(arr(right["center"]), [1.0, 0.0, 4.0], atol=1e-6)
    np.testing.assert_allclose(arr(left["size"]), [1.0, 0.5], atol=1e-6)
    tilted = s3.split(s3.splat((0.0, 0.0, 4.0), (2.0, 0.5), math.pi / 2, (1, 0, 0), 0.9))
    np.testing.assert_allclose(arr(tilted[1]["center"]), [0.0, 1.0, 4.0], atol=1e-6)   # along its long side


# ================================================================== Fourier features

def test_fourier_features_values_and_shape(M):
    torch, s3 = M.torch, M.s3
    x, stripes = s3.stripes()
    feats = s3.fourier_features(x)
    assert tuple(feats.shape) == (16, 8)
    np.testing.assert_allclose(arr(feats[:4, 6]), [0, 1, 0, -1], atol=1e-6)   # speed 8: every 4 pixels
    np.testing.assert_allclose(arr(feats[:4, 7]), [1, 0, -1, 0], atol=1e-6)
    np.testing.assert_allclose(arr(feats[0]), [0, 1] * 4, atol=1e-6)          # x = 0: sines 0, cosines 1
    # the page's hand-made recipe draws the stripes exactly
    np.testing.assert_allclose(arr(0.5 - 0.5 * feats[:, 6] - 0.5 * feats[:, 7]), arr(stripes), atol=1e-6)
    # (N, d) input: every coordinate gets its own waves
    assert tuple(s3.fourier_features(torch.zeros(5, 3), 4).shape) == (5, 24)


def test_fourier_features_draw_sharp_detail(M):
    torch, s3 = M.torch, M.s3
    x, stripes = s3.stripes()
    line, raw_loss = s3.fit_row(x.view(-1, 1), stripes)
    assert round(raw_loss, 2) == 0.24 and round(line[0].item(), 2) == 0.32 and round(line[15].item(), 2) == 0.68
    fit, loss = s3.fit_row(s3.fourier_features(x), stripes)
    assert loss < 1e-3 and np.abs(arr(fit) - arr(stripes)).max() < 0.05
    # without the speed-8 pair, nothing repeats every 4 pixels: still blurry
    assert s3.fit_row(s3.fourier_features(x, 3), stripes)[1] > 0.15
    # a shifted fence is fine too: a sine and a cosine together can start anywhere
    shifted = torch.tensor([0.0, 1.0, 1.0, 0.0] * 4)
    assert s3.fit_row(s3.fourier_features(x), shifted)[1] < 1e-3
    # the viz's "Fourier" series
    assert [round(v, 2) for v in fit.tolist()][:4] == [-0.01, 0.0, 1.0, 1.0]


def test_tiny_field_with_fourier_features(M):
    torch, s3 = M.torch, M.s3
    torch.manual_seed(0)
    field = s3.TinyField(n_freqs=4)
    assert field.fc1.weight.shape[1] == 24
    density, color = field(torch.zeros(7, 3))
    assert tuple(density.shape) == (7,) and tuple(color.shape) == (7, 3)
    assert tuple(s3.render_image(field, size=4, n_samples=4).shape) == (4, 4, 3)


# ================================================================== the whole file

def test_every_demo_is_fast(M):
    s3 = M.s3
    t0 = time.perf_counter()
    s3.fit_blob(s3.render_blob(5.0, 1.0))
    s3.render_image(s3.fog_ball)
    s3.render_splats(s3.demo_splats())
    x, stripes = s3.stripes()
    s3.fit_row(s3.fourier_features(x), stripes)
    assert time.perf_counter() - t0 < 1.0


MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
STEP = {"camera-projection", "alpha-compositing", "differentiable-rendering", "fourier-features", "nerf", "gaussian-splatting"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "scenes3d.py"), encoding="utf-8") as f:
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
    with open(os.path.join(LEARN, "scenes3d.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
