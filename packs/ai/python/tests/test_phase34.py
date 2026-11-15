"""Tests for the Phase 3-4 files: sft.py, preference.py, modern_swaps.py (and the marker
check for modern_llms.py, whose behaviour is tested in test_modern_llms.py).

Every test runs twice: under real PyTorch and under minitorch (the numpy torch the app
uses). Run:  python -m pytest packs/ai/python/tests/test_phase34.py
"""

import math
import os
import re

import pytest
from lesson_backends import LEARN, close, known_concept_ids  # noqa: F401  (B is a conftest fixture)


# ================================================================== sft.py

@pytest.fixture(scope="module")
def chat_setup(B):
    base_tok = B.sft.toy_tokenizer()
    base = B.sft.tiny_gpt(base_tok.vocab_size)
    return base, B.sft.ChatTokenizer(base_tok)


def test_toy_tokenizer_round_trips(B):
    tok = B.sft.toy_tokenizer()
    assert tok.vocab_size == 17 and tok.eot_id == 16
    text = "who is juliet ?"
    assert tok.decode(tok.encode(text)) == text


def test_chat_tokens_are_single_new_ids(B, chat_setup):
    _, tok = chat_setup
    assert tok.vocab_size == 20
    assert (tok.user_id, tok.assistant_id, tok.end_id) == (17, 18, 19)
    text = B.sft.format_chat("who is romeo ?", "a montague .")
    ids = tok.encode(text)
    assert ids[0] == tok.user_id and ids[-1] == tok.end_id
    assert ids.count(tok.assistant_id) == 1
    assert tok.decode(ids) == text
    # Ordinary words can never produce a special id.
    assert max(tok.encode("who is it ?")) < 17


def test_add_token_rows_keeps_old_model(B, chat_setup):
    base, tok = chat_setup
    torch = B.torch
    torch.manual_seed(0)
    big = B.sft.add_token_rows(base, 3)
    assert big.wte.weight is big.lm_head.weight
    assert tuple(big.wte.weight.shape) == (20, 8)
    idx = torch.tensor([tok.base.encode("who is romeo ?")], dtype=torch.long)
    with torch.no_grad():
        old, _ = base.eval()(idx)
        new, _ = big.eval()(idx)
    assert torch.allclose(new[:, :, :17], old, atol=1e-5)   # old tokens: same logits


def test_loss_mask_zeroes_non_assistant_tokens(B, chat_setup):
    _, tok = chat_setup
    torch, F = B.torch, B.F
    x, y = B.sft.build_batch(tok, B.sft.QA_PAIRS, pad_id=tok.base.eot_id)
    # Targets: -1 on every prompt position and on padding; the reply ends with <|end|>.
    for q, a in B.sft.QA_PAIRS:
        xs, ys = B.sft.build_example(tok, q, a)
        n_prompt = len(tok.encode(B.sft.format_chat(q)))
        assert ys[:n_prompt - 1] == [-1] * (n_prompt - 1)
        assert ys[n_prompt - 1:] == tok.encode(a) + [tok.end_id]
        assert len(xs) == len(ys)
    torch.manual_seed(0)
    logits = torch.randn(x.size(0), x.size(1), tok.vocab_size, requires_grad=True)
    loss = B.sft.masked_lm_loss(logits, y)
    # Same number as PyTorch's built-in ignore_index.
    V = tok.vocab_size
    builtin = F.cross_entropy(logits.view(-1, V), y.view(-1), ignore_index=-1)
    assert close(loss.item(), builtin.item())
    # Masked positions get exactly zero gradient: they do not influence training at all.
    loss.backward()
    g = logits.grad.abs().sum(dim=-1)                  # (B, T)
    masked = (y == -1)
    assert g[masked].sum().item() == 0.0
    assert (g[~masked] > 0).all().item()


def test_three_sft_steps_lower_the_masked_loss(B, chat_setup):
    base, tok = chat_setup
    torch = B.torch
    torch.manual_seed(0)
    model = B.sft.add_token_rows(base, 3)
    x, y = B.sft.build_batch(tok, B.sft.QA_PAIRS, pad_id=tok.base.eot_id)
    opt = torch.optim.AdamW([{"params": list(model.parameters()), "weight_decay": 0.0}],
                            lr=1e-2, betas=(0.9, 0.95), eps=1e-8)
    losses = [B.sft.sft_step(model, opt, x, y) for _ in range(3)]
    assert losses[0] > losses[1] > losses[2], losses
    reply = B.sft.chat(model, tok, "who is juliet ?")   # untrained: any words, but it stops
    assert isinstance(reply, str) and len(reply.split()) <= 8


