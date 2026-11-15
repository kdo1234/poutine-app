"""Tests for modern_llms.py: each function's key claim, under real PyTorch and under
minitorch (the `B` fixture in conftest.py runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_modern_llms.py
"""

import math

import numpy as np
from lesson_backends import close


def arr(t):
    return np.array(t.detach().tolist(), dtype=np.float64)


# ================================================================== LoRA

def test_lora_output_is_wx_plus_bax(B):
    torch, nn, ml = B.torch, B.nn, B.ml
    torch.manual_seed(0)
    base = nn.Linear(6, 5)
    layer = ml.LoRALinear(base, r=2, alpha=4.0)
    x = torch.randn(3, 6)
    assert torch.allclose(layer(x), base(x))                     # B = 0: starts unchanged
    with torch.no_grad():
        layer.B.copy_(torch.randn(5, 2))
    W, b, A, Bm = arr(base.weight), arr(base.bias), arr(layer.A), arr(layer.B)
    expected = arr(x) @ W.T + b + 2.0 * (arr(x) @ A.T @ Bm.T)    # scale = alpha / r = 2
    np.testing.assert_allclose(arr(layer(x)), expected, atol=1e-5)
    # Folding the correction into W gives the same layer.
    merged = arr(layer.merged_weight())
    np.testing.assert_allclose(arr(x) @ merged.T + b, expected, atol=1e-5)


def test_lora_trains_only_a_and_b(B):
    torch, nn, ml = B.torch, B.nn, B.ml
    torch.manual_seed(0)
    layer = ml.LoRALinear(nn.Linear(4, 4), r=1)
    with torch.no_grad():
        layer.B.copy_(torch.ones(4, 1))
    layer(torch.randn(2, 4)).sum().backward()
    assert layer.base.weight.grad is None and layer.base.bias.grad is None
    assert layer.A.grad is not None and layer.B.grad is not None


def test_lora_param_savings(B):
    ml = B.ml
    assert ml.lora_param_counts(4, 4, 1) == (16, 8)
    full, lora = ml.lora_param_counts(4096, 4096, 8)
    assert full == 16777216 and lora == 65536 and lora / full < 0.004


# ================================================================== distillation

def test_distillation_loss_zero_iff_student_copies_teacher(B):
    torch, ml = B.torch, B.ml
    teacher = torch.tensor([[3.0, 1.0, 0.2], [0.0, 2.0, -1.0]])
    assert abs(ml.distillation_loss(teacher.clone(), teacher).item()) < 1e-6
    # Adding a constant to a row's logits does not change its distribution.
    assert abs(ml.distillation_loss(teacher + 5.0, teacher).item()) < 1e-5
    student = torch.zeros(2, 3, requires_grad=True)
    loss = ml.distillation_loss(student, teacher, temperature=2.0)
    assert loss.item() > 0
    # Matches the formula T^2 * mean KL(softmax(t/T) || softmax(s/T)).
    t = np.exp(arr(teacher) / 2) / np.exp(arr(teacher) / 2).sum(-1, keepdims=True)
    kl = (t * np.log(t / (1 / 3))).sum(-1).mean() * 4
    assert close(loss.item(), kl, 1e-5)
    # The gradient pulls the student's logits toward the teacher's ranking.
    loss.backward()
    g = arr(student.grad)
    assert g[0, 0] < 0 and g[1, 1] < 0          # raise the teacher's top tokens


def test_temperature_softens_the_teacher(B):
    torch, F = B.torch, B.F
    teacher = torch.tensor([3.0, 1.0, 0.2])
    top = [F.softmax(teacher / T, dim=-1)[0].item() for T in (1.0, 2.0, 4.0)]
    assert top[0] > top[1] > top[2] > 1 / 3


# ================================================================== mixture of experts

