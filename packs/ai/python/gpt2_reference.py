"""
gpt2_reference.py -- ONE canonical, heavily commented GPT-2, from bytes to generated text.

This file is the single source of every code excerpt in the Learn module.
Regions fenced with `# <concept:ID>` ... `# </concept:ID>` are the slices a learner
sees on that concept's Run tab. The ids match curriculum.toml exactly.

It is written in the style of Karpathy's nanoGPT, with three deliberate constraints:

  1. Clarity over speed. Every step is spelled out; comments give the "why" and the
     tensor shapes, using  B = batch size, T = time (sequence length), C = channels
     (embedding size), nh = number of heads, hs = head size (C // nh), V = vocab size.
  2. A SMALL torch subset (listed in TORCH_SUBSET.md), because a numpy re-implementation
     ("minitorch") runs this exact file in the browser.
  3. No hardware tricks: CPU only, float32, no compile, no fused attention.

Contents (in the order the curriculum teaches them):
  Part 1  Tokenizer: UTF-8 bytes -> byte-level BPE (train / encode / decode)
  Part 2  Data: (B, T) batches with shifted targets
  Part 3  Model: embeddings, LayerNorm, attention, MLP, blocks, GPT
  Part 4  Training: loss, AdamW, LR schedule, clipping, validation, saving
  Part 5  Inference: greedy / temperature / top-k / top-p sampling, generation, KV cache
"""

import json
import math
import re
from dataclasses import dataclass

import numpy as np
import torch
import torch.nn as nn
from torch.nn import functional as F


# =====================================================================================
# Part 1 -- Tokenizer: text -> bytes -> BPE token ids
# =====================================================================================

# <concept:utf8-bytes>
def text_to_bytes(text):
    """Text -> list of ints in 0..255. UTF-8 uses 1 byte for ASCII and 2-4 for
    everything else, so ANY string (emoji included) becomes bytes with no unknowns."""
    return list(text.encode("utf-8"))


def bytes_to_text(byte_list):
    """The inverse. errors="replace" because a model can emit a byte sequence that is
    not valid UTF-8 (e.g. half of a 2-byte character); we show U+FFFD instead of crashing."""
    return bytes(byte_list).decode("utf-8", errors="replace")
# </concept:utf8-bytes>


# The special token that separates documents. It never comes from ordinary text: it is
# added on purpose, and it gets the very last id in the vocabulary.
ENDOFTEXT = "<|endoftext|>"

# GPT-2 first splits text into "chunks" (words, numbers, punctuation runs, whitespace)
# and only merges bytes INSIDE a chunk, so a token never spans " the" + "," etc.
# This is GPT-2's pattern rewritten for Python's built-in `re`
# ([^\W\d_] means "a letter in any script").
SPLIT_PATTERN = r"""'(?:[sdmt]|ll|ve|re)| ?[^\W\d_]+| ?\d+| ?(?:[^\s\w]|_)+|\s+(?!\S)|\s+"""


def get_pair_counts(ids, counts, weight=1):
    """Add every adjacent pair in `ids` to `counts`, e.g. [1, 2, 3] -> (1,2), (2,3).
    `weight` lets us count a chunk that occurs 500 times with one pass."""
    for pair in zip(ids, ids[1:]):
        counts[pair] = counts.get(pair, 0) + weight
    return counts


def merge(ids, pair, new_id):
    """Replace every occurrence of `pair` in `ids` with the single token `new_id`."""
    out = []
    i = 0
    while i < len(ids):
        if i < len(ids) - 1 and ids[i] == pair[0] and ids[i + 1] == pair[1]:
            out.append(new_id)
            i += 2
        else:
            out.append(ids[i])
            i += 1
    return out


