"""
nn.functional -- stateless neural-network ops (softmax, cross-entropy, linear, ...).

Each op here is ONE autograd node with a hand-derived backward, rather than a chain of
smaller ops: it is faster, numerically safer, and the backward formulas are short enough
to read (they are the classic results you would derive on paper).
"""

import numpy as np

from .. import kernels
from ..rng import bernoulli_mask
from ..tensor import _make, _wrap, _wrap_dim
from ..unsupported import module_getattr, unsupported


def softmax(input, dim=None, dtype=None, _stacklevel=3):
    """exp(x) / sum(exp(x)) along `dim`: turns scores into probabilities.

    Subtracting the row max first changes nothing mathematically but keeps exp() from
    overflowing. -inf scores become exactly 0 (exp(-inf) = 0).
    backward: dx = y * (g - sum(g * y))  (the Jacobian of softmax applied to g)."""
    if dim is None:
        raise unsupported("softmax without an explicit dim")
    x = input.array
    if x.dtype.kind != "f":
        x = x.astype(np.float32)
    d = _wrap_dim(dim, x.ndim)
    e = np.exp(x - x.max(axis=d, keepdims=True))
    y = e / e.sum(axis=d, keepdims=True)

    def backward(g):
        return (y * (g - (g * y).sum(axis=d, keepdims=True)),)
    return _make(y, (input,), backward, "SoftmaxBackward0")


def log_softmax(input, dim=None, dtype=None, _stacklevel=3):
    """log(softmax(x)) computed stably as x - max - log(sum(exp(x - max)))."""
    if dim is None:
        raise unsupported("log_softmax without an explicit dim")
    x = input.array
    d = _wrap_dim(dim, x.ndim)
    shifted = x - x.max(axis=d, keepdims=True)
    out = shifted - np.log(np.exp(shifted).sum(axis=d, keepdims=True))

    def backward(g):
        return (g - np.exp(out) * g.sum(axis=d, keepdims=True),)
    return _make(out, (input,), backward, "LogSoftmaxBackward0")


def cross_entropy(input, target, weight=None, size_average=None, ignore_index=-100,
                  reduce=None, reduction="mean", label_smoothing=0.0):
    """Average of -log p(correct class), where p = softmax(input).

    input: (N, C) scores (logits), target: (N,) int64 class ids.
    backward: d loss / d input = (softmax(input) - one_hot(target)) / N
    -- push the correct class's score up and every other score down, in proportion to
    the probability the model wrongly gave it."""
    if weight is not None or label_smoothing != 0.0 or size_average is not None or \
            reduce is not None:
        raise unsupported("cross_entropy with weight / label_smoothing / legacy arguments")
    x, t = input.array, target.array
    if t.dtype.kind == "f":
        raise unsupported("cross_entropy with probability targets")
    squeeze = x.ndim == 1
    if squeeze:
        x, t = x[None, :], t.reshape(1)
    if x.ndim != 2:
        raise unsupported("cross_entropy on inputs with more than 2 dims")
    n, c = x.shape
    if t.shape != (n,):
        raise ValueError(f"Expected input batch_size ({n}) to match target batch_size "
                         f"({t.shape[0] if t.ndim else 1}).")
    valid = t != ignore_index
    safe_t = np.where(valid, t, 0)
    bad = (safe_t < 0) | (safe_t >= c)
    if np.any(bad):
        raise IndexError(f"Target {int(safe_t[bad][0])} is out of bounds.")
    rows = np.arange(n)
    shifted = x - x.max(axis=1, keepdims=True)
    log_sum_exp = np.log(np.exp(shifted).sum(axis=1, keepdims=True))
    log_probs = shifted - log_sum_exp                      # (N, C) log softmax
    losses = -log_probs[rows, safe_t] * valid              # (N,)
    count = int(valid.sum())
    if reduction == "mean":
        out = losses.sum() / x.dtype.type(count) if count else np.asarray(np.nan, x.dtype)
    elif reduction == "sum":
        out = losses.sum()
    elif reduction == "none":
        out = losses if not squeeze else losses[0]
    else:
        raise ValueError(f"{reduction} is not a valid value for reduction")
    in_shape = input.array.shape

    def backward(g):
        grad = np.exp(log_probs)                            # softmax
        grad[rows, safe_t] -= 1.0                           # minus one-hot
        grad *= valid[:, None]
        if reduction == "mean":
            grad *= g / x.dtype.type(count)
        elif reduction == "sum":
            grad *= g
        else:
            grad *= np.reshape(g, (n, 1))
        return (grad.reshape(in_shape),)
    return _make(out, (input,), backward, "NllLossBackward0")


