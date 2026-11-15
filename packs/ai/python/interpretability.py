"""
interpretability.py -- Phase 7, "Looking inside": how people read what a model has learned,
and how they measure what it can do, each idea as a few readable lines on hand-sized tensors.

Nothing here is trained and no model is loaded. Attention patterns, feature directions and
dictionaries are written by hand so every number can be checked on paper. Regions fenced
`# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Induction heads        a previous-token head, then an induction head that finds the
                                 last time the current token appeared and copies what came next
  Part 2  Superposition          3 features stored as directions in 2 numbers, read back with dot
                                 products and a ReLU; fine when features are rare, bad when common
  Part 3  Sparse autoencoders    encode activations into a wider, mostly-zero code; decode; the
                                 loss = rebuild error + an L1 penalty; steering by turning one up
  Part 4  Evals                  exact match, multiple-choice accuracy, pass@k, standard error,
                                 paired comparison, and what leaked test questions do to a score
  Part 5  Logit lens and probes  send a middle layer's residual stream through the final LayerNorm
                                 and unembedding to see what it would predict now; a probe is a
                                 tiny classifier trained on those vectors
  Part 6  Causal tracing         run a clean and a corrupted input, copy one activation from the
                                 clean run into the corrupted one, and see how much of the answer
                                 comes back (activation patching)

On the path the order is 1, 5, 2, 3, 6, 4 (induction heads, logit lens, superposition, sparse
autoencoders, causal tracing, evals); the parts are numbered in the order they were written.

    python packs/ai/python/interpretability.py               # real torch
    python packs/ai/python/interpretability.py --minitorch   # the numpy torch used in the app

Shapes: T tokens, V vocabulary, n features, d dimensions (n > d in superposition), N inputs,
m dictionary units (SAE features, m > d).
"""

import itertools
import math
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402
from torch.nn import functional as F  # noqa: E402


# =====================================================================================
# Part 1 -- Induction heads: attention that copies an earlier pattern
# =====================================================================================
# Two heads in a row (Olsson et al. 2022). Head 1, a previous-token head, writes into each
# position's residual stream which token came just before it. Head 2, the induction head,
# compares the current token with those "previous tokens": a match at position s means "last
# time my token appeared, s came right after it", so it copies the token at s.
# "<s> Harry Potter went home . Harry" -> at the last "Harry" it copies "Potter".
# Weights are hand-built (no training): `strength` makes softmax nearly all-or-nothing.

def one_hot(tokens):
    """tokens: list of strings -> x: (T, V) one row per token, and the vocabulary (first
    appearance order)."""
    vocab = list(dict.fromkeys(tokens))
    ids = torch.tensor([vocab.index(t) for t in tokens], dtype=torch.long)
    return F.one_hot(ids, len(vocab)).float(), vocab


def attend(scores):
    """Causal softmax over a (T, T) score matrix: each row mixes itself and earlier positions."""
    T = scores.shape[0]
    allowed = torch.tril(torch.ones(T, T))
    return torch.softmax(scores.masked_fill(allowed == 0, float("-inf")), dim=-1)


def one_back(T):
    """(T, T): 1 where column = row - 1. The pattern a previous-token head learns."""
    ones = torch.ones(T, T)
    return torch.tril(ones, diagonal=-1) - torch.tril(ones, diagonal=-2)


def induction_circuit(x, strength=10.0):
    """x: (T, V) one-hot tokens. Returns (copied, prev_w, ind_w): copied (T, V) is what the
    induction head adds at each position (a guess at the NEXT token); prev_w and ind_w are the
    two heads' (T, T) attention weights."""
    # <concept:induction-heads>
    prev_w = attend(strength * one_back(x.shape[0]))   # head 1: every position looks one back
    prev = prev_w @ x                          # (T, V) added to the stream: "the token before me"
    ind_w = attend(strength * (x @ prev.T))    # head 2: find s whose previous token is my token
    return ind_w @ x, prev_w, ind_w            # copy the token at s: what came next last time
    # </concept:induction-heads>