# ================================================================== preference.py

def test_sigmoid_and_bradley_terry(B):
    torch, pf = B.torch, B.pf
    x = torch.linspace(-6, 6, 13)
    assert torch.allclose(pf.sigmoid(x), torch.sigmoid(x), atol=1e-6)
    assert pf.sigmoid(torch.tensor(0.0)).item() == 0.5
    p = pf.bradley_terry_prob(torch.tensor(2.0), torch.tensor(1.0)).item()
    assert close(p, 1 / (1 + math.exp(-1.0)))
    shifted = pf.bradley_terry_prob(torch.tensor(102.0), torch.tensor(101.0)).item()
    assert close(p, shifted)                                   # only the difference matters
    q = pf.bradley_terry_prob(torch.tensor(1.0), torch.tensor(2.0)).item()
    assert close(p + q, 1.0)
    assert close(pf.bradley_terry_loss(torch.tensor([2.0]), torch.tensor([1.0])).item(),
                 -math.log(p))


def test_expectation_and_kl(B):
    torch, pf = B.torch, B.pf
    probs, values = torch.tensor([0.5, 0.3, 0.2]), torch.tensor([1.0, 0.0, 5.0])
    assert close(pf.expected_value(probs, values).item(), 1.5)
    torch.manual_seed(0)
    assert abs(pf.monte_carlo_estimate(probs, values, 4000) - 1.5) < 0.15
    p = torch.log(torch.tensor([0.7, 0.2, 0.1]))
    q = torch.log(torch.tensor([0.4, 0.4, 0.2]))
    manual = sum(a * math.log(a / b) for a, b in [(0.7, 0.4), (0.2, 0.4), (0.1, 0.2)])
    assert close(pf.kl_divergence(p, q).item(), manual, 1e-4)
    assert abs(pf.kl_divergence(p, p).item()) < 1e-7
    assert pf.kl_divergence(q, p).item() > 0 and not close(pf.kl_divergence(q, p).item(), manual)


def test_ppo_clip_stops_gradient(B):
    torch, pf = B.torch, B.pf
    old = torch.zeros(1, 3)
    # Token 0 moved up a lot (ratio e^1 > 1.2), token 1 a little, token 2 down a lot.
    lp = torch.tensor([[1.0, 0.1, -1.0]], requires_grad=True)
    pf.ppo_loss(lp, old, torch.tensor([1.0])).backward()
    g = lp.grad.view(3).tolist()
    assert g[0] == 0.0          # positive advantage, already above 1 + eps: clipped, no push
    assert g[1] < 0.0           # inside the clip range: still pushed up (loss decreases)
    assert g[2] < 0.0           # below 1 - eps with A > 0: the min keeps the unclipped term


def test_group_advantages(B):
    torch, pf = B.torch, B.pf
    a = pf.group_advantages(torch.tensor([1.0, 0.0, 0.0, 1.0]))
    assert close(a.mean().item() + 1.0, 1.0) and close(a[0].item(), 1.0, 1e-3)
    assert pf.group_advantages(torch.tensor([1.0, 1.0, 1.0])).abs().sum().item() == 0.0


def exact_after(B, step, steps=5, lr=0.05):
    """Exact expected reward of a fresh toy policy after `steps` calls of step(policy, opt)."""
    policy = B.pf.toy_policy()
    opt = B.pf.make_optimizer(policy, lr)
    for _ in range(steps):
        step(policy, opt)
    return B.pf.exact_expected_reward(policy)


def test_toy_policy_starts_near_uniform(B):
    rate = B.pf.exact_expected_reward(B.pf.toy_policy())
    assert abs(rate - (1 - (5 / 6) ** 2)) < 0.05, rate


def test_exact_expected_reward_matches_sampling(B):
    B.torch.manual_seed(0)
    policy = B.pf.toy_policy()
    seqs = B.pf.sample_completions(policy, 2000)
    sampled = B.pf.verifiable_reward(seqs, len(B.pf.PROMPT)).mean().item()
    assert abs(sampled - B.pf.exact_expected_reward(policy)) < 0.04


def test_reward_model_learns_the_toy_pairs(B):
    B.torch.manual_seed(0)
    chosen, rejected = B.pf.toy_preference_pairs()
    rm = B.pf.RewardModel(B.pf.toy_policy(seed=1))
    opt = B.pf.make_optimizer(rm, 0.05)
    losses = [B.pf.reward_model_step(rm, opt, chosen, rejected) for _ in range(5)]
    assert close(losses[0], math.log(2), 0.02)          # untrained: r_c ~ r_r
    assert losses[-1] < losses[0]
    assert B.pf.preference_accuracy(rm, chosen, rejected) == 1.0


