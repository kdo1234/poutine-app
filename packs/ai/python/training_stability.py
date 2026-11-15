"""
training_stability.py -- Keeping training steady: gradient clipping and batch norm vs. layer norm
(models course, step 45), and why big runs spike (step 52).

Nothing here trains a model. Each idea is a few lines of plain Python on numbers small enough to
check by hand, so it runs the same under real PyTorch and under minitorch (the numpy torch used in
the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Gradient clipping     the length of all gradients taken as one long vector; shrink them
                                all by one factor when it is over max_norm (same as
                                torch.nn.utils.clip_grad_norm_), vs. clamping each number
  Part 2  Batch vs. layer norm  a (B, C) table: batch norm averages each feature (column) over the
                                batch, layer norm each example's (row's) own features; running
                                statistics for evaluation; a batch of one
  Part 3  Loss spikes           Adam's second average reacts slowly: after a long calm, a burst of
                                large gradients gets steps several times the usual size (a lower
                                beta2 keeps them near 1); PaLM's restart-and-skip recipe

    python packs/ai/python/training_stability.py

Shapes: B examples in a batch, C features (channels) per example.
"""

import math


# =====================================================================================
# Part 1 -- Gradient clipping: cap the length, keep the direction
# =====================================================================================

def global_norm(grads):
    """The length of every gradient taken together as one long vector.
    `grads` is a list of tensors' gradients, each a list of numbers."""
    return math.sqrt(sum(g * g for t in grads for g in t))


# <concept:gradient-clipping>
def clip_global_norm(grads, max_norm):
    total = global_norm(grads)                        # one length for the whole model
    scale = min(1.0, max_norm / (total + 1e-6))       # 1 (no change) when already short enough
    return [[g * scale for g in t] for t in grads], total
# </concept:gradient-clipping>


def clip_by_value(grads, limit):
    """The cruder option: clamp every number into [-limit, limit] on its own (direction can change)."""
    return [[max(-limit, min(limit, g)) for g in t] for t in grads]


def direction(grads):
    """The unit vector along all gradients together: what clipping by norm keeps."""
    n = global_norm(grads)
    return [g / n for t in grads for g in t]


# =====================================================================================
# Part 2 -- Batch norm vs. layer norm: which axis gets averaged
# =====================================================================================

def mean_var(xs):
    m = sum(xs) / len(xs)
    return m, sum((x - m) ** 2 for x in xs) / len(xs)


def normalize(xs, eps=1e-5, stats=None):
    """Subtract the mean, divide by the spread (both from `xs` unless `stats` = (mean, var) is given)."""
    m, v = stats if stats is not None else mean_var(xs)
    return [(x - m) / math.sqrt(v + eps) for x in xs]


# <concept:batch-norm>
def layer_norm(X):                        # X: B rows (examples) of C features
    return [normalize(row) for row in X]  # each example on its own
def batch_norm(X):
    cols = [normalize(list(col)) for col in zip(*X)]   # each feature over the batch
    return [list(row) for row in zip(*cols)]
# </concept:batch-norm>


def column_stats(X):
    """(mean, var) of each feature over the batch: what batch norm averages."""
    return [mean_var(list(col)) for col in zip(*X)]


def update_running(running, X, momentum=0.1):
    """Batch norm's running statistics, updated every training step (PyTorch's default momentum 0.1).
    Unlike PyTorch, the variance kept here is the batch's plain (divide-by-B) variance."""
    return [((1 - momentum) * rm + momentum * m, (1 - momentum) * rv + momentum * v)
            for (rm, rv), (m, v) in zip(running, column_stats(X))]


def batch_norm_eval(X, running):
    """At evaluation time batch norm uses the stored running statistics, not the batch's own."""
    cols = [normalize(list(col), stats=st) for col, st in zip(zip(*X), running)]
    return [list(row) for row in zip(*cols)]


# =====================================================================================
# Part 3 -- Loss spikes: Adam's second average lags behind a sudden burst
# =====================================================================================

# <concept:loss-spikes>
def adam_update(g, m, v, b1=0.9, b2=0.999, eps=1e-8):
    m = b1 * m + (1 - b1) * g                 # average gradient: catches up in about 10 steps
    v = b2 * v + (1 - b2) * g * g             # average squared size: about 1 / (1 - b2) steps
    return m / (math.sqrt(v) + eps), m, v     # the step, in units of the learning rate
# </concept:loss-spikes>


def calm_then_burst(calm=0.001, burst=1.0, burst_steps=30, b2=0.999):
    """Step sizes (in learning rates) while gradients jump from `calm` to `burst`, 1000x bigger.
    Adam starts settled after a long calm: its averages equal the calm gradient and its square
    (long after the start, bias correction is about 1, so it is left out). Returns the step sizes
    for the first calm-looking step and then each burst step."""
    m, v = calm, calm * calm
    steady, _, _ = adam_update(calm, m, v, b2=b2)
    steps = [steady]
    for _ in range(burst_steps):
        s, m, v = adam_update(burst, m, v, b2=b2)
        steps.append(s)
    return steps


def restart_plan(spike_step, back=100, skip=300):
    """PaLM's recipe (Chowdhery et al. 2022): restart from a checkpoint about 100 steps before the
    spike and skip roughly 200-500 batches around it. Returns (restart step, first batch skipped,
    first batch used again)."""
    start = spike_step - back
    return start, start, start + skip


if __name__ == "__main__":
    clipped, total = clip_global_norm([[3.0], [4.0]], 1.0)
    print("gradients 3 and 4: length", total, "-> by norm", clipped, "by value", clip_by_value([[3.0], [4.0]], 1.0))
    X = [[1.0, 2.0, 3.0], [3.0, 6.0, 9.0]]
    print("layer norm:", [[round(v, 2) for v in r] for r in layer_norm(X)])
    print("batch norm:", [[round(v, 2) for v in r] for r in batch_norm(X)])
    for b2 in (0.999, 0.95):
        s = calm_then_burst(b2=b2)
        print(f"beta2 {b2}: calm step {s[0]:.2f}, first burst step {s[1]:.2f}, largest {max(s):.2f}")
