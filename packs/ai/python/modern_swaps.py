"""
modern_swaps.py -- Phase 4: the parts modern LLMs (Llama, Mistral, Qwen, ...) swap into
the GPT-2 design of gpt2_reference.py.

    GPT-2 (2019)                      modern (2023+)
    learned position table (wpe)  ->  RoPE: rotate q and k by a position-dependent angle
    LayerNorm                     ->  RMSNorm: no mean subtraction, no bias
    GELU MLP (4x wide)            ->  SwiGLU: a gated MLP (about 8/3 x wide, 3 matrices)
    multi-head attention          ->  GQA: several query heads share one key/value head

Everything else (residual stream, pre-norm blocks, causal attention, tied embeddings,
sampling) is unchanged, and we reuse it from gpt2_reference.py. The demo builds a tiny,
randomly initialised "modern" GPT next to a GPT-2 of the same width and compares their
parameter counts and KV caches. Nothing is trained and no model file is loaded.

    python packs/ai/python/modern_swaps.py               # real torch
    python packs/ai/python/modern_swaps.py --minitorch   # the numpy torch used in the app

Shapes: B batch, T time, C channels, nh query heads, nkv key/value heads, hs head size.
"""

import math
import os
import sys
from dataclasses import dataclass

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402
import torch.nn as nn  # noqa: E402
from torch.nn import functional as F  # noqa: E402

import gpt2_reference as ref  # noqa: E402


# =====================================================================================
# Part 1 -- 2-D rotation and RoPE
# =====================================================================================

# <concept:rotation-2d>
def rotate_2d(x, y, theta):
    """Rotate the point (x, y) by angle theta (radians) around the origin:
        x' = x cos(theta) - y sin(theta)
        y' = x sin(theta) + y cos(theta)
    Rotation keeps lengths. And the dot product of two rotated vectors depends only on
    the DIFFERENCE of their angles: rotate a by alpha and b by beta, and
    a' . b' = |a| |b| cos(angle between a and b + alpha - beta)."""
    c, s = math.cos(theta), math.sin(theta)
    return x * c - y * s, x * s + y * c
# </concept:rotation-2d>


def rope_tables(T, hs, offset=0, base=10000.0):
    """cos / sin tables for positions offset .. offset + T - 1, each (T, hs).

    The head's hs numbers are treated as hs/2 PAIRS; pair i is rotated by angle
    pos * base^(-2i / hs). Pair 0 spins fast (one radian per position), the last pair
    spins very slowly, so together they encode both fine and coarse position -- like
    the hands of a clock. We use the "rotate-half" layout (as in Llama's code): pair i is
    (x[i], x[i + hs/2]), so both halves of the table repeat the same hs/2 angles.
    Plain Python math builds the table; it has no learnable parameters."""
    # <concept:rope>
    half = hs // 2
    freqs = [base ** (-2.0 * i / hs) for i in range(half)]
    # </concept:rope>
    cos, sin = [], []
    for pos in range(offset, offset + T):
        # <concept:rope>
        angles = [pos * f for f in freqs] * 2            # the same angles for both halves
        # </concept:rope>
        cos.append([math.cos(a) for a in angles])
        sin.append([math.sin(a) for a in angles])
    return torch.tensor(cos), torch.tensor(sin)


def apply_rope(x, cos, sin):
    """Rotate every pair (x[i], x[i + hs/2]) of the last dim by its angle.
    x: (..., T, hs), cos / sin: (T, hs) broadcast over the leading dims.

        first half:  x1 cos - x2 sin      (= rotate_2d, applied to hs/2 pairs at once)
        second half: x2 cos + x1 sin"""
    half = x.size(-1) // 2
    # <concept:rope>
    x1, x2 = x[..., :half], x[..., half:]
    rotated_half = torch.cat([-x2, x1], dim=-1)          # (..., T, hs)
    return x * cos + rotated_half * sin
    # </concept:rope>


