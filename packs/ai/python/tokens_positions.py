"""
tokens_positions.py -- Phase 10, "Tokens and positions, revisited": four design choices at the two
ends of a model (how text becomes tokens, how positions and lookups work), each as a few readable
lines small enough to check by hand.

Nothing here is trained and no model is loaded. The tokenizers are tiny byte-level BPEs trained in
milliseconds on a few sentences with `gpt2_reference.train_bpe` (read-only reuse); the embeddings
are hand-planted vectors standing in for a trained embedding model. Every function runs in well
under a second, under real PyTorch and under minitorch (the numpy torch used in the app).
Randomness uses Python's `random` with fixed seeds, so both backends give the same numbers.
Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Tokenizer design       vocabulary size trades shorter sequences for a bigger embedding
                                 table and rarer tokens; SentencePiece's visible spaces; byte
                                 fallback (nothing is unknown); unigram picks the likeliest split
  Part 2  Tokenization quirks    a username in the tokenizer's text but not the model's becomes an
                                 untrained (glitch) token; letters hidden inside tokens; three ways
                                 to split digits; the same sentence costing more tokens in Greek;
                                 a prompt's trailing space
  Part 3  Position mixing        RoPE layers with chunked local attention, every 4th layer NoPE
                                 with global attention; how a causal mask alone reveals position;
                                 the key/value cache the mix saves; partial RoPE
  Part 4  Matryoshka embeddings  vectors with coarse-to-fine information in their first numbers:
                                 truncate + renormalize, recall against prefix length, a loss
                                 summed over prefix lengths, shortlist-then-rerank search

    python packs/ai/python/tokens_positions.py               # real torch
    python packs/ai/python/tokens_positions.py --minitorch   # the numpy torch used in the app

Shapes: V vocabulary entries, C numbers per embedding row, T positions, N documents, D dimensions.
"""

import math
import os
import random
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402

import gpt2_reference as ref  # noqa: E402  (read-only: train_bpe, Tokenizer, SPLIT_PATTERN)


# =====================================================================================
# Part 1 -- Tokenizer design: vocabulary size, SentencePiece and byte fallback
# =====================================================================================
# A bigger vocabulary means each token covers more text: shorter sequences, so attention is cheaper
# and more text fits in the context. The price: the embedding table (V, C) and the output layer
# (C, V) grow with V, and each extra token is rarer, so it gets fewer training updates.
# Real sizes: GPT-2 50,257; Llama 2 32,000 (SentencePiece); Llama 3 128,256 (128,000 + 256
# special; "up to 15% fewer tokens compared to Llama 2", Meta 2024); Gemma 256,000 (Gemma Team
# 2024: SentencePiece, split digits, byte-level encodings for unknown tokens); GPT-4o's o200k_base
# about 200,000.
#
# SentencePiece (Kudo & Richardson 2018) reads raw text, spaces included: a space becomes the
# visible character "▁" (U+2581), so decoding is just joining pieces. It trains either BPE or a
# unigram language model (Kudo 2018): start from a big vocabulary and drop the pieces whose removal
# hurts the likelihood least; encode by picking the split with the highest total log-probability.
# Byte fallback: a character not in the vocabulary becomes its UTF-8 bytes, "<0xC3>", "<0xA9>".

CORPUS = (
    "the cat sat on the mat. the dog sat on the rug. the cat saw the dog and the dog saw the cat. "
    "a small cat sat by the warm window and watched the birds in the garden. "
    "the old dog slept under the kitchen table while the rain fell on the roof. "
    "after dinner the children played with the cat, and the cat chased a ball of red string. "
    "the mat was soft, the rug was thick, and the house was quiet in the evening. "
    "in the morning the cat sat on the mat again, waiting for breakfast near the door. "
) * 3
SENTENCE = "the cat sat on the mat"
VOCAB_SIZES = {"GPT-2": 50_257, "Llama 2": 32_000, "Llama 3": 128_256, "Gemma": 256_000}


def toy_bpe(merges, text=CORPUS):
    """A byte-level BPE with `merges` learned merges (vocabulary 256 + merges + 1 special)."""
    return ref.train_bpe(text, 256 + merges + 1)


def embedding_params(vocab, width, tied=True):
    """Numbers in the (V, C) embedding table, plus the (C, V) output layer when it isn't tied."""
    return vocab * width * (1 if tied else 2)


def vocab_sweep(merge_counts=(0, 32, 64, 128, 256), text=CORPUS):
    """[(merges, tokens for SENTENCE, tokens for the whole text, average uses per token used)]."""
    rows = []
    for m in merge_counts:
        tok = toy_bpe(m, text)
        ids = tok.encode(text)
        used = len(set(ids))
        rows.append((m, len(tok.encode(SENTENCE)), len(ids), round(len(ids) / used, 1)))
    return rows


