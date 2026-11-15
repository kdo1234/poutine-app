"""
modern_llms.py -- Phases 3-4: the ideas behind today's models (DeepSeek, Kimi, Llama, ...),
each as a few readable lines on hand-sized tensors.

Nothing here is trained and no model is loaded. Every function runs in well under a
second on tensors small enough to check by hand, under real PyTorch and under minitorch
(the numpy torch used in the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>`
are the slices a concept page shows.

  Part 1  LoRA                   freeze W, learn a thin correction B @ A
  Part 2  Distillation           a student matches a teacher's softened distribution
  Part 3  Mixture of experts     a router sends each token to its top-k small MLPs
  Part 4  Latent attention       cache one small latent per token, rebuild K and V from it
  Part 5  Sparse attention       each query keeps only its top-k scoring keys
  Part 6  Linear attention       a fixed-size running state instead of a growing cache
  Part 7  Multi-token prediction extra heads guess the tokens 2 and 3 steps ahead
  Part 8  Speculative decoding   a cheap drafter guesses, the big model verifies
  Part 9  Muon and MuonClip      orthogonalised updates; rescale W_q, W_k if scores blow up
  Part 10 Reasoning              more samples at answer time: majority vote

    python packs/ai/python/modern_llms.py               # real torch
    python packs/ai/python/modern_llms.py --minitorch   # the numpy torch used in the app

Shapes: B batch, T time, C channels, nh heads, hs head size, V vocabulary, E experts.
"""

import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402
import torch.nn as nn  # noqa: E402
from torch.nn import functional as F  # noqa: E402

from modern_swaps import SwiGLU  # noqa: E402


def causal_attention(q, k, v):
    """Plain causal attention, the same maths as gpt2_reference.py.
    q: (B, nh, T, hs); k, v: (B, nh, T_total, hs) where the last T of T_total are new."""
    T, T_total, hs = q.size(2), k.size(2), q.size(3)
    scores = q @ k.transpose(-2, -1) / math.sqrt(hs)                 # (B, nh, T, T_total)
    mask = torch.tril(torch.ones(T_total, T_total))[T_total - T:, :]
    scores = scores.masked_fill(mask == 0, float("-inf"))
    return F.softmax(scores, dim=-1) @ v                             # (B, nh, T, hs)


# =====================================================================================
# Part 1 -- LoRA: fine-tune a big matrix by learning a thin correction beside it
# =====================================================================================

class LoRALinear(nn.Module):
    """A frozen nn.Linear (weight W: (out, in)) plus a trainable low-rank update:
        y = W x + b + (alpha / r) * B A x,   A: (r, in),  B: (out, r),  r << in, out."""

    def __init__(self, base, r=2, alpha=4.0):
        super().__init__()
        self.base = base
        out_features, in_features = base.weight.shape
        # <concept:lora>
        for p in base.parameters():
            p.requires_grad_(False)                        # the pretrained W never changes
        self.A = nn.Parameter(torch.randn(r, in_features) * 0.01)   # (r, in): small random
        self.B = nn.Parameter(torch.zeros(out_features, r))        # (out, r): zero, so the
        self.scale = alpha / r                             # layer starts EXACTLY as before
        # </concept:lora>

    def forward(self, x):                                  # x: (..., in)
        # <concept:lora>
        return self.base(x) + (x @ self.A.T @ self.B.T) * self.scale
        # </concept:lora>

    def merged_weight(self):
        """After fine-tuning, fold the correction in: one ordinary matrix, no extra cost."""
        return self.base.weight + self.scale * (self.B @ self.A)


def lora_param_counts(d_in, d_out, r):
    """(numbers in the full matrix, numbers LoRA trains) = (d_in * d_out, r * (d_in + d_out))."""
    return d_in * d_out, r * (d_in + d_out)


# =====================================================================================
# Part 2 -- Distillation: learn from the teacher's whole probability spread
# =====================================================================================