def test_moe_routes_each_token_to_exactly_k_distinct_experts(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    moe = ml.MoE(n_embd=4, n_experts=6, top_k=2)
    idx, gates, probs = moe.route(torch.randn(10, 4))
    assert tuple(idx.shape) == (10, 2)
    assert all(len(set(row)) == 2 for row in idx.tolist())
    np.testing.assert_allclose(arr(gates).sum(-1), 1.0, atol=1e-6)
    # The chosen experts are the router's two highest scores.
    p = arr(probs)
    for row, chosen in zip(p, idx.tolist()):
        assert set(chosen) == set(np.argsort(-row)[:2].tolist())
    np.testing.assert_allclose(arr(ml.expert_load(idx, 6)).sum(), 1.0, atol=1e-6)


def test_moe_output_is_shared_plus_gated_sum(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    moe = ml.MoE(n_embd=4, n_experts=3, top_k=2, n_shared=1)
    x = torch.randn(1, 5, 4)
    out = arr(moe(x)).reshape(5, 4)
    flat = x.view(5, 4)
    idx, gates, _ = moe.route(flat)
    for n in range(5):
        expected = arr(moe.shared[0](flat[n:n + 1]))[0]
        for slot in range(2):
            e = idx[n, slot].item()
            expected = expected + gates[n, slot].item() * arr(moe.experts[e](flat[n:n + 1]))[0]
        np.testing.assert_allclose(out[n], expected, atol=1e-5)
    total, active = ml.moe_param_counts(moe)
    per_expert = sum(p.numel() for p in moe.experts[0].parameters())
    assert total - active == (3 - 2) * per_expert


def test_balance_measure(B):
    torch, ml = B.torch, B.ml
    even_idx = torch.tensor([[0], [1], [2], [3]])
    uniform = torch.full((4, 4), 0.25)
    assert close(ml.load_balance_loss(uniform, even_idx, 4).item(), 1.0)      # balanced: 1
    all_zero = torch.zeros(4, 1, dtype=torch.long)
    one_hot = torch.tensor([[1.0, 0.0, 0.0, 0.0]] * 4)
    assert close(ml.load_balance_loss(one_hot, all_zero, 4).item(), 4.0)      # collapsed: E


def test_bias_adjustment_rebalances_without_gradients(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    moe = ml.MoE(n_embd=4, n_experts=4, top_k=1)
    x = torch.randn(32, 4)
    moe.balance_bias = torch.tensor([1.0, 0.0, 0.0, 0.0])   # probs are < 1: expert 0 always wins
    assert arr(ml.expert_load(moe.route(x)[0], 4)).tolist() == [1.0, 0.0, 0.0, 0.0]
    weights_before = arr(moe.router.weight)
    for _ in range(40):                                     # only the bias rule, no training
        idx, _, _ = moe.route(x)
        ml.update_balance_bias(moe, idx, gamma=0.05)
    load = arr(ml.expert_load(moe.route(x)[0], 4))
    assert load.max() <= 0.5 and (load > 0).sum() >= 3, load   # from 1.0 on expert 0
    np.testing.assert_array_equal(arr(moe.router.weight), weights_before)
    # The bias only changes WHICH experts are chosen; gate weights still come from probs.
    idx, gates, probs = moe.route(x)
    np.testing.assert_allclose(arr(gates), 1.0, atol=1e-6)  # top_k = 1: the one gate is 1


# ================================================================== latent attention

def test_latent_attention_is_low_rank_multi_head_attention(B):
    """MLA's keys are up_k(down(x)), i.e. an ordinary key projection whose matrix is the
    product W_uk @ W_down. Build that ordinary attention and compare."""
    torch, ml, ref = B.torch, B.ml, B.ref
    torch.manual_seed(0)
    mla = ml.LatentAttention(n_embd=8, n_head=2, d_latent=3)
    mha = ref.CausalSelfAttention(ref.GPTConfig(n_embd=8, n_head=2, dropout=0.0)).eval()
    with torch.no_grad():
        mha.q_proj.weight.copy_(mla.q_proj.weight)
        mha.k_proj.weight.copy_(mla.up_k.weight @ mla.down.weight)
        mha.v_proj.weight.copy_(mla.up_v.weight @ mla.down.weight)
        mha.c_proj.weight.copy_(mla.c_proj.weight)
        for lin in (mha.q_proj, mha.k_proj, mha.v_proj, mha.c_proj):
            lin.bias.copy_(torch.zeros(8))
    x = torch.randn(2, 6, 8)
    with torch.no_grad():
        np.testing.assert_allclose(arr(mla(x)), arr(mha(x)), atol=1e-5)


def test_latent_cache_matches_full_and_is_smaller(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    mla = ml.LatentAttention(n_embd=8, n_head=2, d_latent=3)
    x = torch.randn(1, 7, 8)
    with torch.no_grad():
        full = mla(x)
        cache = {}
        parts = [mla(x[:, :3], cache)] + [mla(x[:, t:t + 1], cache) for t in range(3, 7)]
    np.testing.assert_allclose(arr(torch.cat(parts, dim=1)), arr(full), atol=1e-5)
    assert tuple(cache["latent"].shape) == (1, 7, 3)            # 3 numbers per token
    assert cache["latent"].numel() < 2 * 7 * 8                   # vs full keys + values
    sizes = ml.kv_cache_numbers(1000, 1, 32, 128, n_kv_head=8, d_latent=512)
    assert sizes["latent"] < sizes["gqa"] < sizes["full"]
    assert sizes["full"] // sizes["latent"] == 16


# ================================================================== sparse attention

def test_sparse_attention_keeps_top_k_keys(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    T = 8
    q, k, v = torch.randn(T, 4), torch.randn(T, 4), torch.randn(T, 4)
    out, w = ml.sparse_attention(q, k, v, top_k=3)
    W = arr(w)
    scores = arr(q) @ arr(k).T / 2.0
    for t in range(T):
        kept = set(np.nonzero(W[t])[0].tolist())
        assert len(kept) == min(3, t + 1)                         # at most k, causal
        assert kept == set(np.argsort(-scores[t, :t + 1])[:3].tolist())   # the best ones
    np.testing.assert_allclose(W.sum(-1), 1.0, atol=1e-6)
    np.testing.assert_allclose(arr(out), W @ arr(v), atol=1e-5)


def test_sparse_attention_with_k_equal_t_is_dense(B):
    torch, ml, F = B.torch, B.ml, B.F
    torch.manual_seed(0)
    q, k, v = torch.randn(5, 4), torch.randn(5, 4), torch.randn(5, 4)
    out, _ = ml.sparse_attention(q, k, v, top_k=5)
    dense = ml.causal_attention(q.view(1, 1, 5, 4), k.view(1, 1, 5, 4), v.view(1, 1, 5, 4))
    np.testing.assert_allclose(arr(out), arr(dense).reshape(5, 4), atol=1e-5)


# ================================================================== linear attention

def test_linear_attention_recurrent_matches_quadratic(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    q, k, v = torch.randn(9, 4), torch.randn(9, 4), torch.randn(9, 3)
    for decay in (1.0, 0.8):
        quad = ml.linear_attention_quadratic(q, k, v, decay)
        rec, S = ml.linear_attention_recurrent(q, k, v, decay)
        np.testing.assert_allclose(arr(rec), arr(quad), atol=1e-4, rtol=1e-5)
        assert tuple(S.shape) == (4, 3)


def test_linear_attention_state_size_is_constant(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    shapes = set()
    for T in (2, 10, 50):
        _, S = ml.linear_attention_recurrent(torch.randn(T, 4), torch.randn(T, 4), torch.randn(T, 3))
        shapes.add(tuple(S.shape))
    assert shapes == {(4, 3)}
    x = torch.tensor([-2.0, 0.0, 1.5])
    assert (ml.feature_map(x) > 0).all().item()
    np.testing.assert_allclose(arr(ml.feature_map(x)), [math.exp(-2.0), 1.0, 2.5], atol=1e-6)


# ================================================================== multi-token prediction

def test_mtp_loss_is_the_sum_of_shifted_losses(B):
    torch, ml, F = B.torch, B.ml, B.F
    torch.manual_seed(0)
    heads = ml.MultiTokenHeads(n_embd=4, vocab_size=6, n_future=3)
    idx = torch.tensor([[0, 1, 2, 3, 4, 5, 0, 1]], dtype=torch.long)
    logits = heads(torch.randn(1, 8, 4))
    assert len(logits) == 3 and all(tuple(lg.shape) == (1, 8, 6) for lg in logits)
    manual = sum(F.cross_entropy(logits[d - 1][0, :8 - d], idx[0, d:]).item() for d in (1, 2, 3))
    assert close(ml.mtp_loss(logits, idx).item(), manual, 1e-5)


def test_mtp_head_d_targets_the_token_d_ahead(B):
    torch, ml = B.torch, B.ml
    idx = torch.tensor([[0, 1, 2, 3, 4, 5]], dtype=torch.long)
    T, V = 6, 6
    perfect = []
    for d in (1, 2, 3):                                  # logits that "know" token t + d
        rows = [[10.0 if v == idx[0, min(t + d, T - 1)].item() else 0.0 for v in range(V)]
                for t in range(T)]
        perfect.append(torch.tensor([rows]))
    assert ml.mtp_loss(perfect, idx).item() < 0.01
    shifted_wrong = [perfect[0], perfect[0], perfect[0]]  # heads 2, 3 predicting t + 1
    assert ml.mtp_loss(shifted_wrong, idx).item() > 10


# ================================================================== speculative decoding

def toy_tables(torch):
    target = torch.tensor([[0.5, 0.3, 0.1, 0.1], [0.1, 0.6, 0.2, 0.1],
                           [0.2, 0.2, 0.5, 0.1], [0.4, 0.1, 0.1, 0.4]])
    draft = torch.tensor([[0.25, 0.25, 0.25, 0.25], [0.3, 0.3, 0.2, 0.2],
                          [0.1, 0.3, 0.3, 0.3], [0.5, 0.2, 0.2, 0.1]])
    return target, draft


def test_speculative_first_token_distribution_is_exactly_the_target(B):
    torch, ml = B.torch, B.ml
    target, draft = toy_tables(torch)
    for row in range(4):
        np.testing.assert_allclose(arr(ml.first_token_distribution(target[row], draft[row])),
                                   arr(target[row]), atol=1e-6)


def test_speculative_sampling_matches_target_over_many_samples(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    target, draft = toy_tables(torch)
    n, first, second, lengths = 3000, np.zeros(4), np.zeros((4, 4)), []
    for _ in range(n):
        out = ml.speculative_step([0], ml.bigram(draft), ml.bigram(target), k=2)
        assert 1 <= len(out) <= 3
        lengths.append(len(out))
        first[out[0]] += 1
        if len(out) >= 2:
            second[out[0], out[1]] += 1
    T = arr(target)
    np.testing.assert_allclose(first / n, T[0], atol=0.03)
    # The second token, given the first, also follows the target's bigram table.
    for a in range(4):
        if second[a].sum() > 200:
            np.testing.assert_allclose(second[a] / second[a].sum(), T[a], atol=0.06)
    assert np.mean(lengths) > 1.3                    # more than one token per target pass


def test_expected_tokens_per_round(B):
    ml = B.ml
    assert close(ml.expected_tokens_per_round(0.8, 4), 1 + 0.8 + 0.64 + 0.512 + 0.4096)
    assert ml.expected_tokens_per_round(1.0, 4) == 5.0
    assert ml.expected_tokens_per_round(0.0, 4) == 1.0


# ================================================================== Muon

def test_newton_schulz_is_approximately_orthogonal(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    for shape in ((4, 4), (3, 6), (6, 3)):
        G = torch.randn(*shape)
        s = np.linalg.svd(arr(ml.newton_schulz(G)), compute_uv=False)
        assert s.min() > 0.6 and s.max() < 1.25, s          # Muon's quintic: roughly 1
        exact = arr(ml.newton_schulz(G, steps=40, coeffs=ml.CUBIC_COEFFS))
        np.testing.assert_allclose(np.linalg.svd(exact, compute_uv=False), 1.0, atol=1e-3)
        # Same directions as G: U V^T from G's SVD.
        U, _, Vt = np.linalg.svd(arr(G), full_matrices=False)
        np.testing.assert_allclose(exact, U @ Vt, atol=1e-3)


def test_muon_update_moves_evenly_in_every_direction(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    W = torch.zeros(4, 4)
    grad = torch.tensor([[5.0, 0, 0, 0], [0, 0.5, 0, 0], [0, 0, 0.05, 0], [0, 0, 0, 0.005]])
    W1, m = ml.muon_update(W, grad, torch.zeros(4, 4), lr=0.1)
    np.testing.assert_allclose(arr(m), arr(grad))
    step = np.abs(np.diag(arr(W1)))
    assert step.max() / step.min() < 2.0                 # the raw gradient spans a 1000x range


def test_qk_clip_caps_the_largest_score(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    Wq, Wk, x = torch.randn(4, 4) * 5, torch.randn(4, 4) * 5, torch.randn(3, 4)
    Wq2, Wk2, before = ml.qk_clip(Wq, Wk, x, tau=10.0)
    assert before > 10.0
    _, _, after = ml.qk_clip(Wq2, Wk2, x, tau=10.0)
    assert close(after, 10.0, 1e-4)
    # Below the threshold nothing changes.
    Wq3, Wk3, _ = ml.qk_clip(Wq2, Wk2, x, tau=1000.0)
    assert torch.equal(Wq3, Wq2) and torch.equal(Wk3, Wk2)


# ================================================================== reasoning

def test_majority_vote_and_accuracy(B):
    ml = B.ml
    assert ml.majority_vote([7, 12, 7, 9, 7]) == 7
    assert ml.majority_vote(["a", "b"]) == "a"           # tie: first seen
    assert close(ml.majority_accuracy(0.6, 1), 0.6)
    accs = [ml.majority_accuracy(0.6, n) for n in (1, 5, 25)]
    assert accs[0] < accs[1] < accs[2]
    assert ml.majority_accuracy(0.4, 25) < 0.4           # voting amplifies a wrong majority too


# ================================================================== Scaling laws

def test_scaling_loss_falls_with_size_and_data_but_not_below_E(B):
    ml = B.ml
    losses = [ml.scaling_loss(n, 20 * n) for n in (1e8, 1e9, 1e10, 1e11)]
    assert all(a > b for a, b in zip(losses, losses[1:]))
    assert losses[-1] > ml.CHINCHILLA["E"]


def test_compute_optimal_gives_20_tokens_per_parameter_and_recovers_chinchilla(B):
    ml = B.ml
    n, d = ml.compute_optimal(ml.training_flops(70e9, 1.4e12))
    assert math.isclose(n, 70e9, rel_tol=1e-9) and math.isclose(d, 1.4e12, rel_tol=1e-9)
    assert math.isclose(ml.training_flops(n, d), 6 * 70e9 * 1.4e12, rel_tol=1e-9)


def test_each_size_wins_only_in_its_budget_range(B):
    ml = B.ml
    sizes = (1e8, 1e9, 1e10)
    winner = {c: min(sizes, key=lambda n: ml.loss_at_compute(n, c)) for c in (1e19, 1e21, 1e23)}
    assert winner == {1e19: 1e8, 1e21: 1e9, 1e23: 1e10}
    # The scaling-laws page's budget line: 1e21 operations gives 2.62, 2.34, 2.42.
    assert [round(ml.loss_at_compute(n, 1e21), 2) for n in sizes] == [2.62, 2.34, 2.42]
    assert math.isclose(ml.loss_at_compute(70e9, ml.training_flops(70e9, 1.4e12)),
                        ml.scaling_loss(70e9, 1.4e12), rel_tol=1e-12)


# ================================================================== Weight quantization

def test_quantize_blockwise_matches_the_page(B):
    torch, ml = B.torch, B.ml
    w = torch.tensor([0.25, -1.4, 0.62, 0.13])
    q, scales = ml.quantize_blockwise(w, bits=4, block=4)
    assert np.allclose(arr(scales), [[0.2]], atol=1e-6)
    assert arr(q).tolist() == [[1.0, -7.0, 3.0, 1.0]]
    assert np.allclose(arr(ml.dequantize_blockwise(q, scales, 4)), [0.2, -1.4, 0.6, 0.2], atol=1e-6)


def test_quantization_error_is_at_most_half_a_step(B):
    torch, ml = B.torch, B.ml
    torch.manual_seed(0)
    w = torch.randn(100)
    q, scales = ml.quantize_blockwise(w, bits=4, block=32)
    back = ml.dequantize_blockwise(q, scales, 100)
    step = arr(scales).repeat(32)[:100]
    assert (np.abs(arr(back) - arr(w)) <= step / 2 + 1e-6).all()
    assert arr(q).min() >= -7 and arr(q).max() <= 7


def test_quantized_bytes(B):
    ml = B.ml
    assert math.isclose(ml.quantized_bytes(32, bits=4, block=32, scale_bits=16), 32 * 0.5 + 2)
