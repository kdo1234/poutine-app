"""Shared fixtures: real torch, minitorch, and gpt2_reference.py imported under each.

Run (needs real torch for the parity checks):
    /path/to/venv/bin/python -m pytest python/learn/minitorch/tests
"""

import importlib.util
import os
import sys

import numpy as np
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
PACKAGE = os.path.dirname(HERE)                       # python/learn/minitorch
LEARN = os.path.dirname(PACKAGE)                      # python/learn
REPO = os.path.abspath(os.path.join(LEARN, "..", ".."))
REPO = os.path.dirname(os.path.dirname(LEARN))
REFERENCE = os.path.join(REPO, "packs", "ai", "python", "gpt2_reference.py")   # the pack's reference model

# A few lines of Shakespeare, enough to learn a small byte-level BPE vocabulary for the
# tokenizer/generation parity checks. (The course ships no corpus and no trained model.)
TOY_TEXT = """ROMEO:
But soft, what light through yonder window breaks?
It is the east, and Juliet is the sun.
Arise, fair sun, and kill the envious moon,
Who is already sick and pale with grief,
That thou her maid art far more fair than she.

JULIET:
O Romeo, Romeo! wherefore art thou Romeo?
Deny thy father and refuse thy name;
Or, if thou wilt not, be but sworn my love,
And I'll no longer be a Capulet.

HAMLET:
To be, or not to be, that is the question:
Whether 'tis nobler in the mind to suffer
The slings and arrows of outrageous fortune,
Or to take arms against a sea of troubles
And by opposing end them.
"""

if LEARN not in sys.path:
    sys.path.insert(0, LEARN)

import minitorch  # noqa: E402

torch = pytest.importorskip("torch")


def load_reference(backend):
    """Import gpt2_reference.py as a fresh module whose `torch` is `backend`
    ("torch" or "minitorch"). The file itself is not modified."""
    name = f"gpt2_reference_{backend}"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, REFERENCE)
    module = importlib.util.module_from_spec(spec)
    if backend == "minitorch":
        with minitorch.as_torch():
            spec.loader.exec_module(module)
    else:
        spec.loader.exec_module(module)
    sys.modules[name] = module
    return module


@pytest.fixture(scope="session")
def ref_torch():
    return load_reference("torch")


@pytest.fixture(scope="session")
def ref_mini():
    return load_reference("minitorch")


def to_numpy(t):
    """numpy copy of a torch or minitorch tensor."""
    if isinstance(t, minitorch.Tensor):
        return np.array(t.detach().array)
    return t.detach().numpy().copy()
