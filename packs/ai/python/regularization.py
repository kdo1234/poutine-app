"""
regularization.py -- Phase 9, "Fighting memorization": three tricks that stop a model leaning
on quirks of its training text, each as a few readable lines on hand-sized numbers.

Nothing here is trained and no model is loaded. Every function runs in well under a second,
under real PyTorch and under minitorch (the numpy torch used in the app); the optimizer steps
are plain Python on one number at a time. Regions fenced `# <concept:ID>` ... `# </concept:ID>`
are the slices a concept page shows.

  Part 1  Dropout          zero each unit with probability p, scale survivors by 1/(1-p);
                           off in eval mode; averaged over every mask, the output is unchanged
  Part 2  Weight decay     the L2 penalty (decay / 2) * sum(w^2), its gradient decay * w, the
                           shrink-every-step view, and why L2 inside Adam (coupled) is not
                           AdamW's decoupled decay: Adam divides the pull by the gradient size
  Part 3  Label smoothing  target (1 - eps) on the right token plus eps / V on every token;
                           the smoothed loss, and why it punishes overconfidence

    python packs/ai/python/regularization.py               # real torch
    python packs/ai/python/regularization.py --minitorch   # the numpy torch used in the app

Shapes: N positions, V vocabulary, C channels.
"""

import itertools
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
# Part 1 -- Dropout: training with random units switched off
# =====================================================================================

def dropout(x, p, training=True, keep=None):
    """Inverted dropout, what nn.Dropout(p) does. x: any shape; keep: optional 0/1 mask of
    x's shape (1 = kept), drawn at random when not given. Returns x's shape."""
    # <concept:dropout>
    if not training or p == 0:
        return x                                   # eval mode: every unit, unscaled
    if keep is None:
        keep = (torch.rand(x.shape) >= p).float()  # each unit kept with probability 1 - p
    return x * keep / (1 - p)                      # survivors scaled up by 1 / (1 - p)
    # </concept:dropout>


def average_over_masks(x, p):
    """The exact average of dropout(x, p) over every possible keep mask, each weighted by its
    probability. x: a short list of floats. Equals x: dropout leaves the average unchanged."""
    n = len(x)
    avg = [0.0] * n
    for keep in itertools.product([0, 1], repeat=n):
        prob = math.prod((1 - p) if k else p for k in keep)
        out = dropout(torch.tensor(x), p, keep=torch.tensor([float(k) for k in keep]))
        avg = [a + prob * o for a, o in zip(avg, out.tolist())]
    return avg


def dropped_share(x_out):
    """Fraction of entries that came out exactly 0."""
    return (x_out == 0).float().mean().item()


# =====================================================================================
# Part 2 -- Weight decay: pulling weights toward zero
# =====================================================================================

def l2_penalty(weights, decay):
    """The L2 penalty added to the loss: (decay / 2) * sum of squared weights."""
    # <concept:weight-decay>
    return decay / 2 * sum(w * w for w in weights) # big weights cost more
    # </concept:weight-decay>


def l2_grad(w, decay):
    """The penalty's gradient for one weight: decay * w (the 1/2 cancels the square's 2)."""
    return decay * w


def decay_step(w, lr, decay):
    """One plain gradient step on the penalty alone: w shrinks by the factor (1 - lr * decay)."""
    # <concept:weight-decay>
    return w - lr * decay * w                      # = (1 - lr * decay) * w: shrink every step
    # </concept:weight-decay>


def adam_step(w, g, m, v, t, lr, b1=0.9, b2=0.999, eps=1e-8):
    """Plain Adam for one number (as on the adam page). Returns (w, m, v)."""
    m = b1 * m + (1 - b1) * g
    v = b2 * v + (1 - b2) * g * g
    m_hat, v_hat = m / (1 - b1 ** t), v / (1 - b2 ** t)
    return w - lr * m_hat / (v_hat ** 0.5 + eps), m, v


def adam_l2_step(w, g, m, v, t, lr, decay, **kw):
    """Coupled: L2's gradient decay * w joins the loss gradient BEFORE Adam, so Adam's divide by
    the typical gradient size shrinks the pull too (torch.optim.Adam(weight_decay=decay))."""
    # <concept:weight-decay>
    return adam_step(w, g + decay * w, m, v, t, lr, **kw)        # the pull gets divided too
    # </concept:weight-decay>