def linear(input, weight, bias=None):
    """y = x @ W^T + b, for x of shape (..., in) and W of shape (out, in).

    backward: dx = g @ W,   dW = g^T @ x (summed over all leading dims),   db = sum(g)."""
    x, w = input.array, weight.array
    if x.shape[-1] != w.shape[1]:
        rows = x.size // x.shape[-1] if x.shape[-1] else 0
        raise RuntimeError(f"mat1 and mat2 shapes cannot be multiplied "
                           f"({rows}x{x.shape[-1]} and {w.shape[1]}x{w.shape[0]})")
    x2 = x.reshape(-1, x.shape[-1])                         # fold leading dims into rows
    out2 = kernels.mm_nt(x2, w)
    if bias is not None:
        out2 = out2 + bias.array
    out = out2.reshape(x.shape[:-1] + (w.shape[0],))

    def backward(g):
        g2 = g.reshape(-1, w.shape[0])
        gx = kernels.mm(g2, w).reshape(x.shape) if input._requires_grad else None
        gw = kernels.mm_tn(g2, x2) if weight._requires_grad else None
        gb = g2.sum(axis=0) if bias is not None and bias._requires_grad else None
        return gx, gw, gb
    if x.ndim == 2:
        name = "AddmmBackward0" if bias is not None else "MmBackward0"
    else:
        name = "ViewBackward0" if bias is not None else "UnsafeViewBackward0"
    return _make(out, (input, weight, bias), backward, name)


def embedding(input, weight, padding_idx=None, max_norm=None, norm_type=2.0,
              scale_grad_by_freq=False, sparse=False):
    """Row lookup: out[..., :] = weight[input[...], :].

    backward: each looked-up row receives the gradient of every position that used it
    (added up, since a token can appear many times in a batch)."""
    if padding_idx is not None or max_norm is not None or scale_grad_by_freq or sparse:
        raise unsupported("embedding with padding_idx / max_norm / scale_grad_by_freq / sparse")
    idx = input.array
    if idx.dtype.kind not in "iu":
        raise RuntimeError(f"Expected tensor for argument #1 'indices' to have one of the "
                           f"following scalar types: Long, Int; but got {input.type()} instead "
                           f"(while checking arguments for embedding)")
    w = weight.array
    if idx.size and (idx.min() < 0 or idx.max() >= w.shape[0]):
        raise IndexError("index out of range in self")
    out = w[idx]

    def backward(g):
        gw = np.zeros_like(w)
        np.add.at(gw, idx.reshape(-1), g.reshape(-1, w.shape[1]))
        return (gw,)
    return _make(out, (weight,), backward, "EmbeddingBackward0")


def dropout(input, p=0.5, training=True, inplace=False):
    """During training, zero each element with probability p and scale the survivors by
    1/(1-p) so the expected value is unchanged. Identity in eval mode or when p == 0."""
    if p < 0.0 or p > 1.0:
        raise ValueError(f"dropout probability has to be between 0 and 1, but got {p}")
    if not training or p == 0.0:
        return input
    x = input.array
    if p == 1.0:
        scale = np.zeros((), dtype=x.dtype)
        mask = np.zeros(x.shape, dtype=bool)
    else:
        scale = x.dtype.type(1.0 / (1.0 - p))
        mask = bernoulli_mask(x.shape, 1.0 - p)
    factor = mask * scale                               # 0 or 1/(1-p), dtype of x
    factor = factor.astype(x.dtype, copy=False)
    return _make(x * factor, (input,), lambda g: (g * factor,), "MulBackward0")


def relu(input, inplace=False):
    return input.relu()


def sigmoid(input):
    return input.sigmoid()


def tanh(input):
    return input.tanh()


def one_hot(tensor, num_classes=-1):
    """int64 (..., num_classes) tensor with a 1 at each class id."""
    t = tensor.array
    if t.dtype.kind not in "iu":
        raise RuntimeError("one_hot is only applicable to index tensor of type LongTensor.")
    if t.size and t.min() < 0:
        raise RuntimeError("Class values must be non-negative.")
    if num_classes == -1:
        num_classes = int(t.max()) + 1 if t.size else 0
    elif t.size and t.max() >= num_classes:
        raise RuntimeError("Class values must be smaller than num_classes.")
    out = (t[..., None] == np.arange(num_classes)).astype(np.int64)
    return _wrap(out)


def mse_loss(input, target, reduction="mean"):
    """mean((input - target)^2), built from differentiable tensor ops."""
    diff = input - target
    sq = diff * diff
    if reduction == "mean":
        return sq.mean()
    if reduction == "sum":
        return sq.sum()
    return sq


__getattr__ = module_getattr("torch.nn.functional")