def distillation_loss(student_logits, teacher_logits, temperature=2.0):
    """KL(teacher || student) between the two next-token distributions, both softened by
    dividing the logits by the temperature, times T^2 (Hinton et al. 2015) so the gradient
    size does not shrink as T grows. 0 exactly when the student copies the teacher."""
    # <concept:distillation>
    T = temperature
    log_t = F.log_softmax(teacher_logits / T, dim=-1)      # teacher: soft targets
    log_s = F.log_softmax(student_logits / T, dim=-1)      # student
    kl = (log_t.exp() * (log_t - log_s)).sum(dim=-1)       # one KL per position
    return kl.mean() * T * T
    # </concept:distillation>


# =====================================================================================
# Part 3 -- Mixture of experts: many small MLPs, each token uses only k of them
# =====================================================================================

class MoE(nn.Module):
    """Replaces the one MLP of a block with E small "routed" experts (a token uses top_k of
    them) plus n_shared experts every token uses (DeepSeekMoE). Total knowledge grows with
    E; compute per token only with top_k."""

    def __init__(self, n_embd, n_experts=4, top_k=2, hidden=8, n_shared=1):
        super().__init__()
        self.router = nn.Linear(n_embd, n_experts, bias=False)          # C -> E scores
        self.experts = nn.ModuleList([SwiGLU(n_embd, hidden) for _ in range(n_experts)])
        self.shared = nn.ModuleList([SwiGLU(n_embd, hidden) for _ in range(n_shared)])
        self.n_experts, self.top_k = n_experts, top_k
        # DeepSeek-V3's load-balancing bias: added to the scores ONLY when choosing experts.
        # It is not a parameter: a simple rule adjusts it (update_balance_bias), not gradients.
        self.balance_bias = torch.zeros(n_experts)

    def route(self, x):                                                 # x: (N, C)
        # <concept:mixture-of-experts>
        probs = F.softmax(self.router(x), dim=-1)                       # (N, E) router scores
        _, idx = torch.topk(probs + self.balance_bias, self.top_k)      # (N, k) chosen experts
        gates = torch.gather(probs, -1, idx)                            # (N, k) their scores
        gates = gates / gates.sum(dim=-1, keepdim=True)                 # weights sum to 1
        # </concept:mixture-of-experts>
        return idx, gates, probs

    def forward(self, x):                                               # (B, T, C)
        B, T, C = x.size()
        flat = x.view(B * T, C)
        idx, gates, _ = self.route(flat)
        out = sum(expert(flat) for expert in self.shared)               # every token
        for e, expert in enumerate(self.experts):
            # <concept:mixture-of-experts>
            w = (gates * (idx == e).float()).sum(dim=-1, keepdim=True)  # (N, 1), 0 if not chosen
            out = out + w * expert(flat)                                # weighted sum of k experts
            # </concept:mixture-of-experts>
        # For clarity every expert runs on every token and w zeroes the unchosen ones. Real
        # implementations gather each expert's own tokens, so each token costs only k experts.
        return out.view(B, T, C)


def expert_load(idx, n_experts):
    """Fraction of all (token, slot) choices that went to each expert: (E,), sums to 1."""
    return torch.stack([(idx == e).float().sum() for e in range(n_experts)]) / idx.numel()


def load_balance_loss(probs, idx, n_experts):
    """Switch Transformer's balance measure: E * sum_e (load_e * mean router prob_e).
    1.0 when tokens are spread evenly; up to E when one expert takes everything."""
    return n_experts * (expert_load(idx, n_experts) * probs.mean(dim=0)).sum()


def update_balance_bias(moe, idx, gamma=0.05):
    """DeepSeek-V3's auxiliary-loss-free balancing: after each batch, lower the bias of
    every overloaded expert by gamma and raise every underloaded one by gamma."""
    load = expert_load(idx, moe.n_experts)
    over = (load > load.mean()).float() - (load < load.mean()).float()   # +1, 0 or -1
    moe.balance_bias = moe.balance_bias - gamma * over


def moe_param_counts(moe):
    """(total parameters, parameters one token actually uses)."""
    count = lambda m: sum(p.numel() for p in m.parameters())           # noqa: E731
    per_expert = count(moe.experts[0])
    shared = sum(count(s) for s in moe.shared)
    router = count(moe.router)
    return router + shared + moe.n_experts * per_expert, router + shared + moe.top_k * per_expert


# =====================================================================================
# Part 4 -- Latent attention (MLA): cache a small latent, rebuild keys and values from it
# =====================================================================================