def harry_potter():
    """The running toy: a start token, then a name that repeats."""
    return ["<s>", "Harry", "Potter", "went", "home", ".", "Harry"]


def guesses(tokens, strength=10.0):
    """The induction head's guess for the next token at every position: (token, weight)."""
    x, vocab = one_hot(tokens)
    copied, _, _ = induction_circuit(x, strength)
    best = copied.argmax(dim=-1).tolist()
    return [(vocab[i], copied[t, i].item()) for t, i in enumerate(best)]


def predict_next(tokens, strength=10.0):
    """(guessed next token, how much of the copy it gets) at the last position."""
    return guesses(tokens, strength)[-1]


WORDS = ["ant", "bee", "cow", "dog", "eel", "fox", "gnu", "hen", "ibis", "jay", "koi", "lynx",
         "mole", "newt", "owl", "pig", "quail", "rat", "seal", "toad"]


def repeated_random(n=8, seed=0):
    """<s>, then n distinct random words, then the same n words again. Meaningless, so only
    copying can predict the second half."""
    words = random.Random(seed).sample(WORDS, n)
    return ["<s>"] + words + words


def copy_accuracy(tokens, strength=10.0):
    """(accuracy in the first copy, accuracy in the second copy): the share of positions whose
    guess equals the real next token. For repeated_random: about 0, then 1."""
    g = [w for w, _ in guesses(tokens, strength)]
    n = (len(tokens) - 1) // 2
    first = [g[t] == tokens[t + 1] for t in range(1, n)]
    second = [g[t] == tokens[t + 1] for t in range(n + 1, 2 * n)]
    return sum(first) / len(first), sum(second) / len(second)


# =====================================================================================
# Part 2 -- Superposition: more features than dimensions
# =====================================================================================
# A feature is something the input may or may not have ("mentions a cat"). Give each feature a
# direction; an input stores the SUM of its features' directions. With 3 features in 2 numbers
# the directions can't all be at right angles, so reading one back picks up a little of the
# others (interference). A ReLU drops the negative part. Elhage et al. 2022, "Toy Models of
# Superposition", do this with learned weights; here the best layout (120 degrees) is written down.

FEATURES = ["cat", "French", "code"]


def spread_directions(n=3):
    """(n, 2): n directions spread evenly around a circle, the first pointing straight up.
    n = 3 gives [0, 1], [-0.87, -0.5], [0.87, -0.5]: 120 degrees apart."""
    angles = [math.pi / 2 + 2 * math.pi * i / n for i in range(n)]
    return torch.tensor([[math.cos(a), math.sin(a)] for a in angles])


def keep_two():
    """The alternative without superposition: 2 features get the 2 axes, the third is dropped."""
    return torch.tensor([[1.0, 0.0], [0.0, 1.0], [0.0, 0.0]])


# <concept:superposition>
def embed(x, W):           # x: (n,) feature strengths; W: (n, d), one direction per feature
    return x @ W           # (d,): every feature's direction, added up
def read_back(h, W):       # (n,): dot h with each direction; ReLU drops negative interference
    return torch.relu(h @ W.T)
# </concept:superposition>


def interference(W):
    """(n, n) dot products between feature directions: 1 on the diagonal for unit directions;
    anything else off the diagonal is what one feature leaks into another's reading."""
    return W @ W.T


def expected_error(W, p):
    """Average squared rebuild error when each feature is on (strength 1) with chance p, on its
    own. Enumerates every on/off pattern and weights it by its chance."""
    n = W.shape[0]
    total = 0.0
    for pattern in itertools.product([0.0, 1.0], repeat=n):
        k = sum(pattern)
        chance = p ** k * (1 - p) ** (n - k)
        x = torch.tensor(pattern)
        total += chance * ((read_back(embed(x, W), W) - x) ** 2).sum().item()
    return total


