"""
scaling_training.py -- Phase 10, "Training at scale": two rules labs use to set up big training
runs, each as a few readable lines on hand-sized numbers.

Nothing here is trained and no model is loaded. Every function runs in well under a second,
under real PyTorch and under minitorch (the numpy torch used in the app); the one "optimizer
step" is Adam's first step written by hand on a single row of weights. The data are fixed lists,
not random draws, so both backends give the same numbers. Regions fenced `# <concept:ID>` ...
`# </concept:ID>` are the slices a concept page shows.

  Part 1  Critical batch size  McCandlish, Kaplan, Amodei et al. 2018: steps S and examples E
                               to reach a loss trade off as (S/S_min - 1)(E/E_min - 1) = 1, so
                               S = S_min (1 + B_crit / B) and E = E_min (1 + B / B_crit); the
                               simple gradient noise scale tr(Sigma) / |G|^2 estimates B_crit, and
                               it grows as the loss falls
  Part 2  muP                  Yang et al. 2022 (Tensor Programs V): Adam moves every weight by
                               about the learning rate on its first step, so a hidden layer's
                               output moves by learning rate x width, and the best learning rate
                               shifts as 1 / width; muP scales hidden and output learning rates by
                               base_width / width so the best base rate stays put

    python packs/ai/python/scaling_training.py               # real torch
    python packs/ai/python/scaling_training.py --minitorch   # the numpy torch used in the app

Shapes: N examples, P parameters, n the width (inputs to one hidden unit).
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
# Part 1 -- Critical batch size: when bigger batches stop helping
# =====================================================================================
# McCandlish et al. 2018, eq. 2.11: (S / S_min - 1) (E / E_min - 1) = 1, where S and E are the
# optimizer steps and training examples a run needs to reach some loss, and S_min, E_min the
# fewest possible of each (huge batches, tiny batches). With E = B * S and B_crit = E_min / S_min
# (eq. 2.12), that is S = S_min (1 + B_crit / B) and E = E_min (1 + B / B_crit).

def steps_needed(B, s_min, b_crit):
    """Optimizer steps to reach the target loss at batch size B (eq. 2.11 solved for S)."""
    # <concept:critical-batch-size>
    return s_min * (1 + b_crit / B)                # small B: about s_min * b_crit / B
    # </concept:critical-batch-size>


def examples_needed(B, e_min, b_crit):
    """Training examples processed to reach the same loss at batch size B (eq. 2.11 for E)."""
    # <concept:critical-batch-size>
    return e_min * (1 + B / b_crit)                # big B: about e_min * B / b_crit
    # </concept:critical-batch-size>


def tradeoff(S, s_min, E, e_min):
    """The left side of eq. 2.11; 1 on every run the model describes."""
    return (S / s_min - 1) * (E / e_min - 1)


def noise_scale(grads):
    """The simple gradient noise scale B_simple = tr(Sigma) / |G|^2 (eq. 2.9). grads: (N, P), one
    gradient per example. tr(Sigma) adds up each parameter's variance across examples; G is the
    average gradient. A batch of B examples averages the noise down by 1 / B, so B_simple is
    about the batch size at which a batch's gradient stops being mostly noise."""
    G = grads.mean(dim=0)                                      # (P,) the average gradient
    # <concept:critical-batch-size>
    spread = ((grads - G) ** 2).mean(dim=0).sum()              # tr(Sigma): how examples disagree
    return (spread / (G ** 2).sum()).item()                    # ... over the signal |G|^2
    # </concept:critical-batch-size>


# A toy regression, y = w0 * x + w1, on eight fixed points (a line plus fixed "noise").
TOY_X = [-2.0, -1.5, -1.0, -0.5, 0.5, 1.0, 1.5, 2.0]
TOY_NOISE = [0.3, -0.4, 0.1, 0.5, -0.3, -0.2, 0.4, -0.4]


def toy_data():
    """X: (8, 2) inputs with a bias column; y: (8,) targets 1.5 x + 0.5 + noise."""
    X = torch.tensor([[x, 1.0] for x in TOY_X])
    y = torch.tensor([1.5 * x + 0.5 + e for x, e in zip(TOY_X, TOY_NOISE)])
    return X, y


def loss(w, X, y):
    """Mean squared error of the line w = (slope, intercept). Scalar float."""
    return ((X @ w - y) ** 2).mean().item()


def per_example_grads(w, X, y):
    """(N, P): the gradient of each example's squared error (x . w - y)^2, 2 (x . w - y) x."""
    return 2 * (X @ w - y).unsqueeze(1) * X


def best_fit(X, y):
    """Least-squares (slope, intercept), solved by hand from the 2 x 2 normal equations."""
    rows = X.tolist()
    ys = y.tolist()
    a = sum(r[0] * r[0] for r in rows)
    b = sum(r[0] * r[1] for r in rows)
    d = sum(r[1] * r[1] for r in rows)
    u = sum(r[0] * t for r, t in zip(rows, ys))
    v = sum(r[1] * t for r, t in zip(rows, ys))
    det = a * d - b * b
    return torch.tensor([(d * u - b * v) / det, (a * v - b * u) / det])


