"""
self_supervised.py -- Phase 5, step 37 "Learning without labels" (PLAN.md §18): the data
supplies its own answers. Each idea is a few readable lines on hand-sized tensors.

Nothing here is trained at scale and no model is loaded. The only learning is a handful of
hand-written gradient steps on 1 to 3 numbers, so every value can be checked by hand. Every
function runs in well under a second under real PyTorch and under minitorch (the numpy torch
used in the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept
page shows.

  Part 1  Masked prediction        hide most patches; the loss scores only the hidden ones (MAE);
                                   hide too few and copying the neighbours is enough
  Part 2  Representation collapse  "make two views match" is solved by one output for everything;
                                   negatives (a contrastive loss), a slow EMA target, or a penalty
                                   on a small spread across the batch (VICReg) prevent it
  Part 3  JEPA                     predict the hidden part's EMBEDDING, not its pixels; the target
                                   encoder is an EMA copy that gets no gradient

    python packs/ai/python/self_supervised.py               # real torch
    python packs/ai/python/self_supervised.py --minitorch   # the numpy torch used in the app

Shapes: N patches or examples, D numbers per patch or input, k numbers per embedding.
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
from torch.nn import functional as F  # noqa: E402


# =====================================================================================
# Part 1 -- Masked prediction: hide part of the input, predict it, score only the hidden part
# =====================================================================================
# BERT hides about 15% of the words; a masked autoencoder (He et al. 2021) hides 75% of an
# image's patches, encodes only the visible ones, and rebuilds the hidden patches' pixels.
# The loss is computed on the hidden patches only: the visible ones could just be copied.

def random_mask(n_patches, ratio=0.75):
    """(n_patches,) bool, True = hidden. round(ratio * n_patches) patches, chosen at random."""
    n_hidden = int(round(ratio * n_patches))
    # <concept:masked-prediction>
    _, picked = torch.topk(torch.rand(n_patches), n_hidden)   # n_hidden random positions
    hidden = torch.zeros(n_patches)
    hidden[picked] = 1.0
    return hidden == 1                                       # True = hidden from the model
    # </concept:masked-prediction>


def masked_loss(pred, target, hidden):
    """pred, target: (N, D) patches; hidden: (N,) bool. Mean squared error over the hidden
    patches only. Visible patches never count, however wrong the guess for them is."""
    # <concept:masked-prediction>
    err = ((pred - target) ** 2).mean(dim=-1)                 # (N,) one error per patch
    return err[hidden].mean()                                 # average over hidden patches only
    # </concept:masked-prediction>


def fill_with_average(patches, hidden):
    """The simplest possible filler (no learning): guess every hidden patch as the average of
    the visible ones; visible patches are copied. A real MAE learns a far better guess."""
    guess = patches[~hidden].mean(dim=0)                      # (D,) the average visible patch
    h = hidden.float().view(-1, 1)                            # (N, 1): 1 = hidden
    return patches * (1 - h) + guess * h


def ramp_picture(size=4):
    """A (size, size) picture that brightens smoothly toward one corner: row + column, 0 ... 6.
    Smooth, like most of a real photo, so a small gap can be filled from its neighbours."""
    return torch.tensor([[float(r + c) for c in range(size)] for r in range(size)])


def fill_from_neighbours(picture, hidden):
    """No learning: guess each hidden cell of an (H, W) picture as the average of its visible
    up, down, left and right neighbours; with none visible, the average of all visible cells
    (0 if no cell is visible).
    With 15% hidden this nearly always works; with 75% hidden, most cells have no visible
    neighbour, so copying fails and only understanding the whole picture would help."""
    grid, hide = picture.tolist(), hidden.tolist()
    H, W = len(grid), len(grid[0])
    seen = [grid[r][c] for r in range(H) for c in range(W) if not hide[r][c]]
    out = [row[:] for row in grid]
    for r in range(H):
        for c in range(W):
            if hide[r][c]:
                near = [grid[i][j] for i, j in ((r - 1, c), (r + 1, c), (r, c - 1), (r, c + 1))
                        if 0 <= i < H and 0 <= j < W and not hide[i][j]]
                pool = near or seen or [0.0]                  # nothing visible at all: guess 0
                out[r][c] = sum(pool) / len(pool)
    return torch.tensor(out)


def grid_mask(cells, size=4):
    """A (size, size) bool mask, True = hidden, from a list of (row, col) cells."""
    return torch.tensor([[(r, c) in cells for c in range(size)] for r in range(size)])


def copy_loss(picture, hidden):
    """The masked loss of filling `hidden` cells from their neighbours: how well copying alone does."""
    guess = fill_from_neighbours(picture, hidden)
    return masked_loss(guess.view(-1, 1), picture.view(-1, 1), hidden.view(-1))


# =====================================================================================
# Part 2 -- Representation collapse: the lazy way to make two views match
# =====================================================================================
# Train an encoder only to give two views of the same thing (two crops, two noisy copies)
# matching vectors, and the cheapest answer is the same vector for EVERYTHING: loss 0,
# nothing learned. Two fixes: negatives (CLIP's contrastive loss also pushes different things
# apart), or BYOL's (Grill et al. 2020) target encoder: a slow copy of the online encoder,
# updated by an exponential moving average (EMA), that receives no gradient (stop-gradient).

def matching_loss(a, b):
    """a, b: (N, k); row i of each is a view of thing i. Mean squared distance between pairs."""
    # <concept:representation-collapse>
    return ((a - b) ** 2).sum(dim=-1).mean()                  # 0 when each pair matches
    # </concept:representation-collapse>


def collapsed_encoder(x, k=2):
    """The lazy solution: the same vector (all ones) for every input. (N, D) -> (N, k)."""
    return torch.ones(x.size(0), k)


def contrastive_loss(a, b, temperature=1.0):
    """CLIP's loss (the CLIP page) on two batches of views: row i of `a` must pick row i of `b` out of
    all of `b`, and the other way round. A collapsed encoder scores log N, not 0."""
    a = a / (a * a).sum(dim=-1, keepdim=True).sqrt()          # length 1: only direction counts
    b = b / (b * b).sum(dim=-1, keepdim=True).sqrt()
    logits = a @ b.T / temperature                            # (N, N): every view vs every view
    target = torch.arange(0, a.size(0))                       # view i matches view i
    return (F.cross_entropy(logits, target) + F.cross_entropy(logits.T, target)) / 2


def collapse_run(things, noise=0.5, w=1.0, lr=0.1, steps=10):
    """A one-number encoder, output = w * input, trained by hand-written gradient descent to
    make two views of each thing match: views x + noise and x - noise. The loss is
    (w * 2 * noise)^2, so the fastest way down is w -> 0: every output becomes 0.
    things: (N,). Returns [(w, loss, spread)] for steps 0..steps, where spread is the gap
    between the largest and smallest output (0 = everything looks the same)."""
    v1, v2 = things + noise, things - noise
    history = []
    for _ in range(steps + 1):
        gap = w * v1 - w * v2                                  # (N,) mismatch of each pair
        out = w * things
        history.append((w, (gap ** 2).mean().item(), (out.max() - out.min()).item()))
        slope = (2 * gap * (v1 - v2)).mean().item()            # d loss / d w
        w = w - lr * slope
    return history


def ema_update(target, online, decay=0.99):
    """Exponential moving average: move the target's numbers (1 - decay) of the way toward the
    online encoder's. No gradient ever reaches the target; this is its only update."""
    # <concept:representation-collapse>
    return decay * target + (1 - decay) * online              # 0.99 old + 0.01 new
    # </concept:representation-collapse>