def train_bpe(text, vocab_size):
    """Learn merges: start from 256 byte tokens, repeatedly fuse the most frequent
    adjacent pair into a new token. The last id is reserved for <|endoftext|>."""
    num_merges = vocab_size - 256 - 1
    # <concept:bpe>
    # "the cat sat" -> ["the", " cat", " sat"]: pairs are counted INSIDE chunks only.
    chunks = re.findall(SPLIT_PATTERN, text)
    # </concept:bpe>
    # Count each distinct chunk once, with its frequency: same result, far fewer loops.
    chunk_counts = {}
    for chunk in chunks:
        chunk_counts[chunk] = chunk_counts.get(chunk, 0) + 1
    words = [text_to_bytes(chunk) for chunk in chunk_counts]
    freqs = list(chunk_counts.values())

    merges = {}  # (id_a, id_b) -> new_id, in the order they were learned
    for i in range(num_merges):
        counts = {}
        # <concept:bpe>
        for ids, freq in zip(words, freqs):
            get_pair_counts(ids, counts, freq)
        # </concept:bpe>
        if not counts:
            break  # every chunk is already a single token
        # <concept:bpe>
        pair = max(counts, key=counts.get)  # the most frequent pair wins
        words = [merge(ids, pair, 256 + i) for ids in words]  # ... becomes new id 256 + i
        # </concept:bpe>
        merges[pair] = 256 + i
    return Tokenizer(merges)


class Tokenizer:
    """Byte-level BPE tokenizer: 256 byte tokens + learned merges + <|endoftext|>."""

    def __init__(self, merges):
        self.merges = merges
        # <concept:vocabulary>
        # The vocabulary maps every token id to the bytes it stands for.
        # Ids 0..255 are the raw bytes; each merge glues two existing tokens together.
        self.vocab = {i: bytes([i]) for i in range(256)}
        for (a, b), new_id in merges.items():  # dicts keep insertion order
            self.vocab[new_id] = self.vocab[a] + self.vocab[b]
        self.eot_id = 256 + len(merges)
        self.vocab[self.eot_id] = ENDOFTEXT.encode("utf-8")
        self.vocab_size = len(self.vocab)
        # </concept:vocabulary>
        self._cache = {}  # chunk -> ids; Shakespeare repeats words a lot

    def _encode_chunk(self, chunk):
        ids = text_to_bytes(chunk)
        while len(ids) >= 2:
            # Apply merges in the order they were LEARNED: find the adjacent pair
            # with the lowest merge id (earliest merge), fuse it, repeat.
            pairs = set(zip(ids, ids[1:]))
            # <concept:bpe>
            pair = min(pairs, key=lambda p: self.merges.get(p, math.inf))
            # </concept:bpe>
            if pair not in self.merges:
                break  # nothing left to merge
            ids = merge(ids, pair, self.merges[pair])
        return ids

    def encode(self, text):
        """Text -> token ids. <|endoftext|> is recognised as ONE special token."""
        ids = []
        for part in re.split("(" + re.escape(ENDOFTEXT) + ")", text):
            if part == ENDOFTEXT:
                ids.append(self.eot_id)
                continue
            for chunk in re.findall(SPLIT_PATTERN, part):
                if chunk not in self._cache:
                    self._cache[chunk] = self._encode_chunk(chunk)
                ids.extend(self._cache[chunk])
        return ids

    def decode(self, ids):
        """Token ids -> text: look up each token's bytes, join, decode UTF-8."""
        return bytes_to_text(b"".join(self.vocab[i] for i in ids))

    def save(self, path):
        """JSON: merges in learned order, every token's bytes as ints, special tokens."""
        data = {
            "type": "byte-level-bpe",
            "pattern": SPLIT_PATTERN,
            "merges": [[a, b] for (a, b) in self.merges],  # merge i creates id 256 + i
            "vocab": {str(i): list(bs) for i, bs in self.vocab.items()},
            "special_tokens": {ENDOFTEXT: self.eot_id},
            "vocab_size": self.vocab_size,
        }
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f)

    @classmethod
    def load(cls, path):
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        merges = {(a, b): 256 + i for i, (a, b) in enumerate(data["merges"])}
        return cls(merges)


# =====================================================================================
# Part 2 -- Data: from one long list of ids to (B, T) training batches
# =====================================================================================

def ids_to_tensor(ids):
    # <concept:tensor>
    # A tensor is an n-dimensional array with a shape and a dtype. Token ids are
    # integers, so dtype=torch.long (int64). Shape: (N,) -- one long row of ids.
    data = torch.tensor(ids, dtype=torch.long)
    # </concept:tensor>
    return data


def train_val_split(data, val_fraction=0.1):
    """First 90% to train on, last 10% held out to measure generalization."""
    n = int(len(data) * (1 - val_fraction))
    return data[:n], data[n:]


