"""Tests for interpretability.py (Phase 7, looking inside): each function's key claim, under
real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_interpretability.py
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
    """Import interpretability.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("interpretability", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            ip = importlib.import_module("interpretability")
    finally:
        sys.modules.pop("interpretability", None)
        if saved is not None:
            sys.modules["interpretability"] = saved
    ns = SimpleNamespace(torch=lib, ip=ip, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== induction heads

def test_one_back_pattern(M):
    assert M.ip.one_back(4).tolist() == [[0, 0, 0, 0], [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]


def test_attend_is_causal_and_sums_to_one(M):
    torch, ip = M.torch, M.ip
    torch.manual_seed(0)
    w = ip.attend(torch.randn(5, 5))
    assert all(abs(s - 1) < 1e-5 for s in w.sum(dim=-1).tolist())
    assert all(w[t, s].item() == 0.0 for t in range(5) for s in range(t + 1, 5))


def test_previous_token_head_writes_the_token_before(M):
    ip = M.ip
    x, vocab = ip.one_hot(ip.harry_potter())
    _, prev_w, _ = ip.induction_circuit(x)
    prev = (prev_w @ x).argmax(dim=-1).tolist()
    # position t holds the token at t - 1 (position 0 has nothing before it: itself, "<s>")
    assert [vocab[i] for i in prev] == ["<s>", "<s>", "Harry", "Potter", "went", "home", "."]


def test_induction_head_completes_harry_potter(M):
    ip = M.ip
    word, weight = ip.predict_next(ip.harry_potter())
    assert word == "Potter" and weight > 0.99
    x, _ = ip.one_hot(ip.harry_potter())
    _, _, ind_w = ip.induction_circuit(x)
    assert ind_w[-1].argmax().item() == 2          # the last "Harry" looks at "Potter"


def test_running_example_copies_cat(M):
    # Alone, an induction head copies what followed the earlier "the": "cat", not "mat".
    word, weight = M.ip.predict_next(["<s>", "the", "cat", "sat", "on", "the"])
    assert word == "cat" and weight > 0.99


def test_no_earlier_match_spreads_attention(M):
    ip = M.ip
    x, _ = ip.one_hot(["<s>", "a", "b", "c"])
    _, _, ind_w = ip.induction_circuit(x)
    assert max(ind_w[-1].tolist()) < 0.3           # nothing to copy: an even spread over 4


def test_copying_works_on_meaningless_tokens(M):
    ip = M.ip
    for seed in range(3):
        first, second = ip.copy_accuracy(ip.repeated_random(8, seed))
        assert first == 0.0 and second == 1.0


def test_weak_strength_blurs_the_copy(M):
    _, strong = M.ip.predict_next(M.ip.harry_potter(), strength=10.0)
    _, weak = M.ip.predict_next(M.ip.harry_potter(), strength=1.0)
    assert weak < 0.5 < strong


# ================================================================== superposition

def test_directions_are_120_degrees_apart(M):
    ip = M.ip
    W = ip.spread_directions(3)
    assert [[round(v, 2) for v in r] for r in W.tolist()] == [[0.0, 1.0], [-0.87, -0.5], [0.87, -0.5]]
    G = ip.interference(W).tolist()
    for i in range(3):
        for j in range(3):
            assert abs(G[i][j] - (1.0 if i == j else -0.5)) < 1e-6


def test_one_feature_reads_back_exactly(M):
    torch, ip = M.torch, M.ip
    W = ip.spread_directions(3)
    for i in range(3):
        x = torch.zeros(3)
        x[i] = 1.0
        h = ip.embed(x, W)
        assert tuple(h.shape) == (2,)
        assert (h @ W.T).tolist()[i] > 0.99 and min((h @ W.T).tolist()) < -0.49   # raw: -0.5 leaks
        assert torch.allclose(ip.read_back(h, W), x, atol=1e-6)                 # ReLU drops it


def test_two_features_together_interfere(M):
    torch, ip = M.torch, M.ip
    W = ip.spread_directions(3)
    got = ip.read_back(ip.embed(torch.tensor([1.0, 1.0, 0.0]), W), W).tolist()
    assert [round(v, 4) for v in got] == [0.5, 0.5, 0.0]


def test_sparse_features_share_dense_ones_cannot(M):
    ip = M.ip
    W, two = ip.spread_directions(3), ip.keep_two()
    assert ip.expected_error(W, 0.05) < ip.expected_error(two, 0.05) / 10      # rare: superposition wins
    assert abs(ip.expected_error(two, 0.05) - 0.05) < 1e-6                     # dropping costs 1 whenever "code" is on
    assert ip.expected_error(W, 0.5) > ip.expected_error(two, 0.5)              # common: it loses
    assert abs(ip.expected_error(W, 0.5) - 0.5625) < 1e-4


def test_more_dimensions_more_room(M):
    ip = M.ip
    assert ip.max_overlap(2) > 0.95
    assert ip.max_overlap(1000) < 0.2


def test_random_directions_are_nearly_perpendicular_in_many_numbers(M):
    ip = M.ip
    assert ip.min_angle(2) < 5                               # 50 directions in 2 numbers: some nearly coincide
    assert 83 < ip.min_angle(1000) < 85
    assert ip.min_angle(10000) > 85                          # every pair 85-95 degrees apart
    assert abs(math.cos(math.radians(85)) - 0.087) < 1e-3    # "leaks under 0.09"


def test_superposition_arrows_shadow(M):
    torch, ip = M.torch, M.ip
    W, foot = ip.superposition_arrows()
    assert [round(v, 2) for v in foot.tolist()] == [0.43, 0.25]
    assert abs(((W[0] - foot) @ W[1]).item()) < 1e-6          # the drop meets French's line at a right angle
    assert abs((foot @ W[1]).item() + 0.5) < 1e-6              # the shadow is -0.5 along French


# ================================================================== sparse autoencoders

def test_sae_gives_one_unit_per_feature(M):
    torch, ip = M.torch, M.ip
    E, b, D = ip.toy_sae()
    names, h = ip.sae_inputs()
    f = ip.sae_encode(h, E, b)
    assert tuple(f.shape) == (4, 3)
    assert [[round(v, 4) for v in r] for r in f.tolist()] == [
        [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [0.5, 0.5, 0.0]]
    assert torch.allclose(ip.sae_decode(f[:3], D), h[:3], atol=1e-6)      # single features: exact


def test_l1_prefers_the_sparse_code(M):
    torch, ip = M.torch, M.ip
    _, _, D = ip.toy_sae()
    h, sparse, dense = ip.two_codes()
    assert torch.allclose(ip.sae_decode(sparse, D), h, atol=1e-5)
    assert torch.allclose(ip.sae_decode(dense, D), h, atol=1e-5)          # both rebuild exactly
    assert abs(ip.sae_loss(h, sparse, D).item() - 0.1) < 1e-5              # L1 = 1
    assert abs(ip.sae_loss(h, dense, D).item() - 0.4) < 1e-5               # L1 = 4
    assert abs(ip.sae_loss(h, dense, D, l1=0.0).item()) < 1e-5             # no penalty: no preference


def test_rebuild_error_counts(M):
    torch, ip = M.torch, M.ip
    E, b, D = ip.toy_sae()
    _, h = ip.sae_inputs()
    f = ip.sae_encode(h[3:], E, b)                                         # cat + French
    # rebuilds half of each: error = |0.5 (cat + French)|^2 = 0.25, plus L1 0.1 * 1
    assert abs(ip.sae_loss(h[3:], f, D).item() - (0.25 + 0.1)) < 1e-5


def test_steering_adds_the_feature_direction(M):
    torch, ip = M.torch, M.ip
    E, b, D = ip.toy_sae()
    _, h = ip.sae_inputs()
    cat = h[0:1]
    steered = ip.steer(cat, E, b, D, unit=0, value=5.0)
    assert torch.allclose(steered, 5 * D[0:1], atol=1e-5)
    assert ip.sae_encode(steered, E, b).tolist()[0][0] > 4.99
    french = ip.steer(h[1:2], E, b, D, unit=0, value=2.0)                  # add cat to French
    assert torch.allclose(french, h[1:2] + 2 * D[0:1], atol=1e-5)


# ================================================================== evals

def test_exact_match_depends_on_the_rule(M):
    ip = M.ip
    assert ip.exact_match(*ip.toy_benchmark()) == 0.6
    assert ip.exact_match(*ip.toy_benchmark(), normalize=False) == 0.2


def test_multiple_choice_accuracy(M):
    torch, ip = M.torch, M.ip
    scores = torch.tensor([[0.1, 2.0, 0.3, 0.0], [1.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 3.0]])
    gold = torch.tensor([1, 2, 3], dtype=torch.long)
    assert abs(ip.multiple_choice_accuracy(scores, gold) - 2 / 3) < 1e-6


def test_pass_at_k_values():
    ip = _load("torch").ip
    assert abs(ip.pass_at_k(5, 2, 1) - 0.4) < 1e-12                        # = c / n
    assert abs(ip.pass_at_k(5, 2, 2) - 0.7) < 1e-12                        # 1 - 3/10
    assert ip.pass_at_k(5, 4, 2) == 1.0                                     # only 1 failure
    assert ip.pass_at_k(5, 0, 3) == 0.0
    assert ip.pass_at_k(10, 3, 1) < ip.pass_at_k(10, 3, 5) < ip.pass_at_k(10, 3, 8)


def test_pass_at_k_matches_counting():
    """pass@k = the share of all k-sized picks from the n tries that contain a pass."""
    import itertools
    ip = _load("torch").ip
    n, c = 6, 2
    tries = [1] * c + [0] * (n - c)
    for k in range(1, n + 1):
        picks = list(itertools.combinations(tries, k))
        assert abs(ip.pass_at_k(n, c, k) - sum(any(p) for p in picks) / len(picks)) < 1e-12


def test_standard_error():
    ip = _load("torch").ip
    assert abs(ip.standard_error(0.8, 100) - 0.04) < 1e-12
    assert abs(ip.standard_error(0.8, 400) - 0.02) < 1e-12                  # 4x questions, half wobble
    assert ip.standard_error(1.0, 50) == 0.0
    assert abs(ip.standard_error(0.5, 14042) - math.sqrt(0.25 / 14042)) < 1e-12


def test_contamination_inflates():
    ip = _load("torch").ip
    assert abs(ip.contaminated_score(0.6, 0.3) - 0.72) < 1e-12
    assert ip.contaminated_score(0.6, 0.0) == 0.6


def test_paired_comparison_shrinks_the_error_bar():
    ip = _load("torch").ip
    a, b = ip.two_models()
    assert len(a) == len(b) == 100 and sum(a) == 80 and sum(b) == 83
    gap, se = ip.paired_standard_error(a, b)
    assert abs(gap - 0.03) < 1e-12
    assert abs(se - math.sqrt((0.07 - 0.03 ** 2) / 100)) < 1e-12 and round(se, 3) == 0.026
    unpaired = ip.unpaired_standard_error(0.8, 0.83, 100)
    assert round(unpaired, 3) == 0.055 and se < unpaired / 2
    assert ip.paired_standard_error([1, 0, 1], [1, 0, 1]) == (0.0, 0.0)   # identical answers: no wobble in the gap


# ================================================================== logit lens and probes

def test_final_norm_is_layernorm(M):
    torch, ip = M.torch, M.ip
    h = torch.tensor([[2.0, -2.0, 2.0, -2.0], [1.0, 3.0, 5.0, 7.0]])
    u = ip.final_norm(h)
    assert torch.allclose(u[0], torch.tensor([1.0, -1.0, 1.0, -1.0]), atol=1e-4)
    assert all(abs(m) < 1e-5 for m in u.mean(dim=-1).tolist())
    assert all(abs(v - 1) < 1e-3 for v in u.var(dim=-1, unbiased=False).tolist())


def test_logit_lens_sharpens_to_the_running_example(M):
    torch, ip = M.torch, M.ip
    W, H = ip.lens_toy()
    P = ip.logit_lens(H, W)
    assert tuple(P.shape) == (3, 3)
    assert all(abs(s - 1) < 1e-5 for s in P.sum(dim=-1).tolist())
    assert ip.lens_table(H, W) == [{"mat": 0.33, "rug": 0.33, "moon": 0.33},
                                   {"mat": 0.21, "rug": 0.58, "moon": 0.21},
                                   {"mat": 0.66, "rug": 0.24, "moon": 0.1}]
    logits = ip.final_norm(H) @ W.T
    assert torch.allclose(logits[1], torch.tensor([0.0, 1.0, 0.0]), atol=1e-4)
    assert torch.allclose(logits[2], torch.tensor([2.0, 1.0, 0.1]), atol=1e-4)


def test_lens_ignores_the_stream_size(M):
    torch, ip = M.torch, M.ip
    W, H = ip.lens_toy()
    assert torch.allclose(ip.logit_lens(10 * H, W), ip.logit_lens(H, W), atol=1e-4)   # LayerNorm first
    raw = torch.softmax(H @ W.T, dim=-1)                                               # skip it: too sure
    assert raw[2, 0].item() > 0.95 > 0.7 > ip.logit_lens(H, W)[2, 0].item()


def test_probe_reads_the_noun_label(M):
    torch, ip = M.torch, M.ip
    tokens, H, noun = ip.probe_data()
    assert [t for t, y in zip(tokens, noun.tolist()) if y == 1.0] == ["cat", "mat"]
    w, b = ip.train_probe(H, noun)
    assert tuple(w.shape) == (4,)
    assert ip.probe_accuracy(H, noun, w, b) == 1.0
    assert w.abs().argmax().item() == 3                       # it leans on number 4, the noun number
    w0, b0 = ip.train_probe(H, noun, steps=0)
    assert abs(ip.probe_accuracy(H, noun, w0, b0) - 4 / 6) < 1e-6   # untrained: says "no" to everything


# ================================================================== causal tracing

def test_clean_and_corrupted_runs(M):
    torch, ip = M.torch, M.ip
    X, W1, attn, W = ip.tracing_toy()
    a, p = ip.run(X, W1, attn, W)
    assert [round(v, 2) for v in p.tolist()] == [0.66, 0.24, 0.1]
    assert a[1].tolist() == [2.0, 0.0]
    bad = ip.corrupt(X, 1)
    assert [round(v, 2) for v in bad[1].tolist()] == [-1.0, 0.7] and X[1].tolist() == [2.0, 0.5]
    a_bad, p_bad = ip.run(bad, W1, attn, W)
    assert a_bad[1].tolist() == [0.0, 0.0]
    assert abs(p_bad[0].item() - 1 / (2 + math.e)) < 1e-6 and round(p_bad[1].item(), 2) == 0.58


def test_patching_finds_the_cause(M):
    torch, ip = M.torch, M.ip
    X, W1, attn, W = ip.tracing_toy()
    bad = ip.corrupt(X, 1)
    shares = ip.trace(X, bad, W1, attn, W)
    assert [round(v, 6) for v in shares] == [0.0, 1.0, 0.0, 0.0, 0.0]
    a_clean, _ = ip.run(X, W1, attn, W)
    _, p = ip.run(bad, W1, attn, W, patch=(1, 0.5 * a_clean[1]))   # half the activation back
    assert 0.2 < p[0].item() < 0.66 and 0 < ip.restored(p[0].item(), 0.66, 0.21) < 1


def test_restored_share():
    ip = _load("torch").ip
    assert ip.restored(0.66, 0.66, 0.21) == 1.0
    assert ip.restored(0.21, 0.66, 0.21) == 0.0
    assert abs(ip.restored(0.435, 0.66, 0.21) - 0.5) < 1e-12


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
STEP = {"induction-heads", "logit-lens", "superposition", "sparse-autoencoders", "circuit-tracing", "evals"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "interpretability.py"), encoding="utf-8") as f:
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
    with open(os.path.join(LEARN, "interpretability.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