def test_reinforce_steps_raise_expected_reward(B):
    B.torch.manual_seed(0)
    start = B.pf.exact_expected_reward(B.pf.toy_policy())
    state = {"baseline": 0.0}

    def step(policy, opt):
        _, state["baseline"] = B.pf.reinforce_step(policy, opt, state["baseline"])
    assert exact_after(B, step) > start + 0.1


def test_rlhf_steps_raise_reward_and_measure_kl(B):
    B.torch.manual_seed(0)
    start = B.pf.exact_expected_reward(B.pf.toy_policy())
    reference = B.pf.toy_policy()
    kls = []

    def reward_fn(seqs):
        return B.pf.verifiable_reward(seqs, len(B.pf.PROMPT))

    def step(policy, opt):
        kls.append(B.pf.rlhf_step(policy, reference, reward_fn, opt)[1])
    assert exact_after(B, step) > start + 0.1
    # KL >= 0 always; it grows as the policy moves away from the frozen reference.
    assert all(kl >= -1e-6 for kl in kls) and kls[-1] > kls[0]


def test_dpo_loss_falls_and_margin_grows(B):
    B.torch.manual_seed(0)
    chosen, rejected = B.pf.toy_preference_pairs()
    policy, reference = B.pf.toy_policy(), B.pf.toy_policy()
    opt = B.pf.make_optimizer(policy, 0.05)
    hist = [B.pf.dpo_step(policy, reference, chosen, rejected, opt) for _ in range(4)]
    (loss0, margin0), (loss1, margin1) = hist[0], hist[-1]
    assert close(loss0, math.log(2), 1e-4) and abs(margin0) < 1e-5   # policy == reference
    assert loss1 < loss0 and margin1 > margin0 + 0.5, hist


def test_dpo_trains_only_the_gap(B):
    # Preference displacement (the dpo page): the chosen reply gets LESS likely (-10 -> -11),
    # yet the margin and loss equal the case where it got more likely (-10 -> -8).
    t = B.torch.tensor
    up = B.pf.dpo_loss(t([-8.0]), t([-10.0]), t([-10.0]), t([-9.0]), beta=0.5)
    down = B.pf.dpo_loss(t([-11.0]), t([-13.0]), t([-10.0]), t([-9.0]), beta=0.5)
    assert close(up[1].item(), 3.0) and close(down[1].item(), 3.0)
    assert close(up[0].item(), down[0].item(), 1e-6) and close(down[0].item(), 0.2014, 1e-3)


def test_grpo_steps_raise_verifiable_reward(B):
    B.torch.manual_seed(0)
    start = B.pf.exact_expected_reward(B.pf.toy_policy())
    reference = B.pf.toy_policy()
    assert exact_after(B, lambda p, o: B.pf.grpo_step(p, reference, o)) > start + 0.1


# ================================================================== modern_swaps.py

def test_rotation_2d_keeps_length_and_relative_angle(B):
    ms = B.ms
    x, y = ms.rotate_2d(3.0, 4.0, 0.7)
    assert close(math.hypot(x, y), 5.0)
    dots = []
    for alpha in [0.0, 1.0, 2.5]:
        ax, ay = ms.rotate_2d(1.0, 2.0, alpha + 0.4)
        bx, by = ms.rotate_2d(3.0, -1.0, alpha)
        dots.append(ax * bx + ay * by)
    assert all(close(d, dots[0], 1e-9) for d in dots)


def test_rope_score_depends_only_on_offset(B):
    torch, ms = B.torch, B.ms
    torch.manual_seed(0)
    q, k = torch.randn(16), torch.randn(16)
    for offset in [0, 1, 5]:
        scores = [ms.rope_score(q, k, p + offset, p) for p in [0, 3, 17, 40]]
        assert all(abs(s - scores[0]) < 1e-4 for s in scores), scores
    assert abs(ms.rope_score(q, k, 5, 0) - ms.rope_score(q, k, 6, 0)) > 1e-3
    # Rotation keeps each vector's length.
    x = torch.randn(2, 3, 8, 16)
    cos, sin = ms.rope_tables(8, 16, offset=4)
    rx = ms.apply_rope(x, cos, sin)
    assert torch.allclose((rx * rx).sum(dim=-1), (x * x).sum(dim=-1), atol=1e-4)
    # Position 0 is not rotated at all.
    c0, s0 = ms.rope_tables(1, 16)
    assert torch.allclose(ms.apply_rope(x[:, :, :1], c0, s0), x[:, :, :1])