def max_overlap(d, n=50, seed=0):
    """The largest |dot product| between any two of n random unit directions in d dimensions.
    Near 1 in 2 dimensions; small in 1,000: big spaces have room for many near-perpendicular
    directions."""
    torch.manual_seed(seed)
    v = torch.randn(n, d)
    v = v / (v ** 2).sum(dim=-1, keepdim=True).sqrt()
    dots = (v @ v.T).abs() - torch.eye(n)            # ignore each direction with itself
    return dots.max().item()


def min_angle(d, n=50, seed=0):
    """The smallest angle, in degrees, between any two of n random directions in d numbers.
    0 in 2 numbers; about 84 in 1,000; about 88 in 10,000: nearly at right angles, so each leaks
    under 0.09 (85 to 95 degrees apart) into the others."""
    return math.degrees(math.acos(min(1.0, max_overlap(d, n, seed))))


def superposition_arrows():
    """The picture on the superposition page: each direction as a segment from [0, 0], and cat's
    shadow on French's line: the foot of the drop from cat's tip, at -0.5 times French."""
    W = spread_directions(3)
    foot = (W[0] @ W[1]).item() * W[1]            # -0.5 x French = [0.43, 0.25]
    return W, foot


# =====================================================================================
# Part 3 -- Sparse autoencoders: pulling features apart
# =====================================================================================
# An SAE (sparse autoencoder) reads a model's activations h (d numbers) and rewrites each as m
# feature strengths f, with m much bigger than d and most f zero. The decoder's rows are the
# dictionary: one direction per feature. The loss is rebuild error plus an L1 penalty (the sum
# of the f's), which keeps few features on. Cunningham et al. 2023. Here the dictionary is
# written by hand: the three superposition directions, with the encoder equal to the decoder.

def toy_sae():
    """(E, b, D): encoder (m, d), bias (m,), decoder/dictionary (m, d), with m = 3, d = 2."""
    D = spread_directions(3)
    return D.clone(), torch.zeros(3), D


# <concept:sparse-autoencoders>
def sae_encode(h, E, b):           # h: (N, d) activations -> f: (N, m), mostly zeros
    return torch.relu(h @ E.T + b)
def sae_decode(f, D):              # (N, m) -> (N, d): add up each active feature's direction
    return f @ D
def sae_loss(h, f, D, l1=0.1):     # rebuild well, AND keep few features on
    return ((h - sae_decode(f, D)) ** 2).sum(dim=-1).mean() + l1 * f.abs().sum(dim=-1).mean()
# </concept:sparse-autoencoders>


def sae_inputs():
    """(names, h): activations made of the superposition features: each alone, then cat + French."""
    W = spread_directions(3)
    names = ["cat", "French", "code", "cat + French"]
    return names, torch.stack([W[0], W[1], W[2], W[0] + W[1]])


def two_codes():
    """Two codes for the French activation that BOTH rebuild it exactly (cat + French + code
    adds up to 0): the sparse one the encoder gives, and a dense one. Returns (h, sparse, dense)."""
    h = spread_directions(3)[1:2]                    # (1, 2): French
    return h, torch.tensor([[0.0, 1.0, 0.0]]), torch.tensor([[1.0, 2.0, 1.0]])


def steer(h, E, b, D, unit, value):
    """Set one feature's strength to `value` and rebuild, keeping whatever the SAE couldn't
    explain. This is how Anthropic's "Golden Gate Bridge" feature was turned up."""
    f = sae_encode(h, E, b)
    return h + (value - f[:, unit:unit + 1]) * D[unit]


# =====================================================================================
# Part 4 -- Evals: measuring what a model can do
# =====================================================================================
# A benchmark = fixed questions + a scoring rule. MMLU (Hendrycks et al. 2020): 57 subjects of
# 4-option multiple-choice questions, scored by accuracy. For code, pass@k: the chance that at
# least one of k tries passes the tests (estimated from n tries with c passing; Chen et al.
# 2021). A score from N questions wobbles: its standard error says by how much.

