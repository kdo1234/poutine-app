"""
nn.init -- fill a weight tensor IN PLACE with starting values (no gradient recorded).

Initialization matters: all-zero weights would make every neuron identical forever,
and too-large random weights make activations explode through deep stacks.
"""

import math

from .. import rng
from ..autograd import no_grad


def normal_(tensor, mean=0.0, std=1.0, generator=None):
    """Fill with samples from Normal(mean, std)."""
    with no_grad():
        tensor.array[...] = rng.generator().normal(mean, std, tensor.array.shape)
    return tensor


def uniform_(tensor, a=0.0, b=1.0, generator=None):
    """Fill with samples from Uniform[a, b)."""
    with no_grad():
        tensor.array[...] = rng.generator().uniform(a, b, tensor.array.shape)
    return tensor


def zeros_(tensor):
    with no_grad():
        tensor.array[...] = 0
    return tensor


def ones_(tensor):
    with no_grad():
        tensor.array[...] = 1
    return tensor


def constant_(tensor, val):
    with no_grad():
        tensor.array[...] = val
    return tensor


def xavier_uniform_(tensor, gain=1.0, generator=None):
    """Uniform with variance 2 / (fan_in + fan_out) (Glorot & Bengio)."""
    fan_out, fan_in = tensor.array.shape[0], tensor.array.shape[1]
    bound = gain * math.sqrt(6.0 / (fan_in + fan_out))
    return uniform_(tensor, -bound, bound)


from ..unsupported import module_getattr  # noqa: E402

__getattr__ = module_getattr("torch.nn.init")
