"""
serialization -- weights live in numpy .npz files ({state_dict key: float32 array}).

torch.save / torch.load (pickle) are not supported; `gpt2_reference.py` saves with
`np.savez` and loads with `np.load` + `torch.tensor(array)`, which works unchanged.
"""

import numpy as np

from .tensor import Tensor


def load_npz(path):
    """Read an .npz of arrays into {name: Tensor}. Tied weights (the same matrix saved
    under two names, e.g. wte.weight and lm_head.weight) simply appear twice;
    Module.load_state_dict copies both into the one shared parameter."""
    with np.load(path) as f:
        return {name: Tensor(np.array(f[name])) for name in f.files}


def save_npz(state_dict, path):
    """Write {name: Tensor} to an .npz file as float32 arrays."""
    arrays = {name: np.asarray(t.detach().array if isinstance(t, Tensor) else t,
                               dtype=np.float32)
              for name, t in state_dict.items()}
    np.savez(path, **arrays)
