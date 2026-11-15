"""
interp_more.py -- Phase 7, "Looking inside", second half: four tools that came after causal
tracing, each as a few readable lines small enough to check by hand.

Nothing here is trained and no model is loaded: every "model" is a handful of numbers set by hand,
standing in for a real network's activations. Every function runs in well under a second, under
real PyTorch and under minitorch (the numpy torch used in the app). Regions fenced
`# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Linear representations  a concept ("plural") planted as a direction: find it as a
                                  difference of means, read it with a dot product, add it to
                                  change a word; days of the week on a circle, where adding fails
  Part 2  Path and attribution    three heads feed a logit difference directly and through a
          patching                head B; patch one path at a time, and estimate every patch at
                                  once from one gradient (exact when linear, blind when B is off)
  Part 3  Attribution graphs      a two-layer replacement model built from transcoder features
                                  ("Dallas" -> "Texas" -> "say Austin"): edge weights, pruning,
                                  swapping Texas for California, and the error a ReLU leaves
  Part 4  Steering vectors        "Love" minus "Hate" added k times to "the cat sat on the":
                                  a small k nudges the word, a big k breaks the sentence

    python packs/ai/python/interp_more.py               # real torch
    python packs/ai/python/interp_more.py --minitorch   # the numpy torch used in the app

Shapes: N examples, d numbers per activation, n heads or features, V words.
"""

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


# =====================================================================================
# Part 1 -- Linear representations: a concept is a direction
# =====================================================================================
# Park, Choe & Veitch 2023 (ICML 2024) state the hypothesis precisely: a high-level concept, like
# singular -> plural, is one direction, used both to read it (a probe) and to add it (steering).
# The toy: 3-number activations for cat, dog (singular) and cats, dogs (plural), with "plural"
# planted on the second number plus a little noise. The difference of the two groups' means
# finds the direction (Marks & Tegmark 2023: such mean-difference directions are more causal than
# trained probes). Engels et al. 2024 (ICLR 2025) found features that are not one direction:
# days of the week and months lie on a circle in GPT-2 and Mistral 7B.

SINGULAR = [[1.0, 0.0, 2.0], [0.0, 1.0, 1.0]]     # cat, dog
PLURAL = [[1.2, 2.0, 2.0], [-0.2, 3.0, 1.0]]      # cats, dogs
MAT, MATS = [2.0, 0.4, 0.0], [2.0, 2.3, 0.0]      # two words the direction never saw
DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


# <concept:linear-representations>
def mean_diff(pos, neg):         # pos: (N, d), neg: (M, d) activations -> (d,) the direction
    return pos.mean(dim=0) - neg.mean(dim=0)
def read(h, d):                  # how far h points along d: one dot product per row
    return h @ d
# </concept:linear-representations>


def plural_toy():
    """(singular, plural, direction): the two groups (2, 3) each, and their difference of means."""
    s, p = torch.tensor(SINGULAR), torch.tensor(PLURAL)
    return s, p, mean_diff(p, s)


def threshold(pos, neg, d):
    """The cut between the groups along d: halfway between their mean readings."""
    return (read(pos, d).mean().item() + read(neg, d).mean().item()) / 2


def is_plural(h, pos, neg, d):
    """Classify one activation by which side of the halfway cut it reads."""
    return read(h, d).item() > threshold(pos, neg, d)


def noisy_pairs(n, dim=16, noise=1.0, seed=0):
    """n (singular, plural) pairs in `dim` numbers: random words, plural = word + a planted unit
    direction, each with Gaussian noise of size `noise`. Returns (neg, pos, planted)."""
    rng = random.Random(seed)
    planted = [0.0] * dim
    planted[0] = 1.0
    neg, pos = [], []
    for _ in range(n):
        word = [rng.gauss(0.0, 1.0) for _ in range(dim)]
        neg.append([w + rng.gauss(0.0, noise) for w in word])
        pos.append([w + p + rng.gauss(0.0, noise) for w, p in zip(word, planted)])
    return torch.tensor(neg), torch.tensor(pos), torch.tensor(planted)


def cosine(a, b):
    """How closely two directions agree: 1 the same way, 0 at right angles."""
    return ((a @ b) / ((a @ a).sqrt() * (b @ b).sqrt())).item()