# <concept:training-batches>
def get_batch(data, block_size, batch_size):
    """Pick `batch_size` random windows of length `block_size` from `data`.
    x: (B, T) inputs.   y: (B, T) targets = the same windows shifted left by one,
    so y[b, t] is the token that comes right after x[b, t]."""
    # <concept:random-numbers>
    # Random start offsets; torch.manual_seed(...) makes them reproducible.
    ix = torch.randint(len(data) - block_size, (batch_size,)).tolist()
    # </concept:random-numbers>
    # <concept:tensor-indexing>
    x = torch.stack([data[i:i + block_size] for i in ix])  # (B, T)
    # </concept:tensor-indexing>
    # <concept:next-token-prediction>
    y = torch.stack([data[i + 1:i + 1 + block_size] for i in ix])  # (B, T), shifted by one
    # </concept:next-token-prediction>
    return x, y
# </concept:training-batches>


# =====================================================================================
# Part 3 -- The model
# =====================================================================================

@dataclass
class GPTConfig:
    # Hyperparameters: chosen before training, never learned.
    # (Real GPT-2 small: block_size=1024, vocab_size=50257, n_layer=12, n_head=12, n_embd=768.)
    block_size: int = 128   # context window: max tokens the model can see at once
    vocab_size: int = 512   # number of distinct tokens
    n_layer: int = 4        # number of transformer blocks
    n_head: int = 4         # attention heads per block
    n_embd: int = 128       # C: width of every token vector
    dropout: float = 0.0    # probability of zeroing an activation during training


class LayerNorm(nn.Module):
    """Normalize each token vector to mean 0, variance 1, then rescale.
    Same maths (and state_dict keys) as nn.LayerNorm, written out to show the idea."""

    def __init__(self, ndim, eps=1e-5):
        super().__init__()
        # <concept:layernorm>
        # <concept:parameter>
        # Learnable per-channel scale and shift, starting as "do nothing".
        self.weight = nn.Parameter(torch.ones(ndim))   # (C,)
        self.bias = nn.Parameter(torch.zeros(ndim))    # (C,)
        # </concept:parameter>
        # </concept:layernorm>
        self.eps = eps

    def forward(self, x):  # x: (B, T, C)
        # <concept:layernorm>
        # <concept:mean-variance>
        # <concept:tensor-reduction>
        # Reduce over the LAST dim only: one mean/variance per token, not per batch.
        mean = x.mean(dim=-1, keepdim=True)                  # (B, T, 1)
        var = x.var(dim=-1, keepdim=True, unbiased=False)    # (B, T, 1)
        # </concept:tensor-reduction>
        x_hat = (x - mean) / torch.sqrt(var + self.eps)      # (B, T, C), mean 0, var 1
        # </concept:mean-variance>
        return x_hat * self.weight + self.bias               # broadcast (C,) over (B, T, C)
        # </concept:layernorm>


