"""minitorch.nn -- layers (Module, Linear, Embedding, Dropout, ModuleList, Parameter),
plus the `functional`, `init` and `utils` submodules, mirroring torch.nn."""

from . import functional, init, utils
from .modules import Dropout, Embedding, Linear, Module, ModuleList, Parameter, ReLU
from ..unsupported import module_getattr

__all__ = ["Dropout", "Embedding", "Linear", "Module", "ModuleList", "Parameter", "ReLU",
           "functional", "init", "utils"]

__getattr__ = module_getattr("torch.nn")
