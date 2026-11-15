"""
training_start.py -- Starting training well (models course, step 45) and trading compute for
memory (hardware course, step 112).

Nothing here trains a model. Each idea is a few lines of plain Python on numbers small enough to
check by hand, so it runs the same under real PyTorch and under minitorch (the numpy torch used in
the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Weight initialization    how each layer scales the spread of its outputs; Xavier, He
                                   and GPT-2's 0.02 with smaller residual projections
  Part 2  Vanishing gradients      the gradient through many layers is a product of per-layer
                                   factors; residual paths and clipping
  Part 3  Learning-rate schedule   linear warmup, then cosine decay (same as gpt2_reference.get_lr);
                                   why Adam's first steps are full-size
  Part 4  Activation checkpointing keep every k-th layer's input, recompute the rest in backward;
                                   GPT-2 small's activation memory

    python packs/ai/python/training_start.py

Shapes: C the width of a layer (fan-in = number of inputs per output), L layers, T tokens,
B sequences in a batch, a attention heads.
"""

import math
import random


# =====================================================================================
# Part 1 -- Weight initialization: start every layer at the right scale
# =====================================================================================

def rms(values):
    """Root mean square: the spread around 0 (a ReLU's outputs are measured the same way)."""
    return math.sqrt(sum(v * v for v in values) / len(values))


def random_matrix(rows, cols, std_w, rng):
    return [[rng.gauss(0.0, std_w) for _ in range(cols)] for _ in range(rows)]


def activation_stds(width, depth, std_w, relu=False, n_inputs=8, seed=0):
    """Push n_inputs random inputs through `depth` random (width x width) layers; the spread after each."""
    rng = random.Random(seed)
    H = [[rng.gauss(0.0, 1.0) for _ in range(width)] for _ in range(n_inputs)]
    out = []
    for _ in range(depth):
        W = random_matrix(width, width, std_w, rng)
        H = [[sum(w * x for w, x in zip(row, h)) for row in W] for h in H]   # one linear layer
        if relu: H = [[max(0.0, v) for v in h] for h in H]
        out.append(rms([v for h in H for v in h]))
    return out


# <concept:weight-init>
def variance_gain(fan_in, std_w, relu=False):
    """Each layer multiplies the variance by fan_in * std^2 (half that after a ReLU)."""
    return fan_in * std_w ** 2 / (2 if relu else 1)
# </concept:weight-init>

def xavier_std(fan_in, fan_out):   return math.sqrt(2 / (fan_in + fan_out))   # Glorot & Bengio 2010
def he_std(fan_in):                return math.sqrt(2 / fan_in)               # He et al. 2015, for ReLU
def gpt2_std(n_layer, residual_proj=False):
    return 0.02 / math.sqrt(2 * n_layer) if residual_proj else 0.02           # 2 residual adds per block


def residual_stream_var(n_layer, branch_var=1.0, scaled=True):
    """Variance of the residual stream after n_layer blocks, starting at 1: each block adds two
    independent branch outputs (attention, MLP), each with variance branch_var, times the squared
    1/sqrt(2 n_layer) shrink when `scaled`."""
    shrink = 1 / (2 * n_layer) if scaled else 1.0
    return 1.0 + 2 * n_layer * branch_var * shrink


# =====================================================================================
# Part 2 -- Vanishing and exploding gradients: a product of many factors
# =====================================================================================

def sigmoid(x):
    return 1 / (1 + math.exp(-x))


def sigmoid_slope(x):
    """d sigmoid / dx = s (1 - s): at most 0.25, at x = 0."""
    s = sigmoid(x)
    return s * (1 - s)


# <concept:vanishing-gradients>
def gradient_through(factors):
    """Chain rule through a stack of layers: multiply every layer's local slope."""
    g = 1.0
    for f in factors:
        g *= f
    return g
# </concept:vanishing-gradients>

def residual_factors(branch_factors):
    """With a residual connection, out = x + f(x), so each layer's slope is 1 + f'(x)."""
    # <concept:vanishing-gradients>
    return [1 + f for f in branch_factors]
    # </concept:vanishing-gradients>


def sigmoid_chain(depth, w, x=0.0):
    """A stack of `depth` layers h = sigmoid(w * h). Returns (output, d output / d x) by the chain rule."""
    h, g = x, 1.0
    for _ in range(depth):
        g *= w * sigmoid_slope(w * h)
        h = sigmoid(w * h)
    return h, g