def exact_match(answers, gold, normalize=True):
    """The share of answers equal to the reference. normalize: ignore case and outer spaces."""
    fix = (lambda s: s.strip().lower()) if normalize else (lambda s: s)
    return sum(fix(a) == fix(g) for a, g in zip(answers, gold)) / len(gold)


def toy_benchmark():
    """Five short questions: (model answers, reference answers)."""
    answers = ["4", " paris", "rug", "seven", "Blue"]
    gold = ["4", "Paris", "mat", "7", "blue"]
    return answers, gold


def multiple_choice_accuracy(option_scores, gold):
    """option_scores: (N, K) the model's score for each option; gold: (N,) the right option.
    The model's answer is its highest-scoring option."""
    return (option_scores.argmax(dim=-1) == gold).float().mean().item()


# <concept:evals>
def pass_at_k(n, c, k):            # n tries, c passed: chance at least one of k tries passes
    if n - c < k: return 1.0       # too few failures to fill all k tries
    return 1.0 - math.comb(n - c, k) / math.comb(n, k)   # 1 - chance all k are failures
def standard_error(accuracy, n_questions):   # how far the score may wobble by luck
    return math.sqrt(accuracy * (1 - accuracy) / n_questions)
# </concept:evals>


def contaminated_score(skill, leaked):
    """Leaked test questions are answered from memory: the score mixes memory and skill."""
    return leaked * 1.0 + (1 - leaked) * skill


def paired_standard_error(right_a, right_b):
    """Compare two models on the SAME questions: right_a, right_b are 0/1 per question. Returns
    (gap, standard error of the gap) from the per-question differences b - a. Questions both get
    right or both get wrong give 0 and cancel, so the error bar is smaller than comparing two
    separate scores (unpaired_standard_error)."""
    d = [b - a for a, b in zip(right_a, right_b)]
    n = len(d)
    gap = sum(d) / n
    variance = sum(x * x for x in d) / n - gap ** 2
    return gap, math.sqrt(variance / n)


def unpaired_standard_error(acc_a, acc_b, n_questions):
    """The standard error of a gap between two scores from separate question sets."""
    return math.sqrt(standard_error(acc_a, n_questions) ** 2 + standard_error(acc_b, n_questions) ** 2)


def two_models(n=100, a_only=2, b_only=5, both=78):
    """0/1 answers of models A and B on n shared questions: both right on `both`, only A on
    `a_only`, only B on `b_only`, both wrong on the rest. Defaults: A 80%, B 83%."""
    a = [1] * both + [1] * a_only + [0] * b_only
    b = [1] * both + [0] * a_only + [1] * b_only
    rest = n - len(a)
    return a + [0] * rest, b + [0] * rest


# =====================================================================================
# Part 5 -- Logit lens and probes: reading the middle layers
# =====================================================================================
# Every block adds to the residual stream, and after the last block the model reads it out with
# its final LayerNorm and the unembedding (lm_head). The logit lens (nostalgebraist 2020) applies
# that same read-out to the stream after a MIDDLE block: "what would the model say if it stopped
# here?" The tuned lens (Belrose et al. 2023) first passes each layer through a small learned
# correction. A probe (Alain & Bengio 2016) is a tiny classifier trained on the stream's vectors,
# with the model frozen, to test whether some property can be read from them.
# Toy: C = 4 numbers, vocabulary mat, rug, moon, the stream at the last "the" of "the cat sat on
# the" after the embedding, block 1 and block 2. The final read-out gives the course's 0.66,
# 0.24, 0.10.

LENS_WORDS = ["mat", "rug", "moon"]