def found_vs_planted(n, noise=1.0, seed=0):
    """Cosine between the difference of means over n noisy pairs and the planted direction."""
    neg, pos, planted = noisy_pairs(n, noise=noise, seed=seed)
    return cosine(mean_diff(pos, neg), planted)


def day(k):
    """Day k (0 = Mon) as a point on a circle in 2 numbers, as Engels et al. found them."""
    angle = 2 * math.pi * (k % 7) / 7
    return torch.tensor([math.cos(angle), math.sin(angle)])


def nearest_day(h):
    """The day whose point is closest to h."""
    dists = [((h - day(k)) ** 2).sum().item() for k in range(7)]
    return dists.index(min(dists))


def add_one_day(k):
    """Try "next day" as an addition: add the Mon -> Tue arrow to day k; the nearest day."""
    return nearest_day(day(k) + (day(1) - day(0)))


def rotate_one_day(k):
    """"Next day" as a rotation by a seventh of a turn: right for every day."""
    c, s = math.cos(2 * math.pi / 7), math.sin(2 * math.pi / 7)
    turn = torch.tensor([[c, s], [-s, c]])        # row vector @ turn rotates anticlockwise
    return nearest_day(day(k) @ turn)


# =====================================================================================
# Part 2 -- Path patching and attribution patching
# =====================================================================================
# Wang et al. 2022 (IOI, GPT-2 small, 26 heads in 7 classes) patch one *path*: head A's clean
# output reaches head B, while everything else, including A's direct route to the logits, keeps
# its corrupted value. Attribution patching (Nanda 2023; Syed, Rager & Conmy 2023) estimates
# every patch at once: effect ~ (clean - corrupted activation) . gradient of the metric, the
# gradient taken in the corrupted run. One forward and one backward pass, instead of one run per
# activation. It is a first-order Taylor estimate: exact where the metric is linear, and blind
# where a ReLU, softmax or LayerNorm bends between the two runs.
#
# The toy: heads A1, A2, A3 each write one number into the stream. The metric is a logit
# difference ("Mary" minus "John"): 0.5 x A1 + 0.3 x A3 directly, plus 2 x head B, where
# B = relu(A1 - 1) reads A1.

U = [0.5, 0.0, 0.3]          # each head's direct path to the metric
B_IN = [1.0, 0.0, 0.0]       # head B reads A1
B_BIAS, B_OUT = -1.0, 2.0


def heads_toy():
    """(a_clean, a_bad): what heads A1, A2, A3 write on the clean and the corrupted prompt."""
    return torch.tensor([2.0, 1.0, 0.0]), torch.tensor([0.0, 1.0, 0.5])


def metric(a, a_into_b=None):
    """Logit difference. `a` feeds the direct paths; `a_into_b` (default `a`) is what B reads."""
    if a_into_b is None:
        a_into_b = a
    b = torch.relu(a_into_b @ torch.tensor(B_IN) + B_BIAS)
    return a @ torch.tensor(U) + B_OUT * b


def patched(a_clean, a_bad, i):
    """a_bad with activation i copied in from the clean run."""
    a = a_bad.clone()
    a[i] = a_clean[i]
    return a


def patch_effects(a_clean, a_bad):
    """True activation patching: one run per head, the metric's change from the corrupted run."""
    base = metric(a_bad).item()
    return [metric(patched(a_clean, a_bad, i)).item() - base for i in range(a_bad.numel())]


def path_effects(a_clean, a_bad, i):
    """Head i's effect split by path: (direct only, through B only, both)."""
    p, base = patched(a_clean, a_bad, i), metric(a_bad).item()
    return (metric(p, a_bad).item() - base, metric(a_bad, p).item() - base, metric(p).item() - base)


# <concept:path-patching>
def attribution(f, a_clean, a_bad):      # every patch's effect at once, estimated
    a = a_bad.clone().requires_grad_()
    f(a).backward()                      # one backward pass: d metric / d each activation
    return (a_clean - a_bad) * a.grad    # (n,): first-order guess, one per activation
# </concept:path-patching>


def toward(a_clean, a_bad, t):
    """A milder corruption: t of the way from a_clean to a_bad."""
    return a_clean + t * (a_bad - a_clean)