class LatentAttention(nn.Module):
    """Multi-head latent attention (DeepSeek-V2), without its separate RoPE key.
    Each token's hidden state is squeezed to d_latent numbers; only that latent is cached.
    Keys and values for every head are re-expanded from the latents when attending."""

    def __init__(self, n_embd, n_head, d_latent):
        super().__init__()
        self.n_head, self.hs = n_head, n_embd // n_head
        self.q_proj = nn.Linear(n_embd, n_embd, bias=False)
        self.down = nn.Linear(n_embd, d_latent, bias=False)     # C -> d_latent: compress
        self.up_k = nn.Linear(d_latent, n_embd, bias=False)     # d_latent -> C: all heads' keys
        self.up_v = nn.Linear(d_latent, n_embd, bias=False)     # d_latent -> C: all heads' values
        self.c_proj = nn.Linear(n_embd, n_embd, bias=False)

    def forward(self, x, cache=None):
        B, T, C = x.size()
        nh, hs = self.n_head, self.hs
        # <concept:latent-attention>
        latent = self.down(x)                                          # (B, T, d_latent)
        # </concept:latent-attention>
        if cache is not None:                                          # the cache holds ONLY latents
            if "latent" in cache:
                # <concept:latent-attention>
                latent = torch.cat([cache["latent"], latent], dim=1)   # (B, T_total, d_latent)
            cache["latent"] = latent
        k = self.up_k(latent).view(B, -1, nh, hs).transpose(1, 2)      # (B, nh, T_total, hs)
        v = self.up_v(latent).view(B, -1, nh, hs).transpose(1, 2)
                # </concept:latent-attention>
        q = self.q_proj(x).view(B, T, nh, hs).transpose(1, 2)          # (B, nh, T, hs)
        y = causal_attention(q, k, v).transpose(1, 2).contiguous().view(B, T, C)
        return self.c_proj(y)


def kv_cache_numbers(T, n_layer, n_head, head_size, n_kv_head=None, d_latent=None):
    """Numbers cached for T tokens: full keys + values, GQA with n_kv_head shared heads,
    and latent attention with one d_latent vector per token per layer."""
    sizes = {"full": 2 * n_layer * n_head * head_size * T}
    if n_kv_head is not None:
        sizes["gqa"] = 2 * n_layer * n_kv_head * head_size * T
    if d_latent is not None:
        sizes["latent"] = n_layer * d_latent * T
    return sizes


# =====================================================================================
# Part 5 -- Sparse attention: each query reads only its top-k keys
# =====================================================================================

def sparse_attention(q, k, v, top_k):
    """One head. q, k: (T, d), v: (T, dv). Causal attention where each query keeps only
    its top_k highest-scoring keys; the rest get exactly zero weight. (DeepSeek-V3.2 picks
    the keys with a small, cheap "indexer"; here the attention scores themselves choose.)
    Returns (output (T, dv), weights (T, T))."""
    T, d = q.shape
    scores = q @ k.T / math.sqrt(d)                                   # (T, T)
    scores = scores.masked_fill(torch.tril(torch.ones(T, T)) == 0, float("-inf"))
    # <concept:sparse-attention>
    kth_best = torch.topk(scores, min(top_k, T))[0][:, -1:]           # (T, 1) each row's k-th score
    scores = scores.masked_fill(scores < kth_best, float("-inf"))     # drop all weaker keys
    weights = F.softmax(scores, dim=-1)                               # <= top_k nonzero per row
    # </concept:sparse-attention>
    return weights @ v, weights


# =====================================================================================
# Part 6 -- Linear attention: a fixed-size state instead of a growing cache
# =====================================================================================

def feature_map(x):
    """elu(x) + 1 (Katharopoulos et al. 2020): a positive stand-in for exp in softmax."""
    return torch.where(x > 0, x + 1.0, x.exp())


def linear_attention_quadratic(q, k, v, decay=1.0):
    """The (T, T) form: weight of key s for query t = phi(q_t) . phi(k_s) * decay^(t - s),
    for s <= t. No softmax and no normalisation. q, k: (T, d), v: (T, dv) -> (T, dv)."""
    T = q.size(0)
    mask = torch.tensor([[decay ** (t - s) if s <= t else 0.0 for s in range(T)]
                         for t in range(T)])                          # causal (+ fading)
    return ((feature_map(q) @ feature_map(k).T) * mask) @ v


