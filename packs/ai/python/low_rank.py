"""
low_rank.py -- a matrix as a few simple pieces (SVD and low rank), and merging fine-tuned models by
adding their weights (model soups, task vectors, TIES).

Nothing here is trained and no model is loaded. Every function runs in well under a second, under
real PyTorch and under minitorch (the numpy torch used in the app). minitorch has no
`torch.linalg.svd`, so the pieces are found by power iteration: multiply a vector by the matrix
over and over until it points along the biggest stretch. Regions fenced `# <concept:ID>` ...
`# </concept:ID>` are the slices a concept page shows.

  Part 1  SVD and low rank   any matrix is a sum of rank-1 pieces sigma * u v^T, biggest first;
                             keeping the top r is the best rank-r copy (Eckart & Young 1936),
                             and costs 2 d r numbers instead of d * d
  Part 2  Model merging      average fine-tunes of one base (Wortsman et al. 2022), add or
                             subtract task vectors = fine-tuned - base (Ilharco et al. 2022),
                             resolve sign clashes with TIES (Yadav et al. 2023); averaging two
                             models that don't share a start breaks them

    python packs/ai/python/low_rank.py               # real torch
    python packs/ai/python/low_rank.py --minitorch   # the numpy torch used in the app

Shapes: W is (m, n); u is (m, 1) and v is (n, 1), columns of length 1; r is the rank kept.
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402


# =====================================================================================
# Part 1 -- SVD: a matrix as a sum of rank-1 pieces, biggest first
# =====================================================================================
# A rank-1 piece is sigma * (column u) @ (row v^T): every row is a multiple of the same row.
# The singular value decomposition writes any W as a sum of such pieces, with u's at right angles
# to each other, v's too, and sigma_1 >= sigma_2 >= ... >= 0. Keeping the first r pieces gives the
# closest rank-r matrix (Eckart & Young 1936); the leftover's size (root of the sum of squared
# cells) is the root of the sum of the dropped sigmas squared.

# The worked example: 2.5 everywhere (sigma 10) plus a small +-0.5 checkerboard (sigma 2).
W_EXAMPLE = [
    [3.0, 2.0, 3.0, 2.0],
    [2.0, 3.0, 2.0, 3.0],
    [3.0, 2.0, 3.0, 2.0],
    [2.0, 3.0, 2.0, 3.0],
]


def start_vector(n):
    """A fixed, deterministic starting column (n, 1): 1, 2, ..., n."""
    return torch.tensor([[float(i + 1)] for i in range(n)])


def size(M):
    """Root of the sum of every cell squared, as a float (how big a matrix is overall)."""
    return float((M * M).sum().sqrt())


def top_piece(W, steps=20):
    """The biggest rank-1 piece of W by power iteration. Returns (sigma: float, u: (m, 1), v: (n, 1))."""
    v = start_vector(W.shape[1])
    # <concept:svd>
    for _ in range(steps):
        v = W.T @ (W @ v)              # each round, the biggest stretch grows fastest
        v = v / size(v)                # rescale v to length 1
    sigma = size(W @ v)                # how far W stretches v: the singular value
    u = W @ v / sigma                  # the matching output direction, length 1
    # </concept:svd>
    return sigma, u, v


def pieces(W, r, steps=20):
    """The top r pieces [(sigma, u, v), ...], biggest first: find one, subtract it, repeat."""
    out, rest = [], W
    for _ in range(r):
        sigma, u, v = top_piece(rest, steps)
        out.append((sigma, u, v))
        rest = rest - sigma * (u @ v.T)
    return out


def low_rank(W, r, steps=20):
    """The best rank-r copy of W: the sum of its top r pieces."""
    approx = torch.zeros(W.shape[0], W.shape[1])
    for sigma, u, v in pieces(W, r, steps):
        approx = approx + sigma * (u @ v.T)
    return approx


def numbers_needed(d, r):
    """(stored in full, stored as r pieces) for a d x d matrix: d * d versus 2 * d * r.
    (Each piece is a d-long column and a d-long row; sigma is folded into one of them.)"""
    return d * d, 2 * d * r


def kept_share(sigmas, r):
    """Share of W's squared size that the top r pieces keep: sum of the first r sigma^2 / all."""
    squares = [s * s for s in sigmas]
    return sum(squares[:r]) / sum(squares)


