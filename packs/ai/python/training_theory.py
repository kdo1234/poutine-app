"""
training_theory.py -- Phase 10, "The shape of training": four ideas about the shape of the loss
and of the weights, each on hand-sized numbers you can check by hand.

Nothing here is trained and no model is loaded. Every function runs in well under a second,
under real PyTorch and under minitorch (the numpy torch used in the app). The "training" below
is plain-Python gradient descent on 1 to 3 numbers. Regions fenced `# <concept:ID>` ...
`# </concept:ID>` are the slices a concept page shows.

  Part 1  Hessian eigenvalues      a 2-D quadratic loss with curvature 10 along [1, 1] and 1
                                   along [1, -1]; gradient descent is stable only if
                                   lr < 2 / lambda_max; Hessian-vector products from two
                                   gradients, and power iteration to find lambda_max
  Part 2  Loss landscapes          one sharp basin (curvature 50) and one flat one (curvature 1):
                                   a small weight nudge costs 50 times more in the sharp one, a
                                   big learning rate can't settle there, and SAM's worst-nearby loss
  Part 3  Catastrophic forgetting  3 shared weights, task A then task B: B alone erases A, replay
                                   (mixing A back in) keeps both, EWC pins the weights A needs
  Part 4  Pruning                  one row of 4 weights and a batch whose input 2 is 8x larger:
                                   magnitude pruning vs Wanda's |weight| x input size, 2:4 sparsity

    python packs/ai/python/training_theory.py               # real torch
    python packs/ai/python/training_theory.py --minitorch   # the numpy torch used in the app

Shapes: d weights; N inputs in a batch.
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


# =====================================================================================
# Part 1 -- Eigenvalues and the Hessian: the curvature of the loss
# =====================================================================================
# The Hessian H is the grid of second derivatives: H[i][j] = how the slope along weight i
# changes as weight j moves. For the quadratic loss L(w) = 0.5 * w^T H w it is exactly H, and
# the gradient is H @ w. An eigenvector v of H is a direction H only stretches: H @ v = lam * v.
# Along it, one gradient-descent step multiplies the distance to the bottom by (1 - lr * lam):
# shrinking only if |1 - lr * lam| < 1, i.e. lr < 2 / lam. The largest eigenvalue, lambda_max,
# is the sharpest curvature and sets the limit for the whole loss (LeCun, Simard & Pearlmutter
# 1993). Cohen et al. 2021 (Edge of Stability): in full-batch training, lambda_max rises until it
# reaches about 2 / lr and then hovers there.
#
# Real networks never build H (d x d for d weights). A Hessian-vector product H @ v costs about
# two gradients: Pearlmutter 1994 does it exactly with autograd; here it is the difference of two
# gradients, which is exact for a quadratic and very close otherwise. Power iteration (the svd
# page's top_piece) then finds lambda_max from H @ v alone.

H_EXAMPLE = [[5.5, 4.5], [4.5, 5.5]]   # eigenvalues 10 (along [1, 1]) and 1 (along [1, -1])
SHARP_DIR, FLAT_DIR = [1.0, 1.0], [1.0, -1.0]


def quadratic_loss(w, H=H_EXAMPLE):
    """L(w) = 0.5 * w^T H w for a 2-D tensor w; differentiable."""
    return 0.5 * (H[0][0] * w[0] * w[0] + (H[0][1] + H[1][0]) * w[0] * w[1] + H[1][1] * w[1] * w[1])


def matvec(H, v):
    """H @ v for plain lists."""
    return [sum(h * x for h, x in zip(row, v)) for row in H]


def gradient(loss_fn, w):
    """dL/dw at the point w (a list), by autograd. Returns a list."""
    t = torch.tensor([float(x) for x in w], requires_grad=True)
    loss_fn(t).backward()
    return [float(g) for g in t.grad.tolist()]


def hvp(loss_fn, w, v, eps=1e-2):
    """H @ v without forming H: how much the gradient changes when w moves a little along v."""
    # <concept:hessian-eigenvalues>
    g_plus = gradient(loss_fn, [a + eps * b for a, b in zip(w, v)])
    g_minus = gradient(loss_fn, [a - eps * b for a, b in zip(w, v)])
    return [(p - m) / (2 * eps) for p, m in zip(g_plus, g_minus)]  # H @ v, two gradients
    # </concept:hessian-eigenvalues>


def top_eigenvalue(loss_fn, w, rounds=10, start=(1.0, 0.0)):
    """Power iteration on Hessian-vector products. Returns (lambda estimate after each round,
    final unit direction). The estimate is v . (H v) for the current unit vector v."""
    v, estimates = list(start), []
    for _ in range(rounds):
        size = math.sqrt(sum(x * x for x in v))
        v = [x / size for x in v]                            # unit length
        # <concept:hessian-eigenvalues>
        Hv = hvp(loss_fn, w, v)
        estimates.append(sum(a * b for a, b in zip(v, Hv)))  # how much H stretches v
        v = Hv                                               # multiply by H again
        # </concept:hessian-eigenvalues>
    size = math.sqrt(sum(x * x for x in v))
    return estimates, [x / size for x in v]


def gd_step(w, lr, H=H_EXAMPLE):
    """One gradient-descent step on 0.5 * w^T H w: w - lr * H @ w."""
    return [a - lr * g for a, g in zip(w, matvec(H, w))]


def gd_run(w, lr, steps, H=H_EXAMPLE):
    """Distance from the bottom (0, 0) after each of `steps` steps, starting at w."""
    out = []
    for _ in range(steps):
        w = gd_step(w, lr, H)
        out.append(math.sqrt(sum(x * x for x in w)))
    return out


def step_factor(lr, lam):
    """What one step multiplies the distance by, along a direction of curvature lam."""
    return 1 - lr * lam


def max_stable_lr(lam_max):
    """The largest learning rate that still shrinks every direction: 2 / lambda_max."""
    return 2 / lam_max


# =====================================================================================
# Part 2 -- Loss landscapes and flat minima
# =====================================================================================
# A 1-D landscape with two basins, both reaching loss 0: a sharp one at w = -1 (curvature 50)
# and a flat one at w = 2 (curvature 1). Hochreiter & Schmidhuber 1997: flat minima need fewer
# bits to describe and tend to generalize better. Keskar et al. 2016: large batches tend to end
# in sharper minima. Dinh et al. 2017: sharpness depends on how the weights are written down
# (rescale one ReLU layer up and the next down: same function, different curvature). Li et al.
# 2018 draw real landscapes along random directions, scaled per filter ("filter normalization").
# SAM (Foret et al. 2020) minimizes the worst loss within radius rho: step to the uphill edge,
# take the gradient there, apply it at home.

SHARP_AT, SHARP_CURV = -1.0, 50.0
FLAT_AT, FLAT_CURV = 2.0, 1.0


def two_basins(w):
    """The loss: the lower of two parabolas. Works on floats and on tensors (elementwise)."""
    sharp = 0.5 * SHARP_CURV * (w - SHARP_AT) ** 2
    flat = 0.5 * FLAT_CURV * (w - FLAT_AT) ** 2
    if isinstance(w, float) or isinstance(w, int):
        return min(sharp, flat)
    return torch.minimum(sharp, flat)


def basin_slope(w):
    """dL/dw of two_basins at a float w."""
    sharp = 0.5 * SHARP_CURV * (w - SHARP_AT) ** 2
    flat = 0.5 * FLAT_CURV * (w - FLAT_AT) ** 2
    return SHARP_CURV * (w - SHARP_AT) if sharp <= flat else FLAT_CURV * (w - FLAT_AT)


def which_basin(w):
    return "sharp" if abs(w - SHARP_AT) < abs(w - FLAT_AT) else "flat"


def nudged_loss(center, curvature, nudge):
    """Loss after moving the weight `nudge` away from a minimum of the given curvature."""
    return 0.5 * curvature * nudge ** 2


def descend(w, lr, steps=200):
    """Plain gradient descent on two_basins from w. Returns the end w."""
    for _ in range(steps):
        w = w - lr * basin_slope(w)
        if abs(w) > 1e6:
            break
    return w


def sam_step(w, lr, rho):
    """One sharpness-aware step on a 1-D weight. Near a minimum the slope at the edge is about
    slope + rho * curvature: SAM pushes rho * 50 = 10 harder in the sharp basin (rho 0.2), only
    0.2 harder in the flat one. (On this kinked toy, SAM itself stalls at the ridge between the
    basins, so the page shows its objective, worst_nearby, rather than a SAM run.)"""
    # <concept:loss-landscapes>
    g = basin_slope(w)
    e = rho if g > 0 else -rho          # to the uphill edge of the radius-rho neighbourhood
    g_worst = basin_slope(w + e)        # the slope there
    return w - lr * g_worst             # applied at the original weights
    # </concept:loss-landscapes>


def worst_nearby(w, rho, points=41):
    """The highest loss within rho of w (checked on a grid): what SAM minimizes."""
    return max(two_basins(w - rho + 2 * rho * i / (points - 1)) for i in range(points))


def landscape(lo=-2.0, hi=4.0, points=61):
    """(xs, losses) along the 1-D landscape, for plotting."""
    xs = torch.linspace(lo, hi, points)
    return xs.tolist(), two_basins(xs).tolist()


# =====================================================================================
# Part 3 -- Catastrophic forgetting
# =====================================================================================
# A linear model pred = w . x with 3 shared weights. Task A: x = [1, 1, 0] -> 2. Task B:
# x = [1, 0, 1] -> -2. One w satisfies both ([0, 2, -2]), yet training on B alone moves w only
# along B's input (the gradient of B's loss ignores A), erasing part of A (McCloskey & Cohen 1989).
# Fixes: replay (mix A's examples back in), or EWC (Kirkpatrick et al. 2017): a pull back toward
# A's weights, each weighted by its Fisher information, how much A's loss depends on it. For a
# squared-error linear model that is x_i ** 2 averaged over A: [1, 1, 0], so w3 is free.

TASK_A = [([1.0, 1.0, 0.0], 2.0)]
TASK_B = [([1.0, 0.0, 1.0], -2.0)]


def predict(w, x):
    return sum(a * b for a, b in zip(w, x))


def task_loss(w, task):
    """Mean squared error over the task's examples."""
    return sum((predict(w, x) - y) ** 2 for x, y in task) / len(task)