class CausalSelfAttention(nn.Module):
    """Each token builds a weighted average of the value vectors of itself and the
    tokens BEFORE it. Several heads do this in parallel, each in its own subspace."""

    def __init__(self, config):
        super().__init__()
        assert config.n_embd % config.n_head == 0
        # <concept:linear-layer>
        # <concept:query-key-value>
        # Three learned projections of the same input (C -> C each):
        #   query = "what am I looking for?", key = "what do I contain?",
        #   value = "what do I pass on if you attend to me?"
        self.q_proj = nn.Linear(config.n_embd, config.n_embd)
        self.k_proj = nn.Linear(config.n_embd, config.n_embd)
        self.v_proj = nn.Linear(config.n_embd, config.n_embd)
        # </concept:query-key-value>
        # Output projection: mixes the heads back together, (B, T, C) -> (B, T, C).
        self.c_proj = nn.Linear(config.n_embd, config.n_embd)
        # </concept:linear-layer>
        # Dropout zeroes a random fraction of activations during TRAINING only (and scales
        # the rest up to compensate), so no unit can rely on any single other unit.
        # <concept:dropout>
        self.attn_dropout = nn.Dropout(config.dropout)
        # </concept:dropout>
        self.resid_dropout = nn.Dropout(config.dropout)
        self.n_head = config.n_head
        self.n_embd = config.n_embd

    def forward(self, x, layer_cache=None):
        B, T, C = x.size()  # batch, time (new tokens), channels
        nh, hs = self.n_head, C // self.n_head

        # <concept:multi-head-attention>
        q = self.q_proj(x)  # (B, T, C)
        k = self.k_proj(x)  # (B, T, C)
        v = self.v_proj(x)  # (B, T, C)
        # <concept:causal-self-attention>
        # <concept:view-transpose>
        # Split C into nh heads of size hs, then move the head dim next to batch so
        # every head is an independent (T, hs) problem:  (B, T, C) -> (B, nh, T, hs)
        q = q.view(B, T, nh, hs).transpose(1, 2)
        k = k.view(B, T, nh, hs).transpose(1, 2)
        v = v.view(B, T, nh, hs).transpose(1, 2)
        # </concept:view-transpose>
        # </concept:causal-self-attention>
        # </concept:multi-head-attention>

        # During generation, keys and values of earlier tokens never change, so we keep
        # them and only compute k, v for the NEW tokens, then append along time (dim 2).
        if layer_cache is not None:
            # <concept:kv-cache>
            if "k" in layer_cache:
                k = torch.cat([layer_cache["k"], k], dim=2)  # (B, nh, P + T, hs)
                v = torch.cat([layer_cache["v"], v], dim=2)
            layer_cache["k"], layer_cache["v"] = k, v
                # </concept:kv-cache>
        T_total = k.size(2)   # past tokens + new tokens
        P = T_total - T       # number of past (cached) tokens; 0 without a cache

        # <concept:scaled-dot-product-attention>
        # <concept:matmul>
        # <concept:dot-product>
        # Score of query t against key s = dot product q_t . k_s  (similarity).
        # One batched matmul does all of them: (B, nh, T, hs) @ (B, nh, hs, T_total)
        scores = q @ k.transpose(-2, -1)                     # (B, nh, T, T_total)
        # </concept:dot-product>
        # </concept:matmul>
        # Divide by sqrt(hs) so scores keep variance ~1 and softmax doesn't saturate.
        scores = scores / math.sqrt(hs)
        # <concept:causal-mask>
        # Token at position P + t may look at positions 0..P + t, never the future.
        # tril = lower-triangular ones; the rows for our T new tokens are rows P..P+T-1.
        mask = torch.tril(torch.ones(T_total, T_total))[P:, :]  # (T, T_total)
        # -inf becomes exactly 0 after softmax (exp(-inf) = 0): future tokens get no weight.
        # <concept:causal-self-attention>
        scores = scores.masked_fill(mask == 0, float("-inf"))
        # </concept:causal-self-attention>
        # </concept:causal-mask>
        # <concept:softmax>
        att = F.softmax(scores, dim=-1)  # (B, nh, T, T_total), each row sums to 1
        # </concept:softmax>
        # </concept:scaled-dot-product-attention>
        att = self.attn_dropout(att)
        # <concept:scaled-dot-product-attention>
        y = att @ v  # weighted sum of values: (B, nh, T, T_total) @ (B, nh, T_total, hs) -> (B, nh, T, hs)
        # </concept:scaled-dot-product-attention>

        # <concept:multi-head-attention>
        # Put the heads side by side again: (B, nh, T, hs) -> (B, T, nh, hs) -> (B, T, C).
        # transpose only changes strides, so we need contiguous() before view().
        # <concept:causal-self-attention>
        y = y.transpose(1, 2).contiguous().view(B, T, C)
        y = self.resid_dropout(self.c_proj(y))  # (B, T, C)
        # </concept:causal-self-attention>
        # </concept:multi-head-attention>
        return y


# <concept:gelu>
# <concept:activation-function>
def gelu(x):
    """GELU, tanh approximation (what GPT-2 uses): a smooth ReLU. Without a
    nonlinearity, stacked Linear layers would collapse into one Linear layer."""
    # Exact GELU is x * Phi(x), Phi = CDF of the standard normal; this is a fast fit to it.
    return 0.5 * x * (1.0 + torch.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))
# </concept:activation-function>
# </concept:gelu>


class MLP(nn.Module):
    """Per-token feed-forward network: widen 4x, apply GELU, project back.
    Attention moves information BETWEEN tokens; the MLP processes each token alone."""

    def __init__(self, config):
        super().__init__()
        # <concept:mlp-block>
        self.c_fc = nn.Linear(config.n_embd, 4 * config.n_embd)    # C -> 4C
        self.c_proj = nn.Linear(4 * config.n_embd, config.n_embd)  # 4C -> C
        # </concept:mlp-block>
        self.dropout = nn.Dropout(config.dropout)

    def forward(self, x):                  # (B, T, C)
        # <concept:mlp-block>
        # One reading: each c_fc row asks the token a question, GELU keeps the "yes"
        # answers, and c_proj adds one stored vector (its column) per yes, scaled by it.
        x = gelu(self.c_fc(x))             # (B, T, 4C)
        x = self.dropout(self.c_proj(x))   # (B, T, C)
        # </concept:mlp-block>
        return x