def clip_by_norm(grads, max_norm):
    """Gradient clipping: if the gradient's length is over max_norm, shrink it to max_norm."""
    length = math.sqrt(sum(g * g for g in grads))
    scale = min(1.0, max_norm / (length + 1e-6))
    return [g * scale for g in grads]


# =====================================================================================
# Part 3 -- Learning-rate schedule: warm up, then decay
# =====================================================================================

def warmup_cosine(step, peak, warmup, total, min_lr):
    """Same schedule as gpt2_reference.get_lr: straight line up, then half a cosine down."""
    if step < warmup:
        return peak * (step + 1) / warmup
    if step >= total:
        return min_lr
    progress = (step - warmup) / (total - warmup)                  # 0 -> 1
    return min_lr + 0.5 * (1 + math.cos(math.pi * progress)) * (peak - min_lr)


def lr_curve(peak, warmup, total, min_lr, steps):
    """(steps, learning rates) for a chart."""
    return list(steps), [warmup_cosine(s, peak, warmup, total, min_lr) for s in steps]


def adam_first_step(grad, lr, b1=0.9, b2=0.999, eps=1e-8):
    """Adam's very first update for one parameter. With bias correction it is lr * g / |g|:
    a full-size step of lr whatever the gradient's size, because one gradient is all the
    'typical size' Adam has seen so far."""
    m_hat = (1 - b1) * grad / (1 - b1)
    v_hat = (1 - b2) * grad * grad / (1 - b2)
    return -lr * m_hat / (math.sqrt(v_hat) + eps)


# =====================================================================================
# Part 4 -- Activation checkpointing: keep some activations, recompute the rest
# =====================================================================================

# <concept:activation-checkpointing>
def layer_activation_bytes(T, B, C, heads):
    """Bytes one transformer layer stores for backward, 16-bit (Korthikanti et al. 2022): T B C (34 + 5 a T / C)."""
    return T * B * C * (34 + 5 * heads * T / C)
# </concept:activation-checkpointing>

# <concept:activation-checkpointing>
def layer_input_bytes(T, B, C):
    return 2 * T * B * C                                           # one (B, T, C) tensor, 2 bytes each
# </concept:activation-checkpointing>

# <concept:activation-checkpointing>
def checkpointed_bytes(n_layer, T, B, C, heads):
    """Keep every layer's input; during backward rebuild one layer's activations at a time."""
    return n_layer * layer_input_bytes(T, B, C) + layer_activation_bytes(T, B, C, heads)
# </concept:activation-checkpointing>


def compute_cost(recompute):
    """Work per step in forward-pass units: forward 1, backward about 2, plus 1 more forward if recomputing."""
    return 1 + 2 + (1 if recompute else 0)


def segment_memory(n, k):
    """A chain of n equal pieces, keeping every k-th input: about n/k kept + k rebuilt at a time."""
    return math.ceil(n / k) + k


def backprop_checkpointed(ws, x, every):
    """A chain h = tanh(w h). Keep every `every`-th input; in backward, recompute each segment."""
    kept, h = {}, x
    for i, w in enumerate(ws):
        if i % every == 0: kept[i] = h
        h = math.tanh(w * h)
    grad, peak, recomputed = 1.0, 0, 0
    for start in sorted(kept, reverse=True):
        seg = [kept[start]]
        for w in ws[start:min(start + every, len(ws)) - 1]:
            seg.append(math.tanh(w * seg[-1])); recomputed += 1
        peak = max(peak, len(kept) + len(seg) - 1)
        for w, hin in reversed(list(zip(ws[start:], seg))):
            grad *= w * (1 - math.tanh(w * hin) ** 2)              # local slope of tanh(w h)
    return h, grad, peak, recomputed


if __name__ == "__main__":
    print("spread after 5 layers, width 256:")
    for s in (1.0, 0.02, 1 / math.sqrt(256)):
        print(f"  std {s:.4f}:", [round(v, 3) for v in activation_stds(256, 5, s)])
    print("sigmoid chain, 10 layers, w = 1: gradient", sigmoid_chain(10, 1.0)[1])
    print("lr at 0, 99, 1050, 2000:", [warmup_cosine(s, 3e-3, 100, 2000, 3e-4) for s in (0, 99, 1050, 2000)])
    print("GPT-2 small, 1024 tokens: store all", 12 * layer_activation_bytes(1024, 1, 768, 12) / 1e6, "MB;",
          "checkpointed", checkpointed_bytes(12, 1024, 1, 768, 12) / 1e6, "MB")