def fisher(task):
    """Diagonal Fisher information of a squared-error linear model: mean of x_i ** 2."""
    return [sum(x[i] ** 2 for x, _ in task) / len(task) for i in range(len(task[0][0]))]


def train(w, task, steps=300, lr=0.1, anchor=None, importance=None, strength=0.0):
    """Gradient descent on task_loss(w, task) + strength / 2 * sum(F_i * (w_i - anchor_i) ** 2).
    Returns (final w, the list of w after every step)."""
    w, path = list(w), []
    for _ in range(steps):
        grad = [0.0] * len(w)
        # <concept:catastrophic-forgetting>
        for x, y in task:                                   # this task's loss only
            err = predict(w, x) - y
            grad = [g + 2 * err * xi / len(task) for g, xi in zip(grad, x)]
        if strength:                                        # EWC: pull important weights home
            grad = [g + strength * f * (a - a0) for g, f, a, a0 in zip(grad, importance, w, anchor)]
        w = [a - lr * g for a, g in zip(w, grad)]
        # </concept:catastrophic-forgetting>
        path.append(w)
    return w, path


def sequential(strategy="plain", steps=300, lr=0.1, strength=10.0):
    """Learn A from zeros, then B with a strategy: 'plain', 'replay' (A and B mixed) or 'ewc'.
    Returns (w after A, w after B, A's loss along the B phase)."""
    w_a, _ = train([0.0, 0.0, 0.0], TASK_A, steps, lr)
    if strategy == "replay":
        w_b, path = train(w_a, TASK_A + TASK_B, steps, lr)
    elif strategy == "ewc":
        w_b, path = train(w_a, TASK_B, steps, lr, anchor=w_a,
                          importance=fisher(TASK_A), strength=strength)
    else:
        w_b, path = train(w_a, TASK_B, steps, lr)
    return w_a, w_b, [task_loss(w, TASK_A) for w in path]


