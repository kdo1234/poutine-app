"""
minitorch -- a small, readable, numpy-only re-implementation of the part of PyTorch that
the Learn module's GPT-2 (`gpt2_reference.py`) uses, so the same code can run in the
browser (Pyodide has numpy but no torch).

    import minitorch
    minitorch.install()          # now `import torch` gives minitorch
    import torch

Layout (each file is short and meant to be read):
    dtypes.py         torch.float32 / torch.long / ... and type promotion
    autograd.py       the backward engine: graph nodes, topological sort, no_grad
    tensor.py         Tensor: numpy array + autograd; elementwise, reduction, view ops
    kernels.py        matrix products (numpy `@`, or einsum when numpy has no BLAS)
    functions.py      torch.* functions: tensor(), zeros(), cat, stack, sort, topk, ...
    rng.py            the global random generator: manual_seed, randn, multinomial
    formatting.py     repr(tensor), identical to PyTorch's printout
    nn/               Module, Linear, Embedding, Dropout, ModuleList; functional; init; utils
    optim.py          SGD, Adam, AdamW
    serialization.py  load_npz / save_npz (weights as numpy .npz files)

What is supported is listed in python/learn/TORCH_SUBSET.md; anything else raises
NotImplementedError with a message saying so.
"""

import sys
from contextlib import contextmanager

from . import autograd, dtypes, nn, optim
from .autograd import enable_grad, is_grad_enabled, no_grad, set_grad_enabled
from .dtypes import (bool_ as bool, double, dtype, float, float16, float32, float64, half,  # noqa: A004
                     int, int8, int16, int32, int64, long, short, uint8)
from .functions import (abs, allclose, arange, argmax, argmin, as_tensor, bmm, cat, clamp,  # noqa: A004
                        clip, cumsum, empty, equal, exp, eye, flatten, from_numpy, full,
                        dot, full_like, gather, get_default_dtype, is_tensor, isclose, isfinite, isinf, isnan, linspace, log,
                        log_softmax, masked_fill, max, maximum, mean, min, minimum, mm, numel, round,
                        ones, ones_like, permute, pow, relu, reshape, set_default_dtype, sigmoid,
                        softmax, sort, sqrt, squeeze, stack, std, sum, tanh, tensor, topk,
                        transpose, tril, triu, unsqueeze, var, where, zeros, zeros_like)
from .rng import (initial_seed, manual_seed, multinomial, rand, rand_like, randint, randn,
                  randn_like, randperm, seed)
from .serialization import load_npz, save_npz
from .tensor import Size, Tensor, matmul
from .unsupported import module_getattr

__version__ = "0.1.0+minitorch"

__getattr__ = module_getattr("torch")


def _torch_module_names():
    return {
        "torch": sys.modules[__name__],
        "torch.nn": nn,
        "torch.nn.functional": nn.functional,
        "torch.nn.init": nn.init,
        "torch.nn.utils": nn.utils,
        "torch.optim": optim,
        "torch.autograd": autograd,
    }


def install():
    """Make `import torch` (and torch.nn, torch.nn.functional, torch.optim, ...) import
    minitorch. This is what the in-browser kernel does before running lesson code."""
    sys.modules.update(_torch_module_names())


@contextmanager
def as_torch():
    """Temporarily install minitorch as `torch` (restores the previous modules after)."""
    names = _torch_module_names()
    saved = {name: sys.modules.get(name) for name in names}
    install()
    try:
        yield sys.modules[__name__]
    finally:
        for name, module in saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module