def rope_score(q, k, pos_q, pos_k):
    """The attention score of one query at pos_q against one key at pos_k, after RoPE.
    q, k: (hs,). Because both are rotated, the score depends only on pos_q - pos_k."""
    hs = q.size(0)
    cq, sq = rope_tables(1, hs, offset=pos_q)
    ck, sk = rope_tables(1, hs, offset=pos_k)
    return (apply_rope(q.view(1, hs), cq, sq) * apply_rope(k.view(1, hs), ck, sk)).sum().item()


# =====================================================================================
# Part 2 -- RMSNorm and SwiGLU
# =====================================================================================

# <concept:rmsnorm>
class RMSNorm(nn.Module):
    """LayerNorm without the mean: divide each token vector by its root-mean-square, then
    rescale per channel. One reduction instead of two, no bias -- and it trains as well.
        y = x / sqrt(mean(x^2) + eps) * weight"""

    def __init__(self, ndim, eps=1e-5):
        super().__init__()
        self.weight = nn.Parameter(torch.ones(ndim))              # (C,), no bias
        self.eps = eps

    def forward(self, x):                                         # (B, T, C)
        rms = torch.sqrt((x * x).mean(dim=-1, keepdim=True) + self.eps)   # (B, T, 1)
        return x / rms * self.weight
# </concept:rmsnorm>


# <concept:swiglu>
def silu(x):
    """SiLU (also called swish): x * sigmoid(x). A smooth ReLU, close cousin of GELU."""
    return x * torch.sigmoid(x)


class SwiGLU(nn.Module):
    """Gated MLP: one projection (the gate, through SiLU) multiplies another (the value)
    elementwise, then project back:   c_proj( silu(x W_gate) * (x W_up) ).
    Three matrices instead of two, so the hidden width is ~8/3 C (not 4C) to keep the
    parameter count about the same as the GPT-2 MLP."""

    def __init__(self, n_embd, hidden=None, bias=False):
        super().__init__()
        hidden = hidden or 16 * math.ceil(8 * n_embd / 3 / 16)   # round up to a multiple of 16
        self.w_gate = nn.Linear(n_embd, hidden, bias=bias)       # C -> H
        self.w_up = nn.Linear(n_embd, hidden, bias=bias)         # C -> H
        self.c_proj = nn.Linear(hidden, n_embd, bias=bias)       # H -> C

    def forward(self, x):                                        # (B, T, C)
        return self.c_proj(silu(self.w_gate(x)) * self.w_up(x))  # (B, T, C)
# </concept:swiglu>


# =====================================================================================
# Part 3 -- Grouped-query attention (with RoPE and a KV cache)
# =====================================================================================

@dataclass
class ModernConfig:
    block_size: int = 32
    vocab_size: int = 512
    n_layer: int = 2
    n_head: int = 4           # query heads
    n_kv_head: int = 2        # key/value heads; n_head must be a multiple of it
    n_embd: int = 32
    use_rope: bool = True
    bias: bool = False        # modern models drop the biases in Linear layers


def repeat_kv(x, n_rep):
    """(B, nkv, T, hs) -> (B, nkv * n_rep, T, hs): each key/value head is repeated for the
    n_rep query heads in its group, e.g. nkv=2, n_rep=2 gives heads [0, 0, 1, 1]."""
    if n_rep == 1:
        return x
    return torch.cat([x[:, j:j + 1] for j in range(x.size(1)) for _ in range(n_rep)], dim=1)


def kv_cache_floats(n_layer, n_kv_head, head_size, T, batch_size=1):
    """Numbers stored by a full KV cache: keys AND values (2), for every layer, every
    kv head, every position. GQA divides it by n_head / n_kv_head."""
    return 2 * n_layer * batch_size * n_kv_head * T * head_size