# =====================================================================================
# Part 4 -- Pruning
# =====================================================================================
# Magnitude pruning zeroes the smallest |weights|. Wanda (Sun et al. 2023) scores each weight by
# |weight| x the size of its input over a small batch (root of the sum of squares), compared
# within each output row, with no retraining. When the batch's inputs are uncorrelated, the
# squared output error of dropping weight j is exactly w_j^2 x (input size_j)^2, so Wanda drops
# the cheapest ones. SparseGPT (Frantar & Alistarh 2023) also updates the surviving weights.
# Keeping 2 of every 4 weights is the 2:4 pattern NVIDIA's sparse tensor cores (A100 on) run fast.

ROW = [0.5, -0.1, 0.4, 0.3]
_H4 = [[1, 1, 1, 1], [1, -1, 1, -1], [1, 1, -1, -1], [1, -1, -1, 1]]
SCALES = [1.0, 8.0, 1.0, 1.0]                       # input 2 is 8 times larger
BATCH = [[h * s for h, s in zip(row, SCALES)] for row in _H4]   # (N=4, d=4), orthogonal columns


def input_sizes(X):
    """Root of the sum of squares of each input feature over the batch X (N, d) -> (d,)."""
    X = torch.tensor(X)
    return (X * X).sum(dim=0).sqrt()