def sp_text(text):
    """SentencePiece's view of raw text: every space is the visible character ▁, plus one in front."""
    return "▁" + text.replace(" ", "▁")


# <concept:tokenizer-design>
def byte_fallback(text, vocab):  # vocab: a set of known characters
    out = []
    for ch in text:              # a known character is one piece; anything else, its UTF-8 bytes
        out += [ch] if ch in vocab else [f"<0x{b:02X}>" for b in ch.encode("utf-8")]
    return out
# </concept:tokenizer-design>


def unigram_split(word, logp):
    """The split of `word` into pieces from `logp` (piece -> log-probability) with the highest total
    log-probability: a unigram tokenizer's encoding. Returns (pieces, total)."""
    best = [(0.0, [])] + [None] * len(word)        # best[i]: best split of word[:i]
    for end in range(1, len(word) + 1):
        for start in range(end):
            piece = word[start:end]
            if piece in logp and best[start] is not None:
                score = best[start][0] + logp[piece]
                if best[end] is None or score > best[end][0]:
                    best[end] = (score, best[start][1] + [piece])
    return (best[-1][1], best[-1][0]) if best[-1] else (None, -math.inf)


# =====================================================================================
# Part 2 -- Tokenization quirks: glitch tokens, letters, digits, languages, spaces
# =====================================================================================
# Glitch tokens (Rumbelow & Watkins 2023, "SolidGoldMagikarp"): GPT-2's tokenizer learned tokens
# such as " SolidGoldMagikarp", a username frequent in the text the tokenizer was built from (a
# Reddit counting thread), but rare or absent in the model's training text. Their embedding rows
# get (almost) no gradient, so they stay near where they started, and prompts with them made GPT-3
# behave strangely. The toy: the tokenizer's text has a counting thread by "catnipking"; the model's
# text doesn't.
#
# Letters: the model sees ids, not letters, so "how many r's in strawberry" asks about letters
# hidden inside a few tokens. Digits: GPT-2 keeps a whole digit run as one chunk and BPE merges
# whatever digit pairs were frequent, so similar numbers split differently; LLaMA (Touvron et al.
# 2023) and Gemma split every digit; Llama 3's pre-tokenizer cuts digit runs into groups of up to
# three, left to right (\p{N}{1,3}). Languages (Petrov et al. 2023): the same text can take up to
# 15 times more tokens in some languages than in English. Spaces: GPT-2 tokens carry a leading
# space, so a prompt ending in " " leaves a lone space token the model rarely saw before a word.

COUNTING = "".join(f"catnipking counted {n}. " for n in range(1, 41))
QUIRK_TEXT = CORPUS + "the cat ate strawberry jam for breakfast. " * 4
GREEK = "η γάτα κάθισε στο χαλί"        # roughly "the cat sat on the rug"


TOKENIZER_TEXT = QUIRK_TEXT + COUNTING  # the tokenizer's training text; the model trains on QUIRK_TEXT


def glitch_tokenizer(merges=96):
    """Trained on the model's text plus the counting thread the model never sees."""
    return toy_bpe(merges, TOKENIZER_TEXT)


def pieces(tok, text):
    """The text of each token, so you can see the splits."""
    return [tok.decode([i]) for i in tok.encode(text)]


# <concept:tokenization-quirks>
def untrained_tokens(tok, tokenizer_text, model_text):   # in the tokenizer's text, not the model's
    unseen = set(tok.encode(tokenizer_text)) - set(tok.encode(model_text))
    return sorted(tok.decode([i]) for i in unseen)
# </concept:tokenization-quirks>


def rows_with_gradient(tok, model_text, width=4):
    """Train-free check of why glitch tokens stay untrained: one backward pass of a toy loss over
    the model's text through an embedding table. Returns the set of row ids whose gradient is
    non-zero (only the ids that appear)."""
    torch.manual_seed(0)
    table = torch.nn.Embedding(tok.vocab_size, width)
    ids = torch.tensor(tok.encode(model_text), dtype=torch.long)
    (table(ids) ** 2).sum().backward()
    norms = (table.weight.grad ** 2).sum(dim=-1).tolist()
    return {i for i, n in enumerate(norms) if n > 0}


def split_digits(number, group=None):
    """Three pre-tokenizer choices for a digit run: None keeps it whole (GPT-2 then lets BPE merge
    inside it), 1 splits every digit (LLaMA, Gemma), 3 cuts groups of up to 3, left to right
    (Llama 3)."""
    return [number] if group is None else re.findall(r"\d{1,%d}" % group, number)


def token_ratio(tok, text, english=SENTENCE):
    """How many times more tokens `text` costs than the English sentence."""
    return len(tok.encode(text)) / len(tok.encode(english))