class Block(nn.Module):
    """One transformer block, pre-LN: normalize BEFORE each sub-layer, then add the
    sub-layer's output back onto the residual stream. Submodules assigned as attributes
    are registered automatically, so their parameters show up in block.parameters()."""

    def __init__(self, config):
        super().__init__()
        # <concept:nn-module>
        # <concept:transformer-block>
        self.ln_1 = LayerNorm(config.n_embd)
        self.attn = CausalSelfAttention(config)
        self.ln_2 = LayerNorm(config.n_embd)
        self.mlp = MLP(config)
        # </concept:transformer-block>
        # </concept:nn-module>

    def forward(self, x, layer_cache=None):  # x: (B, T, C)
        # <concept:transformer-block>
        # <concept:residual-connection>
        # x is the residual stream: each sub-layer READS a normalized copy and ADDS a
        # small update. The "+" also gives gradients a direct path to early layers.
        x = x + self.attn(self.ln_1(x), layer_cache)
        x = x + self.mlp(self.ln_2(x))
        # </concept:residual-connection>
        # </concept:transformer-block>
        return x  # (B, T, C)


class GPT(nn.Module):

    def __init__(self, config):
        super().__init__()
        self.config = config
        # <concept:embedding>
        # Token embedding: a (V, C) table; row i is the learned vector for token id i.
        self.wte = nn.Embedding(config.vocab_size, config.n_embd)
        # </concept:embedding>
        # <concept:position-embedding>
        # Position embedding: a (block_size, C) table; row t is the vector for "position t".
        self.wpe = nn.Embedding(config.block_size, config.n_embd)
        # </concept:position-embedding>
        self.drop = nn.Dropout(config.dropout)
        self.h = nn.ModuleList([Block(config) for _ in range(config.n_layer)])
        self.ln_f = LayerNorm(config.n_embd)  # final LayerNorm before the output layer
        # <concept:logits>
        # Unembedding: C -> V. One score ("logit") per vocabulary entry.
        self.lm_head = nn.Linear(config.n_embd, config.vocab_size, bias=False)
        # </concept:logits>
        # <concept:weight-tying>
        # Weight tying: the input table and the output layer share ONE (V, C) matrix.
        # A token's input vector is also the direction that scores it as the next token.
        self.wte.weight = self.lm_head.weight
        # </concept:weight-tying>
        self.init_weights()

    def init_weights(self):
        # <concept:normal-distribution>
        # GPT-2 init: every Linear/Embedding weight ~ Normal(mean 0, std 0.02), biases 0.
        for module in self.modules():
            if isinstance(module, nn.Linear):
                # <concept:weight-init>
                torch.nn.init.normal_(module.weight, mean=0.0, std=0.02)
                # </concept:weight-init>
                if module.bias is not None:
                    torch.nn.init.zeros_(module.bias)
            elif isinstance(module, nn.Embedding):
                torch.nn.init.normal_(module.weight, mean=0.0, std=0.02)
        # </concept:normal-distribution>
        # Each block ADDS two outputs (attn, mlp) to the residual stream, so the stream's
        # variance grows with depth. Shrink those final projections by 1/sqrt(2 * n_layer).
        # <concept:weight-init>
        for name, p in self.named_parameters():
            if name.endswith("c_proj.weight"):
                torch.nn.init.normal_(p, mean=0.0, std=0.02 / math.sqrt(2 * self.config.n_layer))
        # </concept:weight-init>

    def num_params(self):
        # parameters() yields the tied matrix once, so it is counted once.
        return sum(p.numel() for p in self.parameters())

    def new_kv_cache(self):
        """An empty cache: one dict per layer, filled with "k" and "v" by attention."""
        return [{} for _ in self.h]

    def forward(self, idx, targets=None, kv_cache=None):
        B, T = idx.size()  # idx: (B, T) token ids
        # With a KV cache, the new tokens sit AFTER the P cached ones.
        P = kv_cache[0]["k"].size(2) if kv_cache is not None and "k" in kv_cache[0] else 0
        assert P + T <= self.config.block_size, "sequence longer than the context window"

        # <concept:position-embedding>
        pos = torch.arange(P, P + T)            # (T,) positions P, P+1, ..., P+T-1
        # </concept:position-embedding>
        # <concept:gpt2-model>
        # <concept:embedding>
        tok_emb = self.wte(idx)                 # (B, T, C): look up one row per id
        # </concept:embedding>
        # Each token is now a vector of n_embd numbers, e.g. tok_emb[0, 0] has shape (C,).
        pos_emb = self.wpe(pos)                 # (T, C)
        # <concept:broadcasting>
        # (B, T, C) + (T, C): the position table is broadcast across the batch dim.
        x = self.drop(tok_emb + pos_emb)        # (B, T, C)
        # </concept:broadcasting>
        # </concept:gpt2-model>

        # <concept:gpt2-model>
        for i, block in enumerate(self.h):
            x = block(x, kv_cache[i] if kv_cache is not None else None)  # (B, T, C)
        # </concept:gpt2-model>
        x = self.ln_f(x)                        # (B, T, C)
        # <concept:gpt2-model>
        # <concept:logits>
        logits = self.lm_head(x)                # (B, T, V): unnormalized next-token scores
        # </concept:logits>
        # </concept:gpt2-model>

        loss = None
        if targets is not None:
            # <concept:loss-function>
            # <concept:cross-entropy-loss>
            # Average over all B*T positions of -log p(correct next token).
            # F.cross_entropy wants (N, V) scores and (N,) class ids, so flatten B and T.
            loss = F.cross_entropy(logits.view(B * T, -1), targets.view(B * T))
            # </concept:cross-entropy-loss>
            # </concept:loss-function>
        return logits, loss