def linear_attention_recurrent(q, k, v, decay=1.0):
    """The SAME outputs, one token at a time, keeping only a (d, dv) state S: memory stays
    constant however long the text gets. decay < 1 makes old tokens fade (a gate, as in
    RetNet, Mamba-2 and Kimi Linear). Returns (outputs (T, dv), final state (d, dv))."""
    # <concept:linear-attention>
    S = torch.zeros(k.size(1), v.size(1))                             # (d, dv): the whole memory
    outs = []
    for t in range(q.size(0)):
        S = decay * S + feature_map(k[t]).view(-1, 1) @ v[t].view(1, -1)   # write k_t v_t
        outs.append(feature_map(q[t]).view(1, -1) @ S)                # read with q_t
    # </concept:linear-attention>
    return torch.cat(outs, dim=0), S


# =====================================================================================
# Part 7 -- Multi-token prediction: extra heads guess further ahead
# =====================================================================================

class MultiTokenHeads(nn.Module):
    """n_future output heads on the same final hidden states: head d (1-based) predicts the
    token d steps ahead. Head 1 is the ordinary next-token head. (Gloeckle et al. 2024 use
    parallel heads like these; DeepSeek-V3 chains small extra blocks instead.)"""

    def __init__(self, n_embd, vocab_size, n_future=3):
        super().__init__()
        self.heads = nn.ModuleList([nn.Linear(n_embd, vocab_size, bias=False)
                                    for _ in range(n_future)])

    def forward(self, h):                                   # (B, T, C) -> list of (B, T, V)
        return [head(h) for head in self.heads]


def mtp_loss(logits_list, idx):
    """Sum over heads of the cross-entropy between head d at position t and token t + d.
    idx: (B, T) the token ids; the last d positions have no token d ahead, so are skipped."""
    B, T = idx.size()
    total = 0.0
    # <concept:multi-token-prediction>
    for d, logits in enumerate(logits_list, start=1):       # head d looks d tokens ahead
        pred = logits[:, :T - d, :]                         # (B, T - d, V)
        target = idx[:, d:]                                 # (B, T - d): shifted by d, not 1
        total = total + F.cross_entropy(pred.reshape(-1, pred.size(-1)), target.reshape(-1))
    # </concept:multi-token-prediction>
    return total


# =====================================================================================
# Part 8 -- Speculative decoding: draft cheaply, verify with the big model
# =====================================================================================

def speculative_step(prefix, draft_probs, target_probs, k):
    """One round (Leviathan et al. 2022; Chen et al. 2023). draft_probs / target_probs map a
    list of token ids to a (V,) next-token distribution. Returns the new tokens: between
    1 and k + 1 of them, distributed EXACTLY as if sampled from the target one at a time."""
    ctx, drafted, qs = list(prefix), [], []
    for _ in range(k):                                           # 1. the drafter guesses k tokens
        q = draft_probs(ctx + drafted)
        drafted.append(torch.multinomial(q.view(1, -1), num_samples=1).item())
        qs.append(q)
    out = []
    # <concept:speculative-decoding>
    for i, tok in enumerate(drafted):                            # 2. the target checks each guess
        p = target_probs(ctx + drafted[:i])                      # (one batched pass in practice)
        if torch.rand(1).item() < min(1.0, (p[tok] / qs[i][tok]).item()):
            out.append(tok)                                      # accept with prob min(1, p/q)
            continue
        residual = (p - qs[i]).clamp(min=0.0)                    # rejected: resample from where
    # </concept:speculative-decoding>
        return out + [torch.multinomial((residual / residual.sum()).view(1, -1),
                                        num_samples=1).item()]  # p exceeds q
    return out + [torch.multinomial(target_probs(ctx + drafted).view(1, -1),
                                    num_samples=1).item()]      # all accepted: one bonus token