def keep_top(scores, keep):
    """0/1 mask keeping the `keep` largest scores of a 1-D tensor."""
    idx = torch.topk(scores, keep)[1].tolist()
    return torch.tensor([1.0 if i in idx else 0.0 for i in range(scores.numel())])


def magnitude_mask(row, keep):
    return keep_top(torch.tensor(row).abs(), keep)


def wanda_mask(row, X, keep):
    """Wanda's mask for one output row."""
    # <concept:pruning>
    score = torch.tensor(row).abs() * input_sizes(X)   # |weight| x size of its input
    return keep_top(score, keep)                       # per output row, no retraining
    # </concept:pruning>


def wanda_scores(row, X):
    return (torch.tensor(row).abs() * input_sizes(X)).tolist()


def output_error(row, mask, X):
    """Sum over the batch of (full output - pruned output) ** 2."""
    w, m, X = torch.tensor(row), mask, torch.tensor(X)
    diff = X @ (w - w * m)
    return (diff * diff).sum().item()


def is_2_4(mask):
    """True when every group of 4 consecutive entries keeps at most 2."""
    m = [int(round(x)) for x in mask.tolist()]
    return all(sum(m[i:i + 4]) <= 2 for i in range(0, len(m), 4))


def _demo():
    est, v = top_eigenvalue(quadratic_loss, [0.3, -0.2])
    print("power iteration:", [round(e, 3) for e in est[:4]], "direction", [round(x, 3) for x in v])
    for lr in (0.15, 0.19, 0.21):
        print(f"lr {lr}: distance after 20 steps {gd_run([1.0, 0.0], lr, 20)[-1]:.4f}")
    for lr in (0.01, 0.05):
        w = descend(-0.9, lr)
        print(f"lr {lr}: ends at w = {w:.3f} ({which_basin(w)} basin)")
    for s in ("plain", "replay", "ewc"):
        w_a, w_b, hist = sequential(s)
        print(s, [round(x, 3) for x in w_b], "A loss", round(hist[-1], 4), "B loss", round(task_loss(w_b, TASK_B), 4))
    for name, m in (("magnitude", magnitude_mask(ROW, 2)), ("wanda", wanda_mask(ROW, BATCH, 2))):
        print(name, m.tolist(), "error", round(output_error(ROW, m, BATCH), 4))


if __name__ == "__main__":
    _demo()
