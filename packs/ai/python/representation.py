"""
representation.py -- Phase 10: two ideas about what a model's vectors and outputs stand for.

  Part 1  Contrastive learning (step 50, "Other model families"): pull matching pairs together and
          push everything else in the batch apart. The InfoNCE loss (van den Oord, Li & Vinyals 2018)
          is a softmax over similarities in which the positive must win: cross-entropy with the
          positive as the "right class". SimCLR (Chen et al. 2020) makes the positive pair from two
          random changes ("augmentations") of one image.
  Part 2  Vision-language-action models (step 51, "Learning by acting"): a vision-language model
          whose output tokens include robot actions. RT-2 (Brohan et al. 2023) splits each action
          number's range into 256 equal bins and writes the bin index as a token; decoding the token
          gives back the bin's middle, off by at most half a bin.

Nothing here is trained and no model is loaded: every function works on hand-sized tensors, runs in
well under a second under real PyTorch and under minitorch (the numpy torch used in the app), and
every number on the pages can be checked by hand. Regions fenced `# <concept:ID>` ...
`# </concept:ID>` are the slices a concept page shows.

    python packs/ai/python/representation.py               # real torch
    python packs/ai/python/representation.py --minitorch   # the numpy torch used in the app

Shapes: N pairs in a batch, k candidates for one anchor, d numbers per vector, D action numbers.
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
from torch.nn import functional as F  # noqa: E402


# =====================================================================================
# Part 1 -- Contrastive learning: the InfoNCE loss
# =====================================================================================
# An anchor (one photo crop, one sentence) has one positive (its other crop, its caption) and many
# negatives (everything else in the batch). Scores are cosine similarities: dot products of vectors
# rescaled to length 1. Dividing by a temperature below 1 widens the gaps between scores.

def unit(x):
    """Rescale each row (or a single vector) to length 1, so a dot product is a cosine."""
    return x / (x * x).sum(dim=-1, keepdim=True).sqrt()


def similarities(anchor, candidates):
    """anchor: (d,), candidates: (k, d). Returns the k cosine similarities, shape (k,)."""
    return unit(candidates) @ unit(anchor)


def info_nce(anchor, candidates, temperature=1.0):
    """InfoNCE for one anchor. Row 0 of `candidates` is the positive, rows 1.. are negatives.
    Softmax over the scaled similarities; the loss is -log of the positive's share."""
    # <concept:contrastive-learning>
    logits = similarities(anchor, candidates) / temperature        # (k,): the positive is first
    return F.cross_entropy(logits.view(1, -1), torch.tensor([0]))  # the positive is the "right class"
    # </concept:contrastive-learning>


def positive_share(anchor, candidates, temperature=1.0):
    """The softmax share the positive gets: exp(-info_nce)."""
    return torch.softmax(similarities(anchor, candidates) / temperature, dim=0)[0].item()


def batch_info_nce(a, b, temperature=1.0):
    """In-batch negatives: a, b: (N, d), row i of `a` belongs with row i of `b`. Each row of `a`
    must pick its partner out of all N rows of `b`; the other N - 1 are free negatives."""
    # <concept:contrastive-learning>
    logits = unit(a) @ unit(b).T / temperature                    # (N, N): every pair scored
    return F.cross_entropy(logits, torch.arange(0, a.size(0)))     # the diagonal must win
    # </concept:contrastive-learning>


def guessing_loss(n_candidates):
    """The loss when every candidate scores the same (a collapsed encoder): log k."""
    return math.log(n_candidates)


def two_views(x, noise=0.3):
    """A stand-in for SimCLR's augmentations: two noisy copies of each row of x (N, d). A real
    SimCLR crops, flips and recolours images; here each "image" is a point and a view adds noise."""
    n, d = x.size(0), x.size(1)
    return x + noise * torch.randn(n, d), x + noise * torch.randn(n, d)


# =====================================================================================
# Part 2 -- Vision-language-action models: actions written as tokens
# =====================================================================================
# RT-2's action at each step is 8 numbers: 6 for how the gripper moves (x, y, z and three
# rotations), 1 for how open it is, and 1 "stop" flag. Each continuous number is split into 256
# equal bins over its range, and the bin index becomes one token the language model writes.

LOW, HIGH, BINS = -1.0, 1.0, 256


def action_to_tokens(action, low=LOW, high=HIGH, bins=BINS):
    """action: (D,) floats in [low, high]. Returns (D,) int64 bin indices 0..bins-1."""
    # <concept:vla>
    scaled = (action - low) / (high - low) * bins          # 0 .. bins across the range
    return scaled.clamp(min=0, max=bins - 1).long()        # which bin: an integer token
    # </concept:vla>


def tokens_to_action(tokens, low=LOW, high=HIGH, bins=BINS):
    """tokens: (D,) bin indices. Returns (D,) floats: the middle of each bin."""
    # <concept:vla>
    width = (high - low) / bins
    return low + (tokens.float() + 0.5) * width            # back to a number: the bin's middle
    # </concept:vla>


def max_rounding_error(low=LOW, high=HIGH, bins=BINS):
    """The worst gap between an action and its decoded token: half a bin."""
    return (high - low) / bins / 2


def action_text(tokens):
    """What the language model actually writes: the bin indices as numbers separated by spaces."""
    return " ".join(str(int(t)) for t in tokens.tolist())


def parse_action_text(text, low=LOW, high=HIGH, bins=BINS):
    """Read the model's written action back into numbers."""
    return tokens_to_action(torch.tensor([int(w) for w in text.split()], dtype=torch.long), low, high, bins)


def main():
    anchor = torch.tensor([1.0, 0.0])
    cands = torch.tensor([[0.8, 0.6], [0.0, 1.0], [-1.0, 0.0]])
    print("InfoNCE, temperature 1:", round(info_nce(anchor, cands).item(), 3),
          " guessing:", round(guessing_loss(3), 3))
    action = torch.tensor([0.3, -0.52, 0.9])
    tokens = action_to_tokens(action)
    print("action", action.tolist(), "-> tokens", action_text(tokens), "->", tokens_to_action(tokens).tolist())


if __name__ == "__main__":
    main()