def first_token_distribution(p, q):
    """Exact distribution of the first token speculative decoding emits, for target p and
    draft q (both (V,)): accepted mass min(p, q) plus the rejected mass times the
    normalised residual max(p - q, 0). Algebra says it equals p exactly."""
    accepted = torch.minimum(p, q)
    residual = (p - q).clamp(min=0.0)
    rejected_mass = 1.0 - accepted.sum()
    return accepted + rejected_mass * residual / residual.sum()


def expected_tokens_per_round(alpha, k):
    """Tokens produced per target pass when each guess is accepted with probability alpha:
    1 + alpha + ... + alpha^k = (1 - alpha^(k+1)) / (1 - alpha)."""
    return k + 1.0 if alpha == 1.0 else (1 - alpha ** (k + 1)) / (1 - alpha)


def bigram(table):
    """A toy "language model": the next-token distribution depends only on the last token.
    table: (V, V) rows of probabilities."""
    return lambda ctx: table[ctx[-1]]


# =====================================================================================
# Part 9 -- Muon: orthogonalised updates, and MuonClip's QK-clip
# =====================================================================================

MUON_COEFFS = (3.4445, -4.7750, 2.0315)   # Keller Jordan's quintic: fast, roughly orthogonal
CUBIC_COEFFS = (1.5, -0.5, 0.0)           # the classic iteration: slower, converges exactly


def newton_schulz(G, steps=5, coeffs=MUON_COEFFS):
    """Approximately replace the matrix G = U S V^T by U V^T: same directions, every
    singular value pushed to ~1, using only matrix products (no SVD)."""
    a, b, c = coeffs
    X = G / ((G * G).sum().sqrt() + 1e-7)                    # now every singular value <= 1
    tall = X.size(0) > X.size(1)
    if tall:
        X = X.T                                              # work with the wide orientation
    # <concept:muon>
    for _ in range(steps):
        A = X @ X.T
        X = a * X + (b * A + c * A @ A) @ X                  # moves each singular value to ~1
    # </concept:muon>
    return X.T if tall else X


def muon_update(W, grad, momentum, lr=0.02, beta=0.95):
    """ONE Muon step for a weight matrix W: momentum as usual, then orthogonalise it, so the
    step moves W by the same amount in every direction instead of mostly along the
    gradient's strongest one. Returns (new W, new momentum)."""
    momentum = beta * momentum + grad
    # <concept:muon>
    update = newton_schulz(momentum)
    # </concept:muon>
    scale = max(1.0, W.size(0) / W.size(1)) ** 0.5           # keep the step size shape-fair
    return W - lr * scale * update, momentum


def qk_clip(W_q, W_k, x, tau=100.0):
    """MuonClip's QK-clip (Kimi K2), one head: if the largest attention score on this batch
    exceeds tau, shrink W_q and W_k by sqrt(tau / max) each, so every score shrinks by
    tau / max and the largest becomes exactly tau. Returns (W_q, W_k, max score before)."""
    scores = (x @ W_q.T) @ (x @ W_k.T).T / math.sqrt(W_q.size(0))   # (T, T) raw scores
    s_max = scores.max().item()
    if s_max > tau:
        # <concept:muon>
        g = (tau / s_max) ** 0.5
        W_q, W_k = W_q * g, W_k * g
        # </concept:muon>
    return W_q, W_k, s_max


# =====================================================================================
# Part 11 -- Scaling laws: loss is predictable from model size and data
# =====================================================================================
# Hoffmann et al. 2022 ("Chinchilla") fit the loss of many trained models with
#     L(N, D) = E + A / N^alpha + B / D^beta
# N = parameters, D = training tokens, E = the loss no model can beat. Training costs about
# 6 * N * D floating-point operations (forward and backward over every token). For a fixed
# budget the best split grows N and D together: about 20 tokens per parameter.

CHINCHILLA = {"E": 1.69, "A": 406.4, "B": 410.7, "alpha": 0.34, "beta": 0.28}


def scaling_loss(n_params, n_tokens, fit=CHINCHILLA):
    """Predicted loss of a model with n_params parameters trained on n_tokens tokens."""
    # <concept:scaling-laws>
    return fit["E"] + fit["A"] / n_params ** fit["alpha"] + fit["B"] / n_tokens ** fit["beta"]
    # </concept:scaling-laws>


