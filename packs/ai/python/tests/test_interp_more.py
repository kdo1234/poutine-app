"""Tests for interp_more.py (Phase 7, looking inside: linear representations, path and
attribution patching, attribution graphs, steering vectors), under real PyTorch and under
minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_interp_more.py
"""

import contextlib
import importlib
import os
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import interp_more.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("interp_more", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            im = importlib.import_module("interp_more")
    finally:
        sys.modules.pop("interp_more", None)
        if saved is not None:
            sys.modules["interp_more"] = saved
    ns = SimpleNamespace(torch=lib, im=im, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


def close(a, b, tol=1e-5):
    return all(abs(x - y) < tol for x, y in zip(a, b)) and len(a) == len(b)


# ================================================================== linear representations

def test_difference_of_means_finds_plural(M):
    torch, im = M.torch, M.im
    s, p, d = im.plural_toy()
    assert close(d.tolist(), [0.0, 2.0, 0.0])
    assert close(im.read(s, d).tolist(), [0.0, 2.0]) and close(im.read(p, d).tolist(), [4.0, 6.0])
    assert abs(im.threshold(p, s, d) - 3.0) < 1e-6


def test_read_and_add_on_unseen_words(M):
    torch, im = M.torch, M.im
    s, p, d = im.plural_toy()
    mat, mats = torch.tensor(im.MAT), torch.tensor(im.MATS)
    assert abs(im.read(mat, d).item() - 0.8) < 1e-5 and abs(im.read(mats, d).item() - 4.6) < 1e-5
    assert not im.is_plural(mat, p, s, d) and im.is_plural(mats, p, s, d)
    moved = mat + d
    assert close(moved.tolist(), [2.0, 2.4, 0.0]) and im.is_plural(moved, p, s, d)
    assert abs(im.read(moved, d).item() - 4.8) < 1e-5


def test_more_pairs_find_the_planted_direction(M):
    im = M.im
    cos = [im.found_vs_planted(n) for n in (2, 20, 200)]
    assert cos[0] < cos[1] < cos[2] and cos[2] > 0.85 and cos[0] < 0.5
    assert im.found_vs_planted(5, noise=0.0) > 0.999          # no noise: exact from any pairs


def test_days_on_a_circle(M):
    torch, im = M.torch, M.im
    assert [im.rotate_one_day(k) for k in range(7)] == [1, 2, 3, 4, 5, 6, 0]
    adding = [im.add_one_day(k) for k in range(7)]
    assert adding == [1, 2, 2, 3, 3, 4, 0]
    assert sum(a == (k + 1) % 7 for k, a in enumerate(adding)) == 3
    assert abs((im.day(3) ** 2).sum().item() - 1.0) < 1e-6


def test_mean_diff_shapes(M):
    torch, im = M.torch, M.im
    pos, neg = torch.tensor([[1.0, 1.0], [3.0, 1.0]]), torch.tensor([[0.0, 0.0]])
    assert im.mean_diff(pos, neg).tolist() == [2.0, 1.0]


# ================================================================== path / attribution patching

def test_clean_and_corrupted_metric(M):
    im = M.im
    a_c, a_b = im.heads_toy()
    assert abs(im.metric(a_c).item() - 3.0) < 1e-6 and abs(im.metric(a_b).item() - 0.15) < 1e-6


def test_true_patches_and_paths(M):
    im = M.im
    a_c, a_b = im.heads_toy()
    assert close(im.patch_effects(a_c, a_b), [3.0, 0.0, -0.15])
    direct, via_b, both = im.path_effects(a_c, a_b, 0)
    assert close([direct, via_b, both], [1.0, 2.0, 3.0])


def test_attribution_misses_the_switched_off_path(M):
    im = M.im
    a_c, a_b = im.heads_toy()
    est = im.attribution(im.metric, a_c, a_b).tolist()
    assert close(est, [1.0, 0.0, -0.15])              # A1: 1 of 3; A3 exact (linear)


def test_attribution_exact_for_a_small_linear_patch(M):
    im = M.im
    a_c, a_b = im.heads_toy()
    mild = im.toward(a_c, a_b, 0.1)                   # A1 = 1.8: B still on in both runs
    assert close(mild.tolist(), [1.8, 1.0, 0.05])
    assert close(im.attribution(im.metric, a_c, mild).tolist(), im.patch_effects(a_c, mild), 1e-4)
    assert close(im.patch_effects(a_c, mild), [0.5, 0.0, -0.015], 1e-4)


def test_attribution_on_a_linear_metric_matches_everywhere(M):
    torch, im = M.torch, M.im
    f = lambda a: a @ torch.tensor([1.0, -2.0, 0.5])
    a_c, a_b = torch.tensor([1.0, 2.0, 3.0]), torch.tensor([0.0, 0.0, 0.0])
    assert close(im.attribution(f, a_c, a_b).tolist(), [1.0, -4.0, 1.5])


# ================================================================== attribution graphs

def test_graph_forward_and_logits(M):
    im = M.im
    g = im.graph_toy()
    f1, f2, logits = im.run_graph(*g)
    assert f1.tolist() == [2.0, 0.0] and f2.tolist() == [2.0, 0.0]
    assert close(logits.tolist(), [3.4, 0.0])


def test_edges_and_pruning(M):
    im = M.im
    graph = im.graph_edges(*im.graph_toy())
    assert abs(graph[("Dallas", "Austin")] - 0.4) < 1e-6
    kept = im.prune(graph, 0.5)
    assert {k: round(v, 6) for k, v in kept.items()} == {
        ("Dallas", "Texas"): 2.0, ("Texas", "say Austin"): 2.0,
        ("capital", "say Austin"): 1.0, ("say Austin", "Austin"): 3.0}
    assert ("capital", "say Sacramento") not in graph        # off feature: not a node


def test_edges_function(M):
    torch, im = M.torch, M.im
    acts, D = torch.tensor([2.0, 0.0, 1.0]), torch.tensor([[1.0, 0.0], [5.0, 5.0], [0.5, -1.0]])
    assert im.edges(acts, D, torch.tensor([1.0, 1.0])).tolist() == [2.0, 0.0, -0.5]


def test_swap_texas_for_california(M):
    im = M.im
    _, f2, logits = im.run_graph(*im.graph_toy(), clamp1=[0.0, 2.0])
    assert f2.tolist() == [0.0, 2.0] and close(logits.tolist(), [0.4, 3.0])


def test_error_node_is_largest_near_the_bend(M):
    torch, im = M.torch, M.im
    err = im.error_node(torch.tensor([0.0, 2.0, -2.0])).tolist()
    assert abs(err[0] - 0.1386) < 1e-3 and err[1] < 1e-4 and err[2] < 1e-4


# ================================================================== steering vectors

def test_steering_sweep(M):
    im = M.im
    h, love, hate, W = im.steer_toy()
    v = love - hate
    assert close(v.tolist(), [0.0, 0.0, 1.0, -1.0])
    assert close(im.steer_logits(h, v, W, 0).tolist(), [2.25, 2.0, 1.85, 0.0, 0.0])
    assert close(im.steer_logits(h, v, W, 2).tolist(), [2.25, 2.0, 3.05, 2.0, -2.0])
    assert close(im.steer_logits(h, v, W, 8).tolist(), [2.25, 2.0, 6.65, 8.0, -8.0])
    assert [im.top_word(h, v, W, k) for k in (0, 2, 8)] == ["mat", "cozy", "love"]
    shares = [im.sensible_share(h, v, W, k) for k in (0, 2, 8)]
    assert shares[0] > shares[1] > shares[2] and shares[2] < 0.25
    assert im.top_word(h, v, W, -2) == "mat" and im.top_word(h, v, W, -3) == "hate"   # the other way


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "interp_more.py"), encoding="utf-8") as f:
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
    assert found == {"linear-representations", "path-patching", "attribution-graphs", "steering-vectors"}