class GroupedQueryAttention(nn.Module):
    """Causal self-attention in which n_head query heads share n_kv_head key/value heads.
    n_kv_head == n_head is ordinary multi-head attention; n_kv_head == 1 is multi-query
    attention (MQA). Fewer kv heads = a smaller KV cache, the memory bottleneck when
    generating long texts, at little cost in quality."""

    def __init__(self, config):
        super().__init__()
        assert config.n_embd % config.n_head == 0 and config.n_head % config.n_kv_head == 0
        self.n_head, self.n_kv_head = config.n_head, config.n_kv_head
        self.hs = config.n_embd // config.n_head
        self.use_rope = config.use_rope
        C, kv_dim = config.n_embd, config.n_kv_head * self.hs
        # <concept:gqa>
        self.q_proj = nn.Linear(C, C, bias=config.bias)           # nh heads of queries
        self.k_proj = nn.Linear(C, kv_dim, bias=config.bias)      # only nkv heads of keys
        self.v_proj = nn.Linear(C, kv_dim, bias=config.bias)      # ... and of values
        # </concept:gqa>
        self.c_proj = nn.Linear(C, C, bias=config.bias)

    def forward(self, x, layer_cache=None):
        B, T, C = x.size()
        nh, nkv, hs = self.n_head, self.n_kv_head, self.hs
        q = self.q_proj(x).view(B, T, nh, hs).transpose(1, 2)     # (B, nh, T, hs)
        k = self.k_proj(x).view(B, T, nkv, hs).transpose(1, 2)    # (B, nkv, T, hs)
        v = self.v_proj(x).view(B, T, nkv, hs).transpose(1, 2)    # (B, nkv, T, hs)

        P = layer_cache["k"].size(2) if layer_cache is not None and "k" in layer_cache else 0
        if self.use_rope:
            # Rotate q and k by their ABSOLUTE positions P..P+T-1; the scores then depend only
            # on RELATIVE positions. Keys are cached already rotated and never change.
            cos, sin = rope_tables(T, hs, offset=P)
            q, k = apply_rope(q, cos, sin), apply_rope(k, cos, sin)

        if layer_cache is not None:                               # the cache holds nkv heads
            if "k" in layer_cache:
                k = torch.cat([layer_cache["k"], k], dim=2)       # (B, nkv, P + T, hs)
                v = torch.cat([layer_cache["v"], v], dim=2)
            layer_cache["k"], layer_cache["v"] = k, v
        T_total = k.size(2)

        # <concept:gqa>
        k = repeat_kv(k, nh // nkv)                               # (B, nh, T_total, hs)
        v = repeat_kv(v, nh // nkv)
        # </concept:gqa>
        # From here on it is exactly the attention of gpt2_reference.py.
        scores = q @ k.transpose(-2, -1) / math.sqrt(hs)          # (B, nh, T, T_total)
        mask = torch.tril(torch.ones(T_total, T_total))[P:, :]
        scores = scores.masked_fill(mask == 0, float("-inf"))
        y = F.softmax(scores, dim=-1) @ v                         # (B, nh, T, hs)
        y = y.transpose(1, 2).contiguous().view(B, T, C)
        return self.c_proj(y)


# =====================================================================================
# Part 4 -- A tiny modern GPT with the same interface as gpt2_reference.GPT
# =====================================================================================

class ModernBlock(nn.Module):
    """Same pre-norm residual block as GPT-2, with the swapped parts."""

    def __init__(self, config):
        super().__init__()
        self.ln_1 = RMSNorm(config.n_embd)
        self.attn = GroupedQueryAttention(config)
        self.ln_2 = RMSNorm(config.n_embd)
        self.mlp = SwiGLU(config.n_embd, bias=config.bias)

    def forward(self, x, layer_cache=None):
        x = x + self.attn(self.ln_1(x), layer_cache)
        x = x + self.mlp(self.ln_2(x))
        return x


class ModernGPT(nn.Module):
    """GPT with RoPE (so NO position table), RMSNorm, SwiGLU and GQA. Same forward
    signature as gpt2_reference.GPT, so ref.generate works unchanged."""

    def __init__(self, config):
        super().__init__()
        self.config = config
        self.wte = nn.Embedding(config.vocab_size, config.n_embd)
        self.h = nn.ModuleList([ModernBlock(config) for _ in range(config.n_layer)])
        self.ln_f = RMSNorm(config.n_embd)
        self.lm_head = nn.Linear(config.n_embd, config.vocab_size, bias=False)
        self.wte.weight = self.lm_head.weight
        ref.GPT.init_weights(self)   # the same N(0, 0.02) init, c_proj scaled by depth

    def num_params(self):
        return sum(p.numel() for p in self.parameters())

    def new_kv_cache(self):
        return [{} for _ in self.h]

    def forward(self, idx, targets=None, kv_cache=None):
        B, T = idx.size()
        P = kv_cache[0]["k"].size(2) if kv_cache is not None and "k" in kv_cache[0] else 0
        assert P + T <= self.config.block_size, "sequence longer than the context window"
        x = self.wte(idx)                                  # no position embedding: RoPE
        for i, block in enumerate(self.h):
            x = block(x, kv_cache[i] if kv_cache is not None else None)
        logits = self.lm_head(self.ln_f(x))                # (B, T, V)
        loss = None
        if targets is not None:
            loss = F.cross_entropy(logits.view(B * T, -1), targets.view(B * T))
        return logits, loss


def main():
    print("== 2-D rotation")
    a, b = (1.0, 2.0), (3.0, -1.0)
    for alpha, beta in [(0.3, 0.1), (1.3, 1.1), (2.0, 1.8)]:          # same difference 0.2
        ra, rb = rotate_2d(*a, alpha), rotate_2d(*b, beta)
        print(f"  rotate a by {alpha}, b by {beta}: a.b = {ra[0] * rb[0] + ra[1] * rb[1]:+.5f}")

    print("== RoPE: the score depends only on the offset pos_q - pos_k")
    torch.manual_seed(0)
    q, k = torch.randn(16), torch.randn(16)
    for pq, pk in [(3, 1), (10, 8), (30, 28), (5, 5), (12, 12)]:
        print(f"  q at {pq:2d}, k at {pk:2d} (offset {pq - pk}): score {rope_score(q, k, pq, pk):+.5f}")

    print("== RMSNorm vs LayerNorm on one vector")
    x = torch.tensor([[[1.0, 2.0, 3.0, 6.0]]])
    print("  RMSNorm  ", [round(v, 4) for v in RMSNorm(4)(x).view(4).tolist()])
    print("  LayerNorm", [round(v, 4) for v in ref.LayerNorm(4)(x).view(4).tolist()])

    print("== GQA: KV-cache size (numbers stored) for 32 heads of size 128, 32 layers, 8192 tokens")
    for nkv in [32, 8, 1]:
        n = kv_cache_floats(32, nkv, 128, 8192)
        print(f"  n_kv_head={nkv:2d}: {n / 1e9:.2f} G numbers = {2 * n / 2 ** 30:.2f} GiB in 16-bit")

    print("== a random GPT-2 and a random modern GPT of the same width (untrained)")
    idx = torch.tensor([[i % 7 for i in range(16)]], dtype=torch.long)
    for name, model in [
        ("GPT-2 ", ref.GPT(ref.GPTConfig(block_size=32, n_layer=2, n_head=4, n_embd=32))),
        ("modern", ModernGPT(ModernConfig())),
    ]:
        cache = model.new_kv_cache()
        model.eval()
        with torch.no_grad():
            model(idx, kv_cache=cache)
        kv = sum(c["k"].numel() + c["v"].numel() for c in cache)
        print(f"  {name}: {model.num_params():6d} params | KV cache for 16 tokens: {kv} numbers")


if __name__ == "__main__":
    main()