def lens_toy():
    """(W, H): unembedding rows (V=3, C=4) for mat, rug, moon, and the residual stream (L=3, C=4)
    at the last "the" after the embedding, after block 1 and after block 2 (the last block)."""
    W = torch.tensor([[1.0, 1.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0], [0.05, 0.05, 0.0, 0.0]])
    H = torch.tensor([[0.0, 0.0, 1.0, -1.0], [2.0, -2.0, 2.0, -2.0], [4.0, 4.0, -4.0, -4.0]])
    return W, H


# <concept:logit-lens>
def final_norm(h, eps=1e-5):    # the model's last LayerNorm (gain 1, shift 0): mean 0, spread 1
    mu = h.mean(dim=-1, keepdim=True)
    return (h - mu) / (h.var(dim=-1, keepdim=True, unbiased=False) + eps).sqrt()
def logit_lens(H, W):           # H: (L, C) the stream after each layer; W: (V, C) unembedding
    return torch.softmax(final_norm(H) @ W.T, dim=-1)   # (L, V): what each layer would say now
# </concept:logit-lens>


def lens_table(H, W, words=LENS_WORDS):
    """One row per layer: {word: probability}, rounded to 2 places."""
    return [dict(zip(words, [round(p, 2) for p in row])) for row in logit_lens(H, W).tolist()]


def probe_data():
    """(tokens, H, noun): the stream after block 1 at each token of "the cat sat on the mat"
    (C = 4, hand-made), and a label per token: 1.0 if it is a noun. Number 4 carries noun-ness."""
    tokens = ["the", "cat", "sat", "on", "the", "mat"]
    H = torch.tensor([[1.0, 0.0, 0.0, -1.0], [0.0, 1.0, 0.0, 1.0], [0.0, 0.0, 1.0, -1.0],
                      [-1.0, 0.0, 0.0, -1.0], [1.0, 0.5, 0.0, -1.0], [0.0, 0.5, 1.0, 1.0]])
    return tokens, H, torch.tensor([0.0, 1.0, 0.0, 0.0, 0.0, 1.0])


def train_probe(H, y, steps=200, lr=0.5):
    """A linear probe: C weights and 1 bias, sigmoid(H @ w + b) = the chance of "yes". Trained by
    hand-written gradient steps on the cross-entropy; the model that made H is not touched."""
    w, b = torch.zeros(H.shape[1]), 0.0
    for _ in range(steps):
        p = torch.sigmoid(H @ w + b)             # (N,) chance of "yes" for each vector
        w = w - lr * (H.T @ (p - y)) / len(y)    # step downhill
        b = b - lr * (p - y).mean().item()
    return w, b


def probe_accuracy(H, y, w, b):
    """The share of vectors the probe labels correctly (yes when its chance is above 0.5)."""
    return ((torch.sigmoid(H @ w + b) > 0.5).float() == y).float().mean().item()


# =====================================================================================
# Part 6 -- Causal tracing: which parts cause the answer
# =====================================================================================
# Meng et al. 2022 ran GPT three times: on a clean prompt, on a corrupted one (noise added to the
# subject's embeddings, so the right answer gets unlikely), and on the corrupted one again with
# ONE hidden state copied in from the clean run. If the answer comes back, that state carries it.
# This is activation patching. Toy model: tokens are 2-number vectors; layer 1 is a ReLU layer
# at each position on its own; layer 2, at the last position only, adds the vector it attends to
# (all its attention on "cat"); lm_head rows are the logits page's mat [1, 0], rug [0, 1], moon
# [0.05, 0].

TRACE_TOKENS = ["the", "cat", "sat", "on", "the"]


