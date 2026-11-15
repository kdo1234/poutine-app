"""
nn.utils -- gradient clipping.
"""

import numpy as np

from ..tensor import Tensor, _wrap
from ..unsupported import module_getattr


def clip_grad_norm_(parameters, max_norm, norm_type=2.0, error_if_nonfinite=False,
                    foreach=None):
    """Treat ALL gradients as one long vector; if its L2 norm exceeds max_norm, scale
    every gradient (in place) by max_norm / (norm + 1e-6). Returns the norm before clipping."""
    if isinstance(parameters, Tensor):
        parameters = [parameters]
    grads = [p.grad for p in parameters if p.grad is not None]
    if not grads:
        return _wrap(np.asarray(0.0, dtype=np.float32))
    if norm_type != 2.0:
        from ..unsupported import unsupported
        raise unsupported("clip_grad_norm_ with norm_type other than 2")
    # norm of the per-tensor norms == norm of everything concatenated
    per_tensor = np.array([np.sqrt(np.sum(np.square(g.array, dtype=np.float64))) for g in grads])
    total_norm = np.float32(np.sqrt(np.sum(per_tensor ** 2)))
    if error_if_nonfinite and not np.isfinite(total_norm):
        raise RuntimeError(f"The total norm of order {float(norm_type)} for gradients from "
                           "`parameters` is non-finite, so it cannot be clipped.")
    clip_coef = np.float32(max_norm) / (total_norm + np.float32(1e-6))
    clip_coef = min(clip_coef, np.float32(1.0))       # never scale gradients UP
    for g in grads:
        g.array *= clip_coef
    return _wrap(np.asarray(total_norm, dtype=np.float32))


def clip_grad_value_(parameters, clip_value, foreach=None):
    """Clamp every gradient element into [-clip_value, clip_value], in place."""
    if isinstance(parameters, Tensor):
        parameters = [parameters]
    for p in parameters:
        if p.grad is not None:
            np.clip(p.grad.array, -clip_value, clip_value, out=p.grad.array)


__getattr__ = module_getattr("torch.nn.utils")