def training_flops(n_params, n_tokens):
    """About 6 operations per parameter per token: 2 forward, 4 backward."""
    # <concept:scaling-laws>
    return 6 * n_params * n_tokens
    # </concept:scaling-laws>


def loss_at_compute(n_params, flops):
    """Predicted loss of an n_params model given a budget of `flops` operations: the budget buys
    D = flops / (6 N) tokens. For one budget, too small a model underfits and too big a model
    sees too few tokens; the lowest loss over all sizes traces the compute-optimal frontier."""
    return scaling_loss(n_params, flops / (6 * n_params))


TOKENS_PER_PARAM = 20


def compute_optimal(flops):
    """Chinchilla's rule of thumb: spend a budget so the model sees ~20 tokens per parameter.
    With flops = 6 N D and D = 20 N:  N = sqrt(flops / 120). Returns (n_params, n_tokens)."""
    # <concept:scaling-laws>
    n_params = (flops / (6 * TOKENS_PER_PARAM)) ** 0.5
    return n_params, TOKENS_PER_PARAM * n_params
    # </concept:scaling-laws>


# =====================================================================================
# Part 12 -- Weight quantization: small integers plus a shared scale
# =====================================================================================
# A 32-bit float weight is stored instead as a b-bit integer q, with one float scale per block
# of weights: w ~= q * scale. Symmetric "absmax" rounding: scale = max|w| / (2^(b-1) - 1).
# 4-bit weights take an eighth of the memory, plus a little for the scales.

def quantize_blockwise(w, bits=4, block=32):
    """w: 1-D tensor. Returns (q, scales): integer codes (as floats) and one scale per block."""
    levels = 2 ** (bits - 1) - 1                          # 4 bits: codes -7 .. 7
    pad = (-w.numel()) % block
    blocks = torch.cat([w, torch.zeros(pad)]).view(-1, block)
    # <concept:weight-quantization>
    scales = blocks.abs().max(dim=-1, keepdim=True).values / levels   # one scale per block
    scales = scales.clamp(min=1e-12)                    # an all-zero block keeps scale > 0
    q = (blocks / scales).round().clamp(-levels, levels)  # the stored small integers
    # </concept:weight-quantization>
    return q, scales


def dequantize_blockwise(q, scales, n):
    """Multiply back: the approximate weights, trimmed to the original length n."""
    # <concept:weight-quantization>
    return (q * scales).view(-1)[:n]
    # </concept:weight-quantization>


def quantized_bytes(n_params, bits=4, block=32, scale_bits=16):
    """Memory for n_params weights stored as `bits`-bit codes plus one scale per block."""
    return n_params * bits / 8 + (n_params / block) * scale_bits / 8


# =====================================================================================
# Part 10 -- Reasoning: spend more computation at answer time
# =====================================================================================

def majority_vote(answers):
    """Self-consistency (Wang et al. 2022): sample several reasoning chains, keep the most
    common final answer. Ties go to the answer seen first."""
    # <concept:reasoning>
    counts = {}
    for a in answers:
        counts[a] = counts.get(a, 0) + 1
    return max(counts, key=counts.get)                       # dicts keep first-seen order
    # </concept:reasoning>