def tracing_toy():
    """(X, W1, attn, W): token vectors (T=5, C=2), layer 1's weight (C, C), the last position's
    attention over the 5 positions, and lm_head rows for mat, rug, moon."""
    X = torch.tensor([[0.0, 1.0], [2.0, 0.5], [0.5, -1.0], [0.0, -1.0], [0.0, 1.0]])
    W1 = torch.tensor([[1.0, 0.0], [0.0, 0.0]])            # keeps the first number
    attn = torch.tensor([0.0, 1.0, 0.0, 0.0, 0.0])         # the last "the" looks at "cat"
    W = torch.tensor([[1.0, 0.0], [0.0, 1.0], [0.05, 0.0]])
    return X, W1, attn, W


def corrupt(X, position, noise=(-3.0, 0.2)):
    """A copy of X with noise added to one token's vector (Meng et al. add noise to the subject)."""
    bad = X.clone()
    bad[position] = X[position] + torch.tensor(list(noise))
    return bad


# <concept:circuit-tracing>
def run(X, W1, attn, W, patch=None):    # X: (T, C) tokens; patch: (position, activation) or None
    a = torch.relu(X @ W1)              # layer 1, each position on its own: (T, C)
    if patch is not None:
        a[patch[0]] = patch[1]          # copy one activation in from the clean run
    h = X[-1] + attn @ a                # layer 2, last position: add what it attends to
    return a, torch.softmax(h @ W.T, dim=-1)
# </concept:circuit-tracing>


def restored(p, p_clean, p_bad):
    """The share of the answer's lost probability that a patch brought back: 1 all, 0 none."""
    return (p - p_bad) / (p_clean - p_bad)


def trace(X, bad, W1, attn, W, answer=0):
    """Patch layer 1 at every position in turn: the share of p(answer) restored at each."""
    a_clean, p_clean = run(X, W1, attn, W)
    _, p_bad = run(bad, W1, attn, W)
    shares = []
    for t in range(X.shape[0]):
        _, p = run(bad, W1, attn, W, patch=(t, a_clean[t]))
        shares.append(restored(p[answer].item(), p_clean[answer].item(), p_bad[answer].item()))
    return shares


# =====================================================================================

def _demo():
    print("Harry Potter ... Harry ->", predict_next(harry_potter()))
    print("copy accuracy (first, second copy):", copy_accuracy(repeated_random()))
    W = spread_directions(3)
    print("cat alone reads back:", [round(v, 2) for v in read_back(embed(torch.tensor([1.0, 0.0, 0.0]), W), W).tolist()])
    print("cat + French reads back:", [round(v, 2) for v in read_back(embed(torch.tensor([1.0, 1.0, 0.0]), W), W).tolist()])
    for p in (0.05, 0.5):
        print(f"p={p}: error superposition {expected_error(W, p):.4f}, keep two {expected_error(keep_two(), p):.4f}")
    E, b, D = toy_sae()
    names, h = sae_inputs()
    print("SAE codes:", dict(zip(names, [[round(v, 2) for v in r] for r in sae_encode(h, E, b).tolist()])))
    h, sparse, dense = two_codes()
    print("loss sparse vs dense:", sae_loss(h, sparse, D).item(), sae_loss(h, dense, D).item())
    print("exact match:", exact_match(*toy_benchmark()), exact_match(*toy_benchmark(), normalize=False))
    print("pass@1, pass@2 (n=5, c=2):", pass_at_k(5, 2, 1), pass_at_k(5, 2, 2))
    print("standard error, 80% on 100:", standard_error(0.8, 100))
    print("paired gap and SE:", paired_standard_error(*two_models()), "unpaired SE:", unpaired_standard_error(0.8, 0.83, 100))
    W, H = lens_toy()
    print("logit lens:", lens_table(H, W))
    tokens, Hp, noun = probe_data()
    w, b = train_probe(Hp, noun)
    print("probe accuracy (noun):", probe_accuracy(Hp, noun, w, b))
    X, W1, attn, Wt = tracing_toy()
    print("restored by patching layer 1 at", TRACE_TOKENS, ":", [round(v, 2) for v in trace(X, corrupt(X, 1), W1, attn, Wt)])


if __name__ == "__main__":
    _demo()