# =====================================================================================
# Part 4 -- Training
# =====================================================================================

@dataclass
class TrainConfig:
    batch_size: int = 32
    max_steps: int = 2000
    learning_rate: float = 3e-3   # peak LR, reached at the end of warmup
    min_lr: float = 3e-4          # LR at the end of cosine decay
    warmup_steps: int = 100
    weight_decay: float = 0.1
    grad_clip: float = 1.0
    eval_interval: int = 250
    eval_iters: int = 20
    seed: int = 1337


# <concept:adamw>
def configure_optimizer(model, tc):
    # Decay only the 2-D weight matrices (Linear, Embedding). Biases and LayerNorm
    # scales are 1-D; pulling them toward zero doesn't regularize anything useful.
    # <concept:weight-decay>
    decay = [p for name, p in model.named_parameters() if p.dim() >= 2]
    # </concept:weight-decay>
    no_decay = [p for name, p in model.named_parameters() if p.dim() < 2]
    groups = [
        {"params": decay, "weight_decay": tc.weight_decay},
        {"params": no_decay, "weight_decay": 0.0},
    ]
    # <concept:adam>
    # Adam keeps a running mean of gradients (momentum, beta1) and of squared gradients
    # (beta2) per parameter. AdamW applies weight decay directly to the weights instead
    # of mixing it into the gradient.
    optimizer = torch.optim.AdamW(groups, lr=tc.learning_rate, betas=(0.9, 0.95), eps=1e-8)
    # </concept:adam>
    return optimizer
# </concept:adamw>


def get_lr(step, tc):
    """Linear warmup from ~0 to the peak LR, then cosine decay down to min_lr."""
    # <concept:lr-schedule>
    if step < tc.warmup_steps:
        return tc.learning_rate * (step + 1) / tc.warmup_steps
    # </concept:lr-schedule>
    if step >= tc.max_steps:
        return tc.min_lr
    # <concept:lr-schedule>
    progress = (step - tc.warmup_steps) / (tc.max_steps - tc.warmup_steps)  # 0 -> 1
    coeff = 0.5 * (1.0 + math.cos(math.pi * progress))                     # 1 -> 0
    return tc.min_lr + coeff * (tc.learning_rate - tc.min_lr)
    # </concept:lr-schedule>