def spread_penalty(z, target=1.0):
    """A third fix (VICReg, Bardes et al. 2021; Barlow Twins works in a related way): penalise
    the encoder when its outputs' spread across a batch gets small. z: (N, k). For each of the k
    numbers, the standard deviation over the N inputs; any shortfall below `target` costs loss.
    A collapsed encoder (one vector for everything) has spread 0 and pays the full `target`."""
    # <concept:representation-collapse>
    spread = z.std(dim=0)                                     # (k,) how much each number varies
    return F.relu(target - spread).mean()                     # pay for any shortfall below target
    # </concept:representation-collapse>


# =====================================================================================
# Part 3 -- JEPA: predict the hidden part's embedding, not its pixels
# =====================================================================================
# A joint-embedding predictive architecture (Assran et al. 2023) encodes the visible part with
# a context encoder, encodes the hidden part with a target encoder (an EMA copy, stop-gradient),
# and trains a predictor to guess the hidden part's embedding from the visible part's. The loss
# lives in embedding space, so detail nobody could predict (leaf texture) can simply be dropped
# by the encoder instead of costing loss forever, as it does when you predict pixels.

def toy_pictures():
    """8 pictures, each cut into a visible part and a hidden part of 2 numbers: [shape, texture].
    Both parts share the shape (predictable). The textures are random +-1 and unrelated: the
    same visible part appears with BOTH hidden textures, so no model can predict the hidden one.
    Returns (visible (8, 2), hidden (8, 2))."""
    rows = [(s, t1, t2) for s in (2.0, -2.0) for t1 in (1.0, -1.0) for t2 in (1.0, -1.0)]
    visible = torch.tensor([[s, t1] for s, t1, _ in rows])
    hidden = torch.tensor([[s, t2] for s, _, t2 in rows])
    return visible, hidden