# =====================================================================================
# Part 3 -- Position mixing: RoPE layers with position-free (NoPE) layers
# =====================================================================================
# Kazemnejad et al. 2023 (NeurIPS): a decoder with causal attention and no positional encoding
# (NoPE) can still recover position, and generalized to longer inputs better than RoPE on their
# small tasks. The causal mask leaks it: token t averages over t + 1 tokens, so anything only the
# first token carries arrives diluted to 1 / (t + 1).
# Current models interleave: Llama 4 (Meta 2025, "iRoPE"): RoPE in most layers, with attention
# chunked into 8,192-token blocks, and every 4th layer NoPE with attention over the full context;
# plus inference-time temperature scaling of attention. Cohere's Command A (2025): 3 sliding-window
# (4,096) layers with RoPE, then one global layer with no positional embeddings. SmolLM3 (Hugging
# Face 2025): RoPE removed from every 4th layer. RoPE layers keep local order sharp; NoPE layers
# never meet an unseen RoPE angle, so they carry long-range lookups.
# Partial RoPE: GPT-NeoX-20B (Black et al. 2022) rotates only the first 25% of each head's numbers;
# the rest score like a NoPE layer.

LLAMA4_CHUNK = 8_192
COMMAND_A_WINDOW = 4_096


# <concept:position-mixing>
def layer_plan(n_layers, every=4):   # every 4th layer: no RoPE, sees everything
    return ["nope" if (i + 1) % every == 0 else "rope" for i in range(n_layers)]

