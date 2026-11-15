"""Tests for before_transformers.py (step 49, "Before transformers"): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_before_transformers.py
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
MODULES = ["before_transformers", "multimodal"]


def _load(backend):
    """Import the module afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = {n: sys.modules.pop(n) for n in MODULES if n in sys.modules}
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            bt = importlib.import_module("before_transformers")
            mm = importlib.import_module("multimodal")
    finally:
        for n in MODULES:
            sys.modules.pop(n, None)
        sys.modules.update(saved)
    ns = SimpleNamespace(torch=lib, bt=bt, mm=mm, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


def arr(t):
    return np.array(t.detach().tolist(), dtype=np.float64)


# ================================================================== entropy

def test_entropy_matches_the_formula(M):
    bt = M.bt
    p = [0.66, 0.24, 0.10]
    assert abs(bt.entropy(p).item() - -sum(x * math.log(x) for x in p)) < 1e-5   # 0.847 nats
    assert abs(bt.entropy([0.25] * 4).item() - math.log(4)) < 1e-5                  # a fair pick: log N
    assert abs(bt.entropy([1.0, 0.0, 0.0]).item()) < 1e-6                           # 0 log 0 = 0, no nan
    assert abs(bt.bits(bt.entropy([0.5, 0.5])) - 1.0) < 1e-6                        # a fair coin: 1 bit


def test_cross_entropy_is_entropy_plus_kl(M):
    bt = M.bt
    people, guess = bt.PEOPLE, bt.MODEL_GUESS
    ce = bt.cross_entropy(people, guess).item()
    assert abs(ce - (0.5 * -math.log(0.66) + 0.5 * -math.log(0.24))) < 1e-5          # 0.921
    assert abs(ce - (bt.entropy(people).item() + bt.kl(people, guess).item())) < 1e-6
    assert abs(bt.kl(people, guess).item() - 0.228) < 1e-3
    assert abs(bt.kl(people, people).item()) < 1e-6                                   # 0 when they match
    assert abs(bt.perplexity(ce) - math.exp(ce)) < 1e-9 and round(bt.perplexity(ce), 1) == 2.5


def test_one_hot_target_loss_is_the_cross_entropy_page_number(M):
    # With the real next word known for sure (mat), entropy is 0 and cross-entropy = KL = -log 0.66.
    bt = M.bt
    mat = [1.0, 0.0, 0.0]
    assert abs(bt.cross_entropy(mat, bt.MODEL_GUESS).item() - -math.log(0.66)) < 1e-5
    assert abs(bt.kl(mat, bt.MODEL_GUESS).item() - -math.log(0.66)) < 1e-5


def test_kl_is_never_negative_and_not_symmetric(M):
    torch, bt = M.torch, M.bt
    torch.manual_seed(0)
    for _ in range(20):
        p = torch.softmax(torch.randn(5), dim=-1)
        q = torch.softmax(torch.randn(5), dim=-1)
        assert bt.kl(p, q).item() >= -1e-6
    p, q = [0.8, 0.2], [0.5, 0.5]
    assert abs(bt.kl(p, q).item() - bt.kl(q, p).item()) > 0.01
    # The RLHF page's number: tuned 0.8 / 0.2 against frozen 0.5 / 0.5 is 0.193.
    assert round(bt.kl(p, q).item(), 3) == 0.193


# ================================================================== word2vec

def test_skipgram_pairs():
    import before_transformers as bt
    pairs = bt.skipgram_pairs(bt.SENTENCE, window=1)
    assert pairs[:4] == [("the", "cat"), ("cat", "the"), ("cat", "sat"), ("sat", "cat")]
    assert len(pairs) == 2 * (len(bt.SENTENCE) - 1)                                  # every adjacent pair, both ways
    assert [c for w, c in bt.skipgram_pairs(bt.SENTENCE, window=2) if w == "sat"] == ["the", "cat", "on", "the"]


def test_neighbour_prob_and_sgns_loss(M):
    bt = M.bt
    sat, cat, moon = [1.0, 2.0], [0.5, 1.0], [1.0, -1.0]
    s = lambda z: 1 / (1 + math.exp(-z))
    assert abs(bt.neighbour_prob(sat, cat).item() - s(2.5)) < 1e-6                   # 0.924
    assert abs(bt.neighbour_prob(sat, moon).item() - s(-1.0)) < 1e-6                 # 0.269
    loss = bt.sgns_loss(sat, cat, [moon]).item()
    assert abs(loss - (-math.log(s(2.5)) - math.log(1 - s(-1.0)))) < 1e-5            # 0.392
    # A fake neighbour that looks real costs more.
    assert bt.sgns_loss(sat, cat, [cat]).item() > loss


def test_analogy_excludes_its_inputs(M):
    bt = M.bt
    best, scores = bt.analogy(bt.TOY_VECTORS, "man", "king", "woman")
    assert best == "queen" and not {"man", "king", "woman"} & set(scores)
    allowed, scores = bt.analogy(bt.TOY_VECTORS, "man", "king", "woman", exclude=False)
    assert allowed == "woman" and scores["woman"] > scores["queen"]


# ================================================================== CNN

def test_conv2d_is_a_sliding_dot_product(M):
    torch, bt = M.torch, M.bt
    torch.manual_seed(0)
    image, kernel = torch.randn(5, 6), torch.randn(3, 3)
    out = bt.conv2d(image, kernel)
    assert tuple(out.shape) == (3, 4)
    img, k = arr(image), arr(kernel)
    expected = [[(img[i:i + 3, j:j + 3] * k).sum() for j in range(4)] for i in range(3)]
    np.testing.assert_allclose(arr(out), expected, atol=1e-5)
    assert tuple(bt.conv2d(image, kernel, stride=2).shape) == (2, 2)


def test_edge_filter_worked_example(M):
    bt = M.bt
    assert bt.conv2d(bt.EDGE_IMAGE, bt.EDGE_KERNEL).tolist() == [[0.0, 2.0, 0.0]] * 3
    assert bt.conv2d(bt.EDGE_IMAGE, bt.EDGE_KERNEL, stride=2).tolist() == [[0.0, 0.0], [0.0, 0.0]]  # stride 2 skips the edge


def test_matches_real_conv2d():
    import torch
    import torch.nn.functional as F
    import before_transformers as bt
    torch.manual_seed(1)
    image, kernels = torch.randn(3, 6, 6), torch.randn(4, 3, 3, 3)
    ours = bt.conv_layer(image, kernels, stride=1)
    np.testing.assert_allclose(arr(ours), arr(F.conv2d(image[None], kernels)[0]), atol=1e-4)
    ours2 = bt.conv_layer(image, kernels, stride=2)
    np.testing.assert_allclose(arr(ours2), arr(F.conv2d(image[None], kernels, stride=2)[0]), atol=1e-4)


def test_vit_patch_step_is_a_convolution_with_stride_equal_to_size(M):
    torch, bt, mm = M.torch, M.bt, M.mm
    torch.manual_seed(2)
    P, D = 2, 5
    image = torch.randn(4, 4, 3)                                    # (H, W, 3), as multimodal.patchify takes
    Wt = torch.randn(D, P * P * 3)                                  # a linear layer on flattened patches
    tokens = mm.patchify(image, P) @ Wt.T                           # (N, D)
    kernels = Wt.view(D, P, P, 3).permute(0, 3, 1, 2)               # the same weights as (D, 3, P, P) filters
    conv = bt.conv_layer(image.permute(2, 0, 1), kernels, stride=P)  # (D, 2, 2)
    np.testing.assert_allclose(arr(conv.view(D, -1).T), arr(tokens), atol=1e-4)


def test_pool_receptive_field_and_weights(M):
    torch, bt = M.torch, M.bt
    x = torch.tensor([[1.0, 3.0, 0.0, 0.0], [2.0, 0.0, 0.0, 5.0], [0.0, 0.0, 7.0, 0.0], [4.0, 0.0, 0.0, 0.0]])
    assert bt.max_pool(x).tolist() == [[3.0, 5.0], [4.0, 7.0]]
    assert [bt.receptive_field(n) for n in (1, 2, 3)] == [3, 5, 7]
    assert bt.conv_weights(3, 64, 3) == 1728                        # a 3 x 3 layer, 3 -> 64 channels


# ================================================================== RNN / LSTM

def test_rnn_step_and_run(M):
    torch, bt = M.torch, M.bt
    W, U, b = torch.tensor([[0.5]]), torch.tensor([[1.0]]), torch.zeros(1)
    xs = torch.tensor([[1.0], [0.0], [0.0]])
    out = bt.run_rnn(xs, W, U, b, torch.zeros(1))
    np.testing.assert_allclose(arr(out)[:, 0], bt.scalar_rnn([1, 0, 0]), atol=1e-6)
    np.testing.assert_allclose(bt.scalar_rnn([1, 0, 0]), [math.tanh(1), math.tanh(0.5 * math.tanh(1)),
                                                          math.tanh(0.5 * math.tanh(0.5 * math.tanh(1)))])


def test_memory_gradient_matches_autograd(M):
    torch, bt = M.torch, M.bt
    hs = bt.scalar_rnn([1, 0, 0, 0, 0])
    h1 = torch.tensor(hs[0], requires_grad=True)
    h = h1
    for _ in range(4):
        h = torch.tanh(0.5 * h)
    h.backward()
    assert abs(h1.grad.item() - bt.memory_gradient(hs)) < 1e-5
    assert round(bt.memory_gradient(bt.scalar_rnn([1, 0, 0])), 2) == 0.21
    assert bt.memory_gradient(bt.scalar_rnn([1] + [0] * 20)) < 0.5 ** 20              # vanishes


def test_lstm_cell_remembers_and_its_gradient_is_the_forget_gate(M):
    torch, bt = M.torch, M.bt
    p = bt.remember_first_params()
    cells = bt.run_lstm([1, 0, 0, 0, 0, 0], p)
    assert cells[0] > 0.9 and cells[-1] > 0.9                                          # the 1 is kept
    assert bt.scalar_rnn([1, 0, 0, 0, 0, 0])[-1] < 0.03                                # the RNN forgot it
    f = 1 / (1 + math.exp(-6))
    assert all(abs(b / a - f) < 1e-4 for a, b in zip(cells[1:], cells[2:]))            # x = 0: c <- f * c + ~0
    # Along the cell, d c_t / d c_{t-1} is the forget gate (these gates don't depend on c).
    c0 = torch.tensor([0.9], requires_grad=True)
    _, c1 = bt.lstm_step(torch.zeros(1), c0, torch.tensor([0.0]), p)
    c1.sum().backward()
    assert abs(c0.grad.item() - f) < 1e-5


def test_lstm_matches_torch_lstm_cell():
    import torch
    import before_transformers as bt
    torch.manual_seed(3)
    cell = torch.nn.LSTMCell(2, 3)
    Wi, Wh, b = cell.weight_ih.detach(), cell.weight_hh.detach(), (cell.bias_ih + cell.bias_hh).detach()
    # PyTorch stacks the gates as input, forget, candidate (g), output.
    p = {name: (Wh[k * 3:(k + 1) * 3], Wi[k * 3:(k + 1) * 3], b[k * 3:(k + 1) * 3])
         for k, name in enumerate(["i", "f", "g", "o"])}
    x, h, c = torch.randn(2), torch.randn(3), torch.randn(3)
    ours_h, ours_c = bt.lstm_step(h, c, x, p)
    ref_h, ref_c = cell(x[None], (h[None], c[None]))
    np.testing.assert_allclose(arr(ours_h), arr(ref_h[0]), atol=1e-5)
    np.testing.assert_allclose(arr(ours_c), arr(ref_c[0]), atol=1e-5)


# ================================================================== housekeeping

def test_everything_is_fast(M):
    bt = M.bt
    t0 = time.perf_counter()
    bt.conv_layer(M.torch.randn(3, 8, 8), M.torch.randn(4, 3, 3, 3))
    bt.run_lstm([1, 0] * 20, bt.remember_first_params())
    bt.analogy(bt.TOY_VECTORS, "man", "king", "woman")
    assert time.perf_counter() - t0 < 1.0


MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"entropy", "word2vec", "cnn", "rnn-lstm"}


def test_markers_well_formed_and_short():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "before_transformers.py"), encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not re.match(r"\s*#\s*</?concept:", line):
                continue
            m = MARKER.search(line)
            assert m and line.strip() == m.group(0), f"line {n}: {line!r}"
            closing, cid = m.group(1) == "/", m.group(2)
            assert cid in ids, f"line {n}: unknown concept id {cid!r}"
            if closing:
                assert stack and stack[-1][0] == cid, f"line {n}: unbalanced close {cid}"
                assert 1 < n - stack[-1][1] <= 25, f"line {n}: region {cid} empty or too long"
                stack.pop()
            else:
                assert not stack, f"line {n}: {cid} nested"
                stack.append((cid, n))
                seen.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert seen == PAGES