# =====================================================================================
# Part 3 -- Transcoders and attribution graphs
# =====================================================================================
# A transcoder (Dunefsky, Chlenski & Nanda 2024) replaces an MLP layer: input -> sparse features
# (encoder + ReLU) -> output (decoder), trained to match the MLP's *output*, not to rebuild its
# input as an SAE does. With attention patterns frozen (Ameisen et al. 2025), everything between
# one feature and the next is linear, so feature s's effect on feature t is
#     edge = act_s x (decoder row of s . encoder row of t),
# and the edges form a graph you can prune and draw. Lindsey et al. 2025 found Claude 3.5 Haiku
# answering "Fact: the capital of the state containing Dallas is" via Dallas -> Texas -> Austin.
# This toy rebuilds that two-hop path by hand. Stream: 7 numbers.

STREAM = ["Dallas", "capital", "Oakland", "Texas", "California", "say Austin", "say Sacramento"]
GRAPH_WORDS = ["Austin", "Sacramento"]


def _unit(i, size=7, value=1.0):
    row = [0.0] * size
    row[i] = value
    return row


def graph_toy():
    """(x, E1, b1, D1, E2, b2, D2, U): the prompt's stream at the last token (Dallas and capital
    on), layer 1's transcoder (Texas, California features), layer 2's (say Austin, say
    Sacramento), and the unembedding rows for Austin and Sacramento (with a weak shortcut from
    the Dallas token straight to Austin)."""
    x = torch.tensor([1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0])
    E1 = torch.tensor([_unit(0, value=2.0), _unit(2, value=2.0)])         # Dallas, Oakland
    b1 = torch.tensor([0.0, 0.0])
    D1 = torch.tensor([_unit(3), _unit(4)])                              # write Texas, California
    E2 = torch.tensor([[0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0],              # capital + Texas
                       [0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0]])             # capital + California
    b2 = torch.tensor([-1.0, -1.0])
    D2 = torch.tensor([_unit(5), _unit(6)])
    U = torch.tensor([[0.4, 0.0, 0.0, 0.0, 0.0, 1.5, 0.0],               # Austin (+ shortcut)
                      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.5]])              # Sacramento
    return x, E1, b1, D1, E2, b2, D2, U


def transcoder(h, E, b, D):
    """(features, output): sparse features relu(h E^T + b), and what they write, f @ D."""
    f = torch.relu(h @ E.T + b)
    return f, f @ D


def run_graph(x, E1, b1, D1, E2, b2, D2, U, clamp1=None):
    """The replacement model, residual stream style. clamp1 sets layer 1's features by hand
    (an intervention). Returns (f1, f2, logits)."""
    f1, out1 = transcoder(x, E1, b1, D1)
    if clamp1 is not None:
        f1 = torch.tensor(clamp1)
        out1 = f1 @ D1
    h1 = x + out1
    f2, out2 = transcoder(h1, E2, b2, D2)
    return f1, f2, (h1 + out2) @ U.T


# <concept:attribution-graphs>
def edges(acts, D, target):      # acts: (n,) source strengths; D: (n, d) their decoder rows
    return acts * (D @ target)   # (n,): each source's push on one target (an encoder row)
# </concept:attribution-graphs>


def graph_edges(x, E1, b1, D1, E2, b2, D2, U):
    """Every edge of the toy's graph, as {(source, target): weight}. Tokens are sources whose
    "decoder rows" are their own stream positions. Features that are off (activation 0) are not
    nodes, so no edges reach them."""
    f1, f2, _ = run_graph(x, E1, b1, D1, E2, b2, D2, U)
    tok = torch.tensor([_unit(i) for i in range(7)])                 # a token writes its own slot
    names1, names2 = ["Texas", "California"], ["say Austin", "say Sacramento"]
    out = {}
    for t, row, on in zip(names1, E1, f1.tolist()):                  # tokens -> layer 1
        for s, w in zip(STREAM[:3], edges(x, tok, row).tolist()[:3]):
            out[(s, t)] = w if on > 0 else 0.0                       # an off feature: no node
    for t, row, on in zip(names2, E2, f2.tolist()):                  # tokens, layer 1 -> layer 2
        if on <= 0:
            continue
        for s, w in zip(STREAM[:3], edges(x, tok, row).tolist()[:3]):
            out[(s, t)] = w
        for s, w in zip(names1, edges(f1, D1, row).tolist()):
            out[(s, t)] = w
    for t, row in zip(GRAPH_WORDS, U):                               # everything -> logits
        for s, w in zip(STREAM[:3], edges(x, tok, row).tolist()[:3]):
            out[(s, t)] = w
        for s, w in zip(names1, edges(f1, D1, row).tolist()):
            out[(s, t)] = w
        for s, w in zip(names2, edges(f2, D2, row).tolist()):
            out[(s, t)] = w
    return out