def can_see(q, k, kind, chunk):      # may the query at position q attend to the key at k?
    return k <= q and (kind == "nope" or k // chunk == q // chunk)
# </concept:position-mixing>


def mask(T, kind, chunk):
    """(T, T) tensor of 1s where can_see, 0s elsewhere."""
    return torch.tensor([[1.0 if can_see(q, k, kind, chunk) else 0.0 for k in range(T)] for q in range(T)])


def kv_entries(n_layers, T, chunk, every=4):
    """Keys kept in the cache per head while generating at position T: a NoPE (global) layer keeps all
    T; a chunked RoPE layer needs only the current chunk, at most `chunk`."""
    return sum(T if kind == "nope" else min(T, chunk) for kind in layer_plan(n_layers, every))


def causal_average(T):
    """NoPE's hidden position signal: equal scores, causal mask, value 1 on the first token only.
    Returns what each position reads: 1 / (t + 1)."""
    scores = torch.zeros(T, T).masked_fill(torch.tril(torch.ones(T, T)) == 0, float("-inf"))
    weights = F.softmax(scores, dim=-1)
    values = torch.tensor([1.0] + [0.0] * (T - 1))
    return (weights @ values).tolist()


def partial_rope_score(q, k, pos_q, pos_k, rotated_pairs, speed=0.5):
    """Score of q at pos_q against k at pos_k when only the first `rotated_pairs` (x, y) pairs turn
    (pair j turns speed / 10**j radians per position). Returns (rotated part, unrotated part)."""
    rot, plain = 0.0, 0.0
    for j in range(len(q) // 2):
        qx, qy, kx, ky = q[2 * j], q[2 * j + 1], k[2 * j], k[2 * j + 1]
        if j < rotated_pairs:
            a = (pos_q - pos_k) * speed / 10 ** j   # turning both by their angles = turning by the gap
            rot += (qx * math.cos(a) - qy * math.sin(a)) * kx + (qx * math.sin(a) + qy * math.cos(a)) * ky
        else:
            plain += qx * kx + qy * ky
    return rot, plain


# =====================================================================================
# Part 4 -- Matryoshka embeddings: one vector, any length
# =====================================================================================
# Kusupati et al. 2022 (NeurIPS): train so the first 8, 16, ..., D numbers each work as an
# embedding on their own, by adding the loss computed at each prefix length. At query time, keep the
# first m numbers and rescale to length 1. Used by OpenAI's text-embedding-3 (`dimensions`: 1,536 or
# 3,072 by default; 3-large at 256 beats ada-002 at 1,536 on MTEB) and nomic-embed-text-v1.5 (768
# down to 64). Adaptive retrieval: shortlist with short vectors, rerank the shortlist with full ones.
#
# The toy: 64 documents with 16 random numbers each, number j scaled by 0.85 ** j, so the first
# numbers vary most and say most about which document it is: most informative first, as Matryoshka
# training arranges. An ordinary embedding holds the same information spread over all 16 numbers:
# here, the same vectors turned by a fixed random rotation, which changes no full-length cosine.
# Queries are their document plus a little noise (a paraphrase).

D = 16
DECAY = 0.85


def _unit_list(v):
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


def planted_docs(n=64, seed=0):
    """(n, 16) document vectors, most informative numbers first."""
    rng = random.Random(seed)
    return torch.tensor([[rng.gauss(0, 1) * DECAY ** j for j in range(D)] for _ in range(n)])


def rotation(seed=0):
    """A fixed random (16, 16) rotation (Gram-Schmidt on seeded random rows)."""
    rng = random.Random(seed)
    basis = []
    while len(basis) < D:
        v = [rng.gauss(0, 1) for _ in range(D)]
        for b in basis:
            d = sum(x * y for x, y in zip(v, b))
            v = [x - d * y for x, y in zip(v, b)]
        basis.append(_unit_list(v))
    return torch.tensor(basis)


def noisy_queries(docs, noise=0.15, seed=1):
    """One query per document: the document plus a little noise."""
    rng = random.Random(seed)
    return torch.tensor([[x + rng.gauss(0, noise) for x in r] for r in docs.tolist()])


def toy_retrieval():
    """(docs, queries) in Matryoshka order and (docs, queries) spread out by the rotation."""
    docs = planted_docs()
    queries = noisy_queries(docs)
    R = rotation()
    return (docs, queries), (docs @ R, queries @ R)


# <concept:matryoshka-embeddings>
def truncate(v, m):                  # keep the first m numbers, rescale each row to length 1
    v = v[..., :m]
    return v / (v * v).sum(dim=-1, keepdim=True).sqrt()

def matryoshka_loss(q, docs, target, sizes):   # q: (B, D), docs: (N, D), target: (B,) doc ids
    return sum(F.cross_entropy(10 * truncate(q, m) @ truncate(docs, m).T, target) for m in sizes)
# </concept:matryoshka-embeddings>


def recall_at_1(docs, queries, m):
    """Share of queries whose top document, using only the first m numbers, is their own."""
    best = torch.argmax(truncate(queries, m) @ truncate(docs, m).T, dim=-1).tolist()
    return sum(1 for i, b in enumerate(best) if b == i) / len(best)


def adaptive_search(q, docs, m, shortlist, k=1):
    """Shortlist `shortlist` documents with the first m numbers, rerank them with all of them."""
    short = torch.topk(truncate(docs, m) @ truncate(q, m), shortlist).indices.tolist()
    full = (truncate(docs, docs.shape[-1]) @ truncate(q, q.shape[-1])).tolist()
    return sorted(short, key=lambda i: -full[i])[:k]


def adaptive_recall(docs, queries, m, shortlist):
    hits = [adaptive_search(queries[i], docs, m, shortlist)[0] == i for i in range(len(docs))]
    return sum(hits) / len(hits)


def storage_bytes(n_docs, dims, bytes_per_number=4):
    """Index size: one float32 (4 bytes) per number."""
    return n_docs * dims * bytes_per_number


def search_multiplies(n_docs, m, shortlist, full):
    """Multiplications: brute force with full vectors vs a short-vector pass plus a full rerank."""
    return n_docs * full, n_docs * m + shortlist * full


def main():
    print("== tokenizer design")
    for row in vocab_sweep():
        print("  merges, sentence tokens, text tokens, uses per token:", row)
    print("  embedding numbers, 50,257 x 4,096:", embedding_params(50_257, 4096))
    print("  byte fallback:", byte_fallback("café", set("caf")))
    print("  unigram:", unigram_split("cats", {"c": -4.0, "a": -4.0, "t": -4.0, "s": -3.0, "cat": -5.0, "at": -4.5}))
    print("== quirks")
    tok = glitch_tokenizer()
    print("  untrained:", untrained_tokens(tok, TOKENIZER_TEXT, QUIRK_TEXT))
    print("  rows with gradient include ' catnipking'?", tok.encode(" catnipking")[0] in rows_with_gradient(tok, QUIRK_TEXT))
    print("  strawberry:", pieces(tok, " strawberry"))
    print("  digits:", split_digits("1234567"), split_digits("1234567", 1), split_digits("1234567", 3))
    print("  Greek costs", round(token_ratio(toy_bpe(64), GREEK), 1), "x the English")
    print("== position mixing")
    print(" ", layer_plan(8), kv_entries(32, 1_000_000, LLAMA4_CHUNK), 32 * 1_000_000)
    print("  causal average:", [round(x, 3) for x in causal_average(5)])
    print("== matryoshka")
    (docs, qs), (sdocs, sqs) = toy_retrieval()
    for m in (2, 4, 8, 16):
        print("  first", m, "numbers: recall", recall_at_1(docs, qs, m), "spread", recall_at_1(sdocs, sqs, m))
    print("  adaptive (4 -> shortlist 8 -> 16):", adaptive_recall(docs, qs, 4, 8))
    target = torch.arange(0, 64)
    print("  loss over prefixes 4, 8, 16:", round(matryoshka_loss(qs, docs, target, (4, 8, 16)).item(), 3),
          "spread:", round(matryoshka_loss(sqs, sdocs, target, (4, 8, 16)).item(), 3))


if __name__ == "__main__":
    main()