# =====================================================================================
# Part 2 -- Model merging: one set of weights from several fine-tunes of one base
# =====================================================================================
# Toy weight vectors: a base model and two fine-tunes of it, each moved a little for its task.
BASE = [1.0, 2.0, 0.0, -1.0]
MATH = [1.5, 2.0, 1.0, -1.0]        # fine-tuned on math: task vector [0.5, 0, 1, 0]
CODE = [1.0, 1.0, 0.0, -0.5]        # fine-tuned on code: task vector [0, -1, 0, 0.5]

# <concept:model-merging>
def task_vector(finetuned, base):
    return finetuned - base                        # what fine-tuning changed
def merge(base, task_vectors, lam=1.0):
    return base + lam * sum(task_vectors)          # add skills (lam > 0) or remove one (lam < 0)
def soup(models):
    return sum(models) / len(models)               # plain average of fine-tunes of one base
# </concept:model-merging>


def ties_merge(task_vectors, keep=0.5):
    """TIES-merging on plain lists: (1) trim, keep each vector's largest `keep` share of entries by
    size, zero the rest; (2) elect a sign per position, the sign of the trimmed entries' total;
    (3) average only the entries that agree with that sign. Returns the merged task vector."""
    n = len(task_vectors[0])
    k = round(keep * n)
    trimmed = []
    for t in task_vectors:
        top = set(sorted(range(n), key=lambda i: abs(t[i]), reverse=True)[:k])
        trimmed.append([t[i] if i in top else 0.0 for i in range(n)])
    merged = []
    for i in range(n):
        total = sum(t[i] for t in trimmed)
        agree = [t[i] for t in trimmed if t[i] != 0.0 and (t[i] > 0) == (total > 0)]
        merged.append(sum(agree) / len(agree) if agree else 0.0)
    return merged


# Why merging needs a shared starting point: two networks can compute the same thing with their
# hidden units in a different order. Net B is net A with its two hidden units swapped.
# A net is (W1: 2 x 2 first layer, w2: 2 output weights); out = w2 . relu(W1 @ x).
SWAP_X = [1.0, 3.0]
SWAP_A = ([[1.0, 0.0], [0.0, 1.0]], [2.0, -1.0])
SWAP_B = ([[0.0, 1.0], [1.0, 0.0]], [-1.0, 2.0])


def net(model, x=SWAP_X):
    """out = w2 . relu(W1 @ x) for a tiny one-hidden-layer net, as a float."""
    W1, w2 = torch.tensor(model[0]), torch.tensor(model[1])
    h = torch.relu(W1 @ torch.tensor([[v] for v in x]))
    return float((w2.view(1, -1) @ h).sum())


def average_nets(a, b):
    """Average two tiny nets weight by weight."""
    W1 = ((torch.tensor(a[0]) + torch.tensor(b[0])) / 2).tolist()
    w2 = ((torch.tensor(a[1]) + torch.tensor(b[1])) / 2).tolist()
    return W1, w2


def _demo():
    W = torch.tensor(W_EXAMPLE)
    for sigma, u, v in pieces(W, 2):
        print(f"sigma = {sigma:.3f}  u = {[round(x, 3) for x in u.view(-1).tolist()]}")
    print("rank-1 copy:", low_rank(W, 1).tolist())
    print("leftover size:", size(W - low_rank(W, 1)))
    print("numbers at d=1000, r=10:", numbers_needed(1000, 10))
    base, m, c = torch.tensor(BASE), torch.tensor(MATH), torch.tensor(CODE)
    tm, tc = task_vector(m, base), task_vector(c, base)
    print("soup:", soup([m, c]).tolist(), " both skills:", merge(base, [tm, tc]).tolist())
    print("TIES:", ties_merge([tm.tolist(), tc.tolist(), [-0.4, 0.1, 0.8, 0.0]]))
    print("A, B, average:", net(SWAP_A), net(SWAP_B), net(average_nets(SWAP_A, SWAP_B)))


if __name__ == "__main__":
    _demo()