def prune(graph, keep):
    """Keep only the edges whose size is at least `keep`; zero edges always go."""
    return {k: w for k, w in graph.items() if abs(w) >= keep and w != 0}


def smooth_mlp(z, sharp=5.0):
    """A stand-in for the real MLP's bend: a smooth ReLU, log(1 + e^(sharp z)) / sharp."""
    return torch.log(1 + torch.exp(sharp * z)) / sharp


def error_node(z, sharp=5.0):
    """What the transcoder's ReLU misses of the real MLP at pre-activation z: the error node."""
    return smooth_mlp(z, sharp) - torch.relu(z)


# =====================================================================================
# Part 4 -- Steering vectors
# =====================================================================================
# Turner et al. 2023 (ActAdd): run "Love" and "Hate", take the difference of their activations
# at one layer, and add k times it while the model writes. Representation engineering (Zou et
# al. 2023) and contrastive activation addition (Panickssery et al. 2023) average it over many
# prompt pairs; an SAE feature's decoder row works the same way (Golden Gate Claude, 2024, held
# one at 10 times its maximum). k is the knob: too big, and the sentence breaks.
#
# The toy: the stream at the last "the" of "the cat sat on the" (4 numbers: place, soft,
# positive, negative) and five words. The model would say "mat".

STEER_WORDS = ["mat", "rug", "cozy", "love", "hate"]


def steer_toy():
    """(h, love, hate, W): the prompt's stream, the activations for "Love" and "Hate", and the
    unembedding rows for mat, rug, cozy, love, hate."""
    h = torch.tensor([2.0, 0.5, 0.0, 0.0])
    love, hate = torch.tensor([0.1, 0.0, 1.0, 0.0]), torch.tensor([0.1, 0.0, 0.0, 1.0])
    W = torch.tensor([[1.0, 0.5, 0.0, 0.0],      # mat
                      [1.0, 0.0, 0.0, 0.0],      # rug
                      [0.8, 0.5, 0.6, 0.0],      # cozy: a place word with a warm feel
                      [0.0, 0.0, 1.0, 0.0],      # love
                      [0.0, 0.0, 0.0, 1.0]])     # hate
    return h, love, hate, W


# <concept:steering-vectors>
def steer(h, v, k):              # h: (d,) activation; v: (d,) steering vector
    return h + k * v             # same model, same weights: k is the knob
# </concept:steering-vectors>


def steer_logits(h, v, W, k):
    return steer(h, v, k) @ W.T


def top_word(h, v, W, k, words=STEER_WORDS):
    return words[steer_logits(h, v, W, k).argmax().item()]


def sensible_share(h, v, W, k):
    """Probability on the words that fit "the cat sat on the ___" (mat, rug, cozy)."""
    p = torch.softmax(steer_logits(h, v, W, k), dim=-1)
    return p[:3].sum().item()


def _demo():
    s, p, d = plural_toy()
    print("plural direction:", d.tolist(), "cut:", threshold(p, s, d))
    for n in (2, 20, 200):
        print(f"{n} noisy pairs: cosine with planted {found_vs_planted(n):.2f}")
    print("add Mon->Tue arrow:", [DAYS[add_one_day(k)] for k in range(7)])
    print("rotate a seventh:  ", [DAYS[rotate_one_day(k)] for k in range(7)])
    a_c, a_b = heads_toy()
    print("true patches:", patch_effects(a_c, a_b))
    print("attribution: ", attribution(metric, a_c, a_b).tolist())
    print("A1 by path (direct, via B, both):", path_effects(a_c, a_b, 0))
    g = graph_toy()
    print("graph:", prune(graph_edges(*g), 0.5))
    print("swap Texas for California:", run_graph(*g, clamp1=[0.0, 2.0])[2].tolist())
    h, love, hate, W = steer_toy()
    for k in (0, 2, 8):
        print(f"k={k}: {top_word(h, love - hate, W, k)}, sensible {sensible_share(h, love - hate, W, k):.2f}")


if __name__ == "__main__":
    _demo()