def path_to_fit(X, y, fractions=(0.0, 0.5, 0.9, 0.99)):
    """Points on the straight line from w = 0 to the best fit, as training would pass them:
    the loss falls along it."""
    w_best = best_fit(X, y)
    return [f * w_best for f in fractions]


# GPT-3 (Brown et al. 2020, appendix B): "we also gradually increase the batch size linearly
# from a small value (32k tokens) to the full value over the first 4-12 billion tokens"; the
# full value was 3.2M tokens for the 175B model (table 2.1). They chose it by measuring the
# gradient noise scale (section 2.1).
GPT3_BATCH_START = 32_000
GPT3_BATCH_FULL = 3_200_000
GPT3_RAMP_TOKENS = (4e9, 12e9)


def batch_ramp(tokens_seen, start=GPT3_BATCH_START, full=GPT3_BATCH_FULL, ramp_tokens=4e9):
    """Batch-size warmup: a straight line from `start` to `full` tokens over `ramp_tokens`."""
    if tokens_seen >= ramp_tokens:
        return full
    return start + (full - start) * tokens_seen / ramp_tokens


# =====================================================================================
# Part 2 -- muP: tune a small model, reuse its settings on a huge one
# =====================================================================================
# Yang et al. 2022, table 3 (muP for Adam), with n the width and n0 the base width at which muP
# equals the usual ("standard") setup:
#   hidden weights: init variance 1 / n (as usual),         Adam learning rate x n0 / n
#   output weights: init variance 1 / (n * n / n0)  (usual 1 / n), Adam learning rate x n0 / n
#   input weights and biases: unchanged
#   attention: scores divided by the head size d, not sqrt(d)

def mup_adam_lrs(base_lr, base_width, width):
    """Per-layer Adam learning rates under muP, from the rate tuned at `base_width`."""
    # <concept:mup>
    shrink = base_width / width                    # 1 at the base width: the usual setup
    return {"input": base_lr, "hidden": base_lr * shrink, "output": base_lr * shrink}
    # </concept:mup>


def output_init_std(width, base_width, mup=True):
    """Starting spread of the output layer's weights: 1/sqrt(width) usually; muP starts it
    smaller, 1/sqrt(width * width / base_width), so it is 1/width-like at large widths."""
    if not mup:
        return 1 / math.sqrt(width)
    return 1 / math.sqrt(width * width / base_width)


def toy_inputs(width):
    """(n,) inputs +1, -1, +1, ... : every entry has size 1."""
    return torch.tensor([1.0 if i % 2 == 0 else -1.0 for i in range(width)])


def first_step_change(width, lr):
    """How far one output of a hidden layer moves after Adam's first step. The toy: one row w
    of a width-n layer (starting spread 1/sqrt(n)), inputs of size 1, and a target 1 above the
    current output. Adam's first step moves each weight by the full learning rate, whatever
    its gradient (the lr-schedule page), so the n moves add up: the output moves lr * n."""
    torch.manual_seed(0)
    x = toy_inputs(width)
    w = (torch.randn(width) / math.sqrt(width)).requires_grad_(True)
    out = (w * x).sum()
    target = out.item() + 1.0
    ((out - target) ** 2).backward()
    g = w.grad
    # <concept:mup>
    w_new = w.detach() - lr * g / g.abs()          # Adam's first step: lr for every weight
    return ((w_new - w.detach()) * x).sum().item() # n moves of lr add up: lr * width
    # </concept:mup>


def loss_after_step(width, lr):
    """Squared miss after the step: the output needed to move exactly 1."""
    return (1.0 - first_step_change(width, lr)) ** 2


LR_GRID = [2.0 ** -k for k in range(16, 3, -1)]    # 2^-16 ... 2^-4, doubling each time


def best_lr(width, mup=False, base_width=256, grid=LR_GRID):
    """The grid rate with the lowest loss after one step. Under muP the grid is of base rates,
    and the rate actually used at `width` is base * base_width / width."""
    def used(lr):
        return mup_adam_lrs(lr, base_width, width)["hidden"] if mup else lr
    return min(grid, key=lambda lr: loss_after_step(width, used(lr)))


# GPT-3's own table 2.1 (usual setup): the learning rate fell as the models widened.
GPT3_LR = {768: 6.0e-4, 4096: 1.2e-4}             # GPT-3 Small (125M), GPT-3 6.7B
# muP's GPT-3 test (Yang et al. 2022, section 7.4): proxy width 256, about 40M parameters;
# target GPT-3 6.7B, width 4096; tuning cost 7% of one pretraining run.
MUP_PROXY_WIDTH, MUP_TARGET_WIDTH = 256, 4096


def demo():
    for B in (100, 200, 1000, 10000):
        print(f"batch {B:>6}: {steps_needed(B, 10_000, 1000):>9,.0f} steps, "
              f"{examples_needed(B, 10_000_000, 1000) / 1e6:>6.1f}M examples")
    X, y = toy_data()
    for w in path_to_fit(X, y):
        print(f"loss {loss(w, X, y):.3f}  noise scale {noise_scale(per_example_grads(w, X, y)):.1f}")
    for n in (256, 1024, 4096):
        print(f"width {n}: best rate 2^{math.log2(best_lr(n)):.0f} usually, "
              f"base 2^{math.log2(best_lr(n, mup=True)):.0f} under muP")


if __name__ == "__main__":
    demo()