# <concept:validation-loss>
def estimate_loss(model, data, block_size, tc):
    """Average loss over a few random batches, WITHOUT training on them."""
    # <concept:train-eval-mode>
    model.eval()  # eval mode: dropout off, so the measurement is deterministic
    # </concept:train-eval-mode>
    # <concept:no-grad>
    # No backward pass here, so don't record the graph: less memory, faster.
    with torch.no_grad():
        losses = []
        for _ in range(tc.eval_iters):
            x, y = get_batch(data, block_size, tc.batch_size)
            _, loss = model(x, y)
            losses.append(loss.item())
    # </concept:no-grad>
    # <concept:train-eval-mode>
    model.train()  # back to training mode: dropout on again
    # </concept:train-eval-mode>
    return sum(losses) / len(losses)
# </concept:validation-loss>


# <concept:perplexity>
def perplexity(loss):
    """exp(average cross-entropy): the model is "as unsure as a uniform choice among
    this many tokens". A fresh model with V tokens has perplexity ~V."""
    # <concept:exponential>
    return math.exp(loss)  # undo the log: loss = ln(perplexity)
    # </concept:exponential>
# </concept:perplexity>


def train(model, train_data, val_data, tc, log=print):
    """The whole training loop. Returns a history of (step, train_loss, val_loss)."""
    block_size = model.config.block_size
    optimizer = configure_optimizer(model, tc)
    # <concept:train-eval-mode>
    model.train()  # training mode: dropout active
    # </concept:train-eval-mode>
    history = []
    for step in range(tc.max_steps + 1):
        # <concept:lr-schedule>
        lr = get_lr(step, tc)
        # </concept:lr-schedule>
        for group in optimizer.param_groups:
            group["lr"] = lr

        # Every eval_interval steps (and at the end), measure both losses.
        if step % tc.eval_interval == 0 or step == tc.max_steps:
            train_loss = estimate_loss(model, train_data, block_size, tc)
            val_loss = estimate_loss(model, val_data, block_size, tc)
            # <concept:overfitting>
            # If val loss rises while train loss keeps falling, the model is memorizing
            # the training text instead of learning patterns that generalize.
            history.append((step, train_loss, val_loss))
            # </concept:overfitting>
            log(f"step {step:5d} | lr {lr:.2e} | train {train_loss:.4f} "
                f"| val {val_loss:.4f} | val ppl {perplexity(val_loss):.1f}")
        if step == tc.max_steps:
            break

        # <concept:training-loop>
        # <concept:minibatch-sgd>
        # One optimization step on a random minibatch.
        x, y = get_batch(train_data, block_size, tc.batch_size)  # (B, T), (B, T)
        _, loss = model(x, y)
        # <concept:pytorch-autograd>
        optimizer.zero_grad(set_to_none=True)  # .grad accumulates, so clear it first
        # <concept:backpropagation>
        loss.backward()  # fills p.grad for every parameter p
        # </concept:backpropagation>
        # </concept:pytorch-autograd>
        # <concept:gradient-clipping>
        # <concept:vector-norm>
        # If the norm (length) of ALL gradients taken as one long vector exceeds
        # grad_clip, scale them down to that length. Stops one bad batch from blowing up.
        torch.nn.utils.clip_grad_norm_(model.parameters(), tc.grad_clip)
        # </concept:vector-norm>
        # </concept:gradient-clipping>
        # <concept:gradient-descent>
        optimizer.step()  # move every parameter a small step against its gradient
        # </concept:gradient-descent>
        # </concept:minibatch-sgd>
        # </concept:training-loop>
    return history


def save_weights(model, path):
    """state_dict(): an ordered {name: tensor} of every parameter. We store it as a
    numpy .npz (float32), which the in-browser runtime can read without torch."""
    # <concept:state-dict>
    arrays = {name: t.numpy().astype(np.float32) for name, t in model.state_dict().items()}
    np.savez(path, **arrays)
    # </concept:state-dict>


def load_weights(model, path):
    """Copy saved arrays back into a model built with the SAME config."""
    # <concept:state-dict>
    with np.load(path) as f:
        state = {name: torch.tensor(f[name]) for name in f.files}
    model.load_state_dict(state)
    # </concept:state-dict>
    return model


# =====================================================================================
# Part 5 -- Inference: choosing the next token and generating text
# =====================================================================================

# <concept:greedy-decoding>
def greedy_next(logits):
    """Always pick the highest-scoring token. logits: (B, V) -> (B, 1)."""
    return torch.argmax(logits, dim=-1, keepdim=True)
# </concept:greedy-decoding>


# <concept:temperature>
def apply_temperature(logits, temperature):
    """Divide logits by T before softmax. T < 1 sharpens (safer), T > 1 flattens (wilder)."""
    return logits / temperature