def jepa_loss(visible, hidden, enc, predictor, target_enc):
    """visible, hidden: (N, D) the two parts; enc, target_enc: (k, D) linear encoders;
    predictor: (k, k). Squared distance in embedding space; the target side gets no gradient."""
    # <concept:jepa>
    guess = visible @ enc.T @ predictor.T              # (N, k) predicted embedding of hidden part
    goal = (hidden @ target_enc.T).detach()            # (N, k) its real embedding; stop-gradient
    return ((guess - goal) ** 2).sum(dim=-1).mean()    # distance between embeddings, not pixels
    # </concept:jepa>


def best_pixel_loss(visible, hidden):
    """The lowest loss ANY model can get predicting the hidden part's pixels in toy_pictures:
    guess each hidden number as its average over the pictures that look the same."""
    total = 0.0
    for i in range(visible.size(0)):
        same = (visible == visible[i]).all(dim=-1)            # pictures with this visible part
        best = hidden[same].mean(dim=0)                       # the best possible guess
        total += ((best - hidden[i]) ** 2).sum().item()
    return total / visible.size(0)


def jepa_train(steps=20, lr=0.1, decay=0.8, enc=(1.0, 1.0)):
    """A few hand-written gradient steps on 3 numbers: the context encoder's weights for
    [shape, texture] and a 1-number predictor. The target encoder starts as a copy and then
    only follows by EMA (a fast decay, 0.8, so the toy finishes in a few steps; real runs use
    about 0.996). Returns (enc, predictor, target_enc, history) with one
    (loss, shape weight, texture weight) per step 0..steps."""
    visible, hidden = toy_pictures()
    target_enc = torch.tensor([list(enc)])                    # (1, 2) starts as a copy
    enc = torch.tensor([list(enc)], requires_grad=True)       # (1, 2) keeps shape AND texture
    predictor = torch.tensor([[1.0]], requires_grad=True)     # (1, 1)
    history = []
    for _ in range(steps + 1):
        loss = jepa_loss(visible, hidden, enc, predictor, target_enc)
        history.append((loss.item(), enc[0, 0].item(), enc[0, 1].item()))
        loss.backward()
        with torch.no_grad():
            enc -= lr * enc.grad
            predictor -= lr * predictor.grad
        enc.grad, predictor.grad = None, None
        target_enc = ema_update(target_enc, enc.detach(), decay)
    return enc.detach(), predictor.detach(), target_enc, history


def main():
    torch.manual_seed(0)
    print("== Masked prediction: 4 patches, 75% hidden, filled with the visible average")
    patches = torch.tensor([[5.0], [7.0], [6.0], [2.0]])
    hidden = random_mask(4, 0.75)
    print("  hidden:", hidden.tolist(), " loss:", round(masked_loss(fill_with_average(patches, hidden), patches, hidden).item(), 3))

    ramp = ramp_picture()
    for ratio in (0.15, 0.75):
        print(f"  copying neighbours, {ratio:.0%} hidden: loss", round(copy_loss(ramp, random_mask(16, ratio).view(4, 4)).item(), 3))

    print("== Collapse: w, loss, spread")
    for w, loss, spread in collapse_run(torch.tensor([1.0, 2.0, 3.0]))[::5]:
        print(f"  w {w:.3f}  loss {loss:.3f}  spread {spread:.3f}")
    same = collapsed_encoder(torch.zeros(2, 3))
    print("  collapsed: matching", matching_loss(same, same).item(), " contrastive", round(contrastive_loss(same, same).item(), 3),
          " spread penalty", spread_penalty(same).item())

    print("== JEPA")
    enc, pred, target_enc, history = jepa_train()
    print("  losses:", [round(h[0], 3) for h in history[::5]], " best pixel loss:", best_pixel_loss(*toy_pictures()))
    print("  encoder [shape, texture]:", [round(v, 3) for v in enc.view(-1).tolist()])


if __name__ == "__main__":
    main()