def adamw_step(w, g, m, v, t, lr, decay, **kw):
    """Decoupled (AdamW): shrink w by lr * decay * w directly, then a plain Adam step on the loss
    gradient (torch.optim.AdamW(weight_decay=decay))."""
    # <concept:weight-decay>
    w = w - lr * decay * w                                       # the same pull for every weight
    return adam_step(w, g, m, v, t, lr, **kw)
    # </concept:weight-decay>


def noisy_run(grad_size, step, decay=0.1, lr=0.01, steps=200, w=1.0):
    """Start a weight at w and feed `step` a zero-average gradient: +grad_size, -grad_size,
    ... Returns the final weight. Without decay it stays near w (about 0.98 here)."""
    m = v = 0.0
    for t in range(1, steps + 1):
        g = grad_size if t % 2 else -grad_size
        w, m, v = step(w, g, m, v, t, lr, decay)
    return w


def no_decay_step(w, g, m, v, t, lr, decay):
    """Adam with no decay at all, for comparison (decay is ignored)."""
    return adam_step(w, g, m, v, t, lr)


def pull_per_step(w, decay, lr, grad_size, coupled):
    """The idealized decay part of one step: AdamW pulls lr * decay * w; coupled L2 inside Adam
    pulls that divided by the weight's typical gradient size."""
    return lr * decay * w / (grad_size if coupled else 1.0)


def decay_groups(model):
    """The GPT-2 reference's rule: decay the 2-D weight matrices, not biases or LayerNorm gains.
    Returns (names decayed, names not decayed)."""
    decay = [n for n, p in model.named_parameters() if p.dim() >= 2]
    no_decay = [n for n, p in model.named_parameters() if p.dim() < 2]
    return decay, no_decay


# =====================================================================================
# Part 3 -- Label smoothing: never 100% sure
# =====================================================================================

def smooth_targets(targets, V, eps):
    """targets: (N,) int64 -> (N, V) target distributions: (1 - eps) on the right token plus
    eps / V on every token (the right one included). Each row sums to 1."""
    # <concept:label-smoothing>
    hard = F.one_hot(targets, V).float()           # (N, V): 1 on the right token
    return (1 - eps) * hard + eps / V              # a little belief on every token
    # </concept:label-smoothing>


def smoothed_loss(logits, targets, eps):
    """Cross-entropy against the smoothed targets. logits: (N, V); targets: (N,) int64.
    Same number as F.cross_entropy(logits, targets, label_smoothing=eps). Scalar."""
    # <concept:label-smoothing>
    q = smooth_targets(targets, logits.size(-1), eps)          # (N, V)
    log_p = F.log_softmax(logits, dim=-1)                      # (N, V)
    return -(q * log_p).sum(dim=-1).mean()                     # average over positions
    # </concept:label-smoothing>


def smoothed_loss_from_probs(probs, target, eps):
    """The same loss for one position, from plain probabilities (a list of floats)."""
    V = len(probs)
    q = [(1 - eps) * (i == target) + eps / V for i in range(V)]
    return -sum(qi * math.log(pi) for qi, pi in zip(q, probs))


def best_loss(V, eps):
    """The lowest smoothed loss any prediction can reach: predict q itself (its entropy).
    Above 0 whenever eps > 0, so pushing the right token toward probability 1 never pays."""
    hi, lo = 1 - eps + eps / V, eps / V
    return -(hi * math.log(hi) + (V - 1) * lo * math.log(lo))


def demo():
    torch.manual_seed(0)
    x = torch.ones(10)
    print("dropout p=0.5, train:", dropout(x, 0.5).tolist())
    print("dropout p=0.5, eval: ", dropout(x, 0.5, training=False).tolist())
    print("average over masks:", average_over_masks([2.0, 4.0, 6.0], 0.5))
    for s in (10.0, 0.1):
        print(f"grad size {s}: Adam+L2 -> {noisy_run(s, adam_l2_step):.2f}, AdamW -> {noisy_run(s, adamw_step):.2f}")
    logits, target = torch.tensor([[2.0, 1.0, 0.1]]), torch.tensor([0])
    print("smoothed loss:", smoothed_loss(logits, target, 0.1).item())


if __name__ == "__main__":
    demo()