def majority_accuracy(p, n):
    """If each sampled chain is right with probability p (and wrong answers disagree with
    each other), the chance the majority of n (odd) chains is right. Rises with n when p > 0.5."""
    return sum(math.comb(n, j) * p ** j * (1 - p) ** (n - j) for j in range(n // 2 + 1, n + 1))


# =====================================================================================
# Demo
# =====================================================================================

def main():
    torch.manual_seed(0)
    print("== LoRA")
    base = nn.Linear(4, 4)
    layer = LoRALinear(base, r=1)
    x = torch.randn(2, 4)
    print("  starts equal to the frozen layer:", torch.allclose(layer(x), base(x)))
    for d, r in [(4, 1), (4096, 8)]:
        full, lora = lora_param_counts(d, d, r)
        print(f"  {d}x{d} matrix, r={r}: full {full} numbers, LoRA trains {lora} ({lora / full:.2%})")

    print("== Distillation")
    teacher = torch.tensor([[3.0, 1.0, 0.2]])
    for T in [1.0, 2.0, 4.0]:
        soft = [round(v, 3) for v in F.softmax(teacher / T, dim=-1).view(3).tolist()]
        print(f"  teacher at T={T}: {soft}")
    print("  loss for a uniform student:", round(distillation_loss(torch.zeros(1, 3), teacher).item(), 4))

    print("== Mixture of experts")
    moe = MoE(n_embd=4, n_experts=4, top_k=2)
    tokens = torch.randn(1, 6, 4)
    idx, gates, probs = moe.route(tokens.view(6, 4))
    print("  experts per token:", idx.tolist())
    print("  load per expert:", [round(v, 2) for v in expert_load(idx, 4).tolist()],
          " balance measure:", round(load_balance_loss(probs, idx, 4).item(), 3))
    print("  params total / used per token:", moe_param_counts(moe))

    print("== Latent attention: cached numbers for 1000 tokens, 1 layer, 32 heads of 128")
    print("  ", kv_cache_numbers(1000, 1, 32, 128, n_kv_head=8, d_latent=512))

    print("== Sparse attention: nonzero weights per query with top_k=2")
    q, k, v = torch.randn(5, 4), torch.randn(5, 4), torch.randn(5, 4)
    _, w = sparse_attention(q, k, v, top_k=2)
    print("  ", [int((row > 0).float().sum().item()) for row in w])

    print("== Linear attention: recurrent == quadratic, state stays (4, 4)")
    out_q = linear_attention_quadratic(q, k, v, decay=0.9)
    out_r, S = linear_attention_recurrent(q, k, v, decay=0.9)
    print("  equal:", torch.allclose(out_q, out_r, atol=1e-5), " state shape:", tuple(S.shape))

    print("== Multi-token prediction")
    heads = MultiTokenHeads(n_embd=4, vocab_size=6, n_future=3)
    ids = torch.tensor([[0, 1, 2, 3, 4, 5]], dtype=torch.long)
    print("  summed loss of 3 heads:", round(mtp_loss(heads(torch.randn(1, 6, 4)), ids).item(), 3))

    print("== Speculative decoding")
    p = torch.tensor([0.5, 0.3, 0.1, 0.1])
    q = torch.tensor([0.25, 0.25, 0.25, 0.25])
    print("  first-token distribution:", [round(v, 3) for v in first_token_distribution(p, q).tolist()],
          "== target", p.tolist())
    print("  tokens per big-model pass, alpha=0.8, k=4:", round(expected_tokens_per_round(0.8, 4), 2))

    print("== Muon")
    G = torch.tensor([[3.0, 0.0], [0.0, 0.1]])
    print("  orthogonalised [[3, 0], [0, 0.1]]:",
          [[round(v, 2) for v in row] for row in newton_schulz(G).tolist()])
    Wq, Wk, xs = torch.randn(4, 4) * 5, torch.randn(4, 4) * 5, torch.randn(3, 4)
    Wq, Wk, before = qk_clip(Wq, Wk, xs, tau=10.0)
    print(f"  QK-clip: max score {before:.1f} -> {qk_clip(Wq, Wk, xs, tau=10.0)[2]:.1f}")

    print("== Scaling laws (Chinchilla fit)")
    n, d = compute_optimal(training_flops(70e9, 1.4e12))
    print(f"  Chinchilla's budget: {n / 1e9:.0f}B parameters, {d / 1e12:.1f}T tokens, predicted loss {scaling_loss(n, d):.2f}")

    print("== Weight quantization")
    w = torch.randn(64)
    q, scales = quantize_blockwise(w, bits=4, block=32)
    err = (dequantize_blockwise(q, scales, 64) - w).abs().max().item()
    print(f"  4-bit codes in {q.min().item():.0f}..{q.max().item():.0f}, max error {err:.3f}")
    print(f"  27B parameters: 32-bit {27e9 * 4 / 1e9:.0f} GB -> 4-bit {quantized_bytes(27e9) / 1e9:.1f} GB")

    print("== Reasoning: majority of n chains, each right 60% of the time")
    print("  ", {n: round(majority_accuracy(0.6, n), 3) for n in [1, 5, 25]},
          " vote:", majority_vote([7, 12, 7, 9, 7]))


if __name__ == "__main__":
    main()
