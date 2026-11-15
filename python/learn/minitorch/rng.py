"""
rng -- random numbers from ONE global generator, reset by `manual_seed`.

Every random draw in minitorch (randn, randint, multinomial, dropout masks, weight init)
comes from the same numpy Generator, so `torch.manual_seed(1337)` makes a whole run
reproducible. The numbers are NOT the same as real PyTorch's for the same seed (torch uses
a different algorithm, Mersenne Twister + its own transforms); only determinism is promised.
"""

import numpy as np

from . import dtypes
from .tensor import Tensor, _shape_arg, _wrap

DEFAULT_SEED = 67280421310721   # torch's default initial seed


class _Global:
    seed = DEFAULT_SEED
    generator = np.random.Generator(np.random.PCG64(DEFAULT_SEED))


def generator():
    """The global numpy Generator (for other minitorch modules)."""
    return _Global.generator


def manual_seed(seed):
    """Restart the global random stream from `seed`."""
    seed = int(seed)
    _Global.seed = seed
    _Global.generator = np.random.Generator(np.random.PCG64(seed & 0xFFFFFFFFFFFFFFFF))
    return _Global.generator


def seed():
    s = int(np.random.SeedSequence().entropy) & 0xFFFFFFFFFFFF
    manual_seed(s)
    return s


def initial_seed():
    return _Global.seed


def _float_dtype(dtype):
    return dtypes.to_numpy_dtype(dtype) if dtype is not None else np.dtype(np.float32)


def randn(*size, dtype=None, requires_grad=False, generator=None, device=None):
    """Samples from the standard normal distribution N(0, 1)."""
    values = _Global.generator.standard_normal(_shape_arg(size), dtype=np.float32)
    return Tensor(values.astype(_float_dtype(dtype), copy=False), requires_grad=requires_grad)


def rand(*size, dtype=None, requires_grad=False, generator=None, device=None):
    """Samples uniformly from [0, 1)."""
    values = _Global.generator.random(_shape_arg(size), dtype=np.float32)
    return Tensor(values.astype(_float_dtype(dtype), copy=False), requires_grad=requires_grad)


def randint(*args, size=None, dtype=None, generator=None, device=None):
    """randint(high, size) or randint(low, high, size): integers in [low, high)."""
    args = list(args)
    if size is None:
        size = args.pop()
    low, high = (0, args[0]) if len(args) == 1 else (args[0], args[1])
    values = _Global.generator.integers(low, high, size=_shape_arg((size,)), dtype=np.int64)
    np_dtype = dtypes.to_numpy_dtype(dtype) if dtype is not None else np.int64
    return _wrap(values.astype(np_dtype, copy=False))


def randperm(n, dtype=None):
    values = _Global.generator.permutation(n).astype(np.int64)
    return _wrap(values if dtype is None else values.astype(dtypes.to_numpy_dtype(dtype)))


def randn_like(t, dtype=None):
    return randn(*t.shape, dtype=dtype or t.dtype)


def rand_like(t, dtype=None):
    return rand(*t.shape, dtype=dtype or t.dtype)


def multinomial(input, num_samples, replacement=False, generator=None):
    """Draw `num_samples` category indices per row, with probability proportional to the
    row's (non-negative) weights. 1-D input -> (num_samples,), 2-D (B, V) -> (B, num_samples).

    How: turn each row into a cumulative distribution (running sum, scaled to end at 1),
    draw u ~ Uniform[0, 1), and find the first category whose cumulative value exceeds u."""
    probs = input.array.astype(np.float64)
    squeeze = probs.ndim == 1
    if squeeze:
        probs = probs[None, :]
    if probs.ndim != 2:
        raise RuntimeError("prob_dist must be 1 or 2 dim")
    if np.any(probs < 0) or not np.all(np.isfinite(probs)):
        raise RuntimeError("probability tensor contains either `inf`, `nan` or element < 0")
    n_rows, n_cats = probs.shape
    if not replacement and num_samples > n_cats:
        raise RuntimeError("cannot sample n_sample > prob_dist.size(-1) samples without "
                           "replacement")
    out = np.empty((n_rows, num_samples), dtype=np.int64)
    rng = _Global.generator
    for s in range(num_samples):
        totals = probs.sum(axis=1)
        if np.any(totals <= 0):
            raise RuntimeError("invalid multinomial distribution (sum of probabilities <= 0)")
        cdf = np.cumsum(probs, axis=1) / totals[:, None]
        u = rng.random(n_rows)
        for row in range(n_rows):
            choice = int(np.searchsorted(cdf[row], u[row], side="right"))
            # guard against rounding at the very end of the cdf
            choice = min(choice, int(np.flatnonzero(probs[row])[-1]))
            out[row, s] = choice
            if not replacement:
                probs[row, choice] = 0.0      # without replacement: can't be drawn again
    return _wrap(out[0] if squeeze else out)


def bernoulli_mask(shape, keep_prob):
    """Boolean mask, True with probability keep_prob (used by dropout)."""
    return _Global.generator.random(shape, dtype=np.float32) < keep_prob
