"""
optim -- optimizers: turn gradients into parameter updates.

All updates happen in place on the parameters' numpy arrays (no autograd involved), in
float32, following PyTorch's formulas operation by operation so results match closely.
"""

import math

import numpy as np

from .tensor import Tensor
from .unsupported import module_getattr


class Optimizer:
    """Holds `param_groups`: a list of dicts, each with "params" and its own settings
    (lr, weight_decay, ...). A plain list of parameters becomes a single group."""

    def __init__(self, params, defaults):
        self.defaults = defaults
        self.state = {}                      # per-parameter state, keyed by id(param)
        params = list(params)
        if not params:
            raise ValueError("optimizer got an empty parameter list")
        groups = params if isinstance(params[0], dict) else [{"params": params}]
        self.param_groups = []
        for g in groups:
            group = dict(defaults)
            group.update(g)
            group["params"] = list(group["params"])
            if any(isinstance(p, Tensor) and not p.is_leaf for p in group["params"]):
                raise ValueError("can't optimize a non-leaf Tensor")
            self.param_groups.append(group)

    def zero_grad(self, set_to_none=True):
        """Clear gradients before the next backward() (they accumulate otherwise)."""
        for group in self.param_groups:
            for p in group["params"]:
                if set_to_none:
                    p.grad = None
                elif p.grad is not None:
                    p.grad.array[...] = 0

    def step(self):
        raise NotImplementedError


class SGD(Optimizer):
    """p -= lr * (grad + weight_decay * p), optionally with momentum."""

    def __init__(self, params, lr=1e-3, momentum=0.0, weight_decay=0.0):
        super().__init__(params, dict(lr=lr, momentum=momentum, weight_decay=weight_decay))

    def step(self):
        for group in self.param_groups:
            lr, mom, wd = group["lr"], group["momentum"], group["weight_decay"]
            for p in group["params"]:
                if p.grad is None:
                    continue
                d_p = p.grad.array
                if wd != 0:
                    d_p = d_p + np.float32(wd) * p.array
                if mom != 0:
                    buf = self.state.get(id(p))
                    if buf is None:
                        buf = d_p.copy()
                    else:
                        buf *= np.float32(mom)
                        buf += d_p
                    self.state[id(p)] = buf
                    d_p = buf
                p.array -= np.float32(lr) * d_p


class Adam(Optimizer):
    """Adam: per-parameter step sizes from running averages of the gradient (m) and of
    the squared gradient (v). weight_decay here is the classic L2 term added to the grad."""

    decoupled = False

    def __init__(self, params, lr=1e-3, betas=(0.9, 0.999), eps=1e-8, weight_decay=0.0):
        super().__init__(params, dict(lr=lr, betas=betas, eps=eps, weight_decay=weight_decay))

    def step(self):
        for group in self.param_groups:
            lr, (beta1, beta2), eps, wd = (group["lr"], group["betas"], group["eps"],
                                           group["weight_decay"])
            for p in group["params"]:
                if p.grad is None:
                    continue
                param, grad = p.array, p.grad.array
                state = self.state.get(id(p))
                if state is None:
                    state = {"step": 0, "exp_avg": np.zeros_like(param),
                             "exp_avg_sq": np.zeros_like(param)}
                    self.state[id(p)] = state
                state["step"] += 1
                step = state["step"]
                if self.decoupled:
                    # AdamW: shrink the weights directly, separately from the gradient
                    param *= np.float32(1 - lr * wd)
                elif wd != 0:
                    grad = grad + np.float32(wd) * param
                m, v = state["exp_avg"], state["exp_avg_sq"]
                m += (grad - m) * np.float32(1 - beta1)            # m = b1*m + (1-b1)*g
                v *= np.float32(beta2)
                v += grad * grad * np.float32(1 - beta2)            # v = b2*v + (1-b2)*g^2
                bias_correction1 = 1 - beta1 ** step               # early m, v are biased
                bias_correction2 = 1 - beta2 ** step               # toward 0: undo that
                step_size = lr / bias_correction1
                denom = np.sqrt(v) / np.float32(math.sqrt(bias_correction2)) + np.float32(eps)
                param -= np.float32(step_size) * (m / denom)


class AdamW(Adam):
    """Adam with DECOUPLED weight decay: p -= lr * wd * p, then the Adam update."""

    decoupled = True

    def __init__(self, params, lr=1e-3, betas=(0.9, 0.999), eps=1e-8, weight_decay=1e-2):
        Optimizer.__init__(self, params, dict(lr=lr, betas=betas, eps=eps,
                                              weight_decay=weight_decay))


__getattr__ = module_getattr("torch.optim")