# </concept:temperature>


# <concept:top-k>
def apply_top_k(logits, k):
    """Keep only the k highest logits; the rest become -inf (probability 0)."""
    k = min(k, logits.size(-1))
    values, _ = torch.topk(logits, k)                 # (B, k), sorted high -> low
    kth_best = values[:, -1:]                         # (B, 1)
    return logits.masked_fill(logits < kth_best, float("-inf"))
# </concept:top-k>


def sample_top_p(logits, p):
    """Nucleus sampling: keep the smallest set of top tokens whose probabilities sum
    to >= p, renormalize, and sample from it. logits: (B, V) -> (B, 1)."""
    # <concept:top-p>
    sorted_logits, sorted_idx = torch.sort(logits, dim=-1, descending=True)  # (B, V)
    probs = F.softmax(sorted_logits, dim=-1)
    cumulative = torch.cumsum(probs, dim=-1)
    # Drop a token if the tokens ranked above it already reach p (the top one always stays).
    remove = (cumulative - probs) > p
    sorted_logits = sorted_logits.masked_fill(remove, float("-inf"))
    # </concept:top-p>
    choice = torch.multinomial(F.softmax(sorted_logits, dim=-1), num_samples=1)  # (B, 1) rank
    return torch.gather(sorted_idx, -1, choice)  # map rank back to token id


def sample_next(logits, temperature=1.0, top_k=None, top_p=None, greedy=False):
    """logits: (B, V) scores for the next token -> (B, 1) chosen token ids."""
    if greedy:
        return greedy_next(logits)
    logits = apply_temperature(logits, temperature)
    if top_k is not None:
        logits = apply_top_k(logits, top_k)
    if top_p is not None:
        return sample_top_p(logits, top_p)
    # <concept:categorical-sampling>
    # <concept:probability-distribution>
    probs = F.softmax(logits, dim=-1)  # (B, V): non-negative, each row sums to 1
    # </concept:probability-distribution>
    # Draw one token per row with probability probs[b, i].
    return torch.multinomial(probs, num_samples=1)  # (B, 1)
    # </concept:categorical-sampling>


def generate(model, idx, max_new_tokens, temperature=1.0, top_k=None, top_p=None,
             greedy=False, use_cache=True, stop_at=None):
    """Append max_new_tokens tokens to idx (B, T), one at a time, each conditioned on
    everything so far. Stops early at token `stop_at` (e.g. <|endoftext|>) when B == 1."""
    block_size = model.config.block_size
    model.eval()
    cache = None
    with torch.no_grad():
        for _ in range(max_new_tokens):
            if not use_cache:
                # <concept:context-window>
                # The model only knows block_size positions: feed the LAST block_size tokens.
                idx_cond = idx[:, -block_size:]
                # </concept:context-window>
                logits, _ = model(idx_cond)                          # (B, T, V)
            else:
                if cache is None or cache[0]["k"].size(2) >= block_size:
                    # Start (or, once the window is full, restart) the cache from the
                    # cropped context: positions shift, so old keys can't be reused.
                    cache = model.new_kv_cache()
                    logits, _ = model(idx[:, -block_size:], kv_cache=cache)
                else:
                    # <concept:kv-cache>
                    # Only the newest token goes through the model; the rest is cached.
                    logits, _ = model(idx[:, -1:], kv_cache=cache)   # (B, 1, V)
                    # </concept:kv-cache>
            # <concept:autoregressive-generation>
            logits = logits[:, -1, :]                                # (B, V): last position only
            idx_next = sample_next(logits, temperature, top_k, top_p, greedy)  # (B, 1)
            idx = torch.cat([idx, idx_next], dim=1)                  # (B, T + 1)
            if stop_at is not None and idx.size(0) == 1 and idx_next.item() == stop_at:
                break
            # </concept:autoregressive-generation>
    return idx


def generate_text(model, tokenizer, prompt, max_new_tokens=100, **kwargs):
    """Convenience wrapper: string in, string out."""
    ids = tokenizer.encode(prompt) or [tokenizer.eot_id]
    idx = torch.tensor([ids], dtype=torch.long)  # (1, T)
    out = generate(model, idx, max_new_tokens, stop_at=tokenizer.eot_id, **kwargs)
    return tokenizer.decode(out[0].tolist())