def test_rmsnorm_matches_formula(B):
    torch, ms = B.torch, B.ms
    torch.manual_seed(0)
    norm = ms.RMSNorm(8)
    with torch.no_grad():
        norm.weight.copy_(torch.randn(8))
    x = torch.randn(2, 3, 8)
    out = norm(x)
    xs, ws = x.tolist(), norm.weight.tolist()
    for b in range(2):
        for t in range(3):
            v = xs[b][t]
            rms = math.sqrt(sum(e * e for e in v) / 8 + 1e-5)
            expected = [e / rms * w for e, w in zip(v, ws)]
            assert all(abs(a - e) < 1e-5 for a, e in zip(out[b, t].tolist(), expected))


def test_swiglu_shapes_and_silu(B):
    torch, ms = B.torch, B.ms
    mlp = ms.SwiGLU(32)
    assert tuple(mlp.w_gate.weight.shape) == (96, 32) and tuple(mlp.c_proj.weight.shape) == (32, 96)
    assert tuple(mlp(torch.randn(2, 5, 32)).shape) == (2, 5, 32)
    x = torch.linspace(-4, 4, 9)
    assert torch.allclose(ms.silu(x), x * torch.sigmoid(x))


def test_repeat_kv_order(B):
    torch, ms = B.torch, B.ms
    x = torch.arange(0, 3).view(1, 3, 1, 1).float()
    assert ms.repeat_kv(x, 2).view(6).tolist() == [0.0, 0.0, 1.0, 1.0, 2.0, 2.0]


def test_gqa_with_all_kv_heads_equals_mha(B):
    torch, ms, ref = B.torch, B.ms, B.ref
    torch.manual_seed(0)
    cfg = ref.GPTConfig(block_size=16, n_head=4, n_embd=32, dropout=0.0)
    mha = ref.CausalSelfAttention(cfg).eval()
    gqa = ms.GroupedQueryAttention(ms.ModernConfig(n_head=4, n_kv_head=4, n_embd=32,
                                                   use_rope=False, bias=True))
    gqa.load_state_dict(mha.state_dict())
    x = torch.randn(2, 10, 32)
    with torch.no_grad():
        assert torch.allclose(gqa(x), mha(x), atol=1e-5)


def test_gqa_kv_cache_matches_full_and_is_smaller(B):
    torch, ms = B.torch, B.ms
    torch.manual_seed(0)
    for n_kv in [4, 2, 1]:
        cfg = ms.ModernConfig(block_size=16, n_head=4, n_kv_head=n_kv, n_embd=32)
        attn = ms.GroupedQueryAttention(cfg)
        x = torch.randn(1, 12, 32)
        with torch.no_grad():
            full = attn(x)
            cache = {}
            parts = [attn(x[:, :5], cache)] + [attn(x[:, t:t + 1], cache) for t in range(5, 12)]
        assert torch.allclose(torch.cat(parts, dim=1), full, atol=1e-5)
        assert cache["k"].numel() + cache["v"].numel() == ms.kv_cache_floats(1, n_kv, 8, 12)
    assert ms.kv_cache_floats(32, 8, 128, 8192) * 4 == ms.kv_cache_floats(32, 32, 128, 8192)


def test_modern_gpt_shapes_and_cached_generation(B):
    torch, ms, ref = B.torch, B.ms, B.ref
    torch.manual_seed(0)
    model = ms.ModernGPT(ms.ModernConfig(block_size=16, n_layer=1)).eval()
    assert model.wte.weight is model.lm_head.weight
    idx = torch.tensor([[0, 1, 2]], dtype=torch.long)
    logits, _ = model(idx)
    assert tuple(logits.shape) == (1, 3, 512)
    a = ref.generate(model, idx, 20, greedy=True, use_cache=True)
    b = ref.generate(model, idx, 20, greedy=True, use_cache=False)
    assert torch.equal(a, b)


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
EXPECTED = {
    "sft.py": {"chat-template", "sft", "loss-masking"},
    "preference.py": {"sigmoid", "bradley-terry", "reward-model", "expectation",
                      "policy-gradient", "ppo", "kl-divergence", "rlhf", "dpo", "grpo"},
    "modern_swaps.py": {"rotation-2d", "rope", "rmsnorm", "swiglu", "gqa"},
    "modern_llms.py": {"lora", "distillation", "mixture-of-experts", "latent-attention",
                       "sparse-attention", "linear-attention", "multi-token-prediction",
                       "speculative-decoding", "muon", "reasoning", "scaling-laws",
                       "weight-quantization"},
}


@pytest.mark.parametrize("filename", sorted(EXPECTED))
def test_markers_well_formed(filename):
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, filename), encoding="utf-8") as f:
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
    assert seen == EXPECTED[filename]
