"""
kernels -- the matrix products that dominate the run time, in two flavours.

numpy's `@` is only fast when numpy was built against a BLAS library (desktop numpy is).
The numpy that ships with Pyodide in the browser has NO BLAS: its `@` falls back to a
plain C loop that is 3-8x slower than `np.einsum` for our shapes, because einsum has
vectorized (SIMD) inner loops of its own. So:

    numpy with BLAS    -> use `@`                  (BLAS wins by far)
    numpy without BLAS -> use `np.einsum` strings  (the fastest thing available)

Both compute the same products; only the summation order (so the last float32 bits)
differs. Set MINITORCH_MATMUL=einsum or =blas (or call set_backend) to force one;
the parity tests pass with both.

    mm(a, b)     = a @ b        (batched: leading dims broadcast)
    mm_nt(a, b)  = a @ b^T      (last two dims of b swapped)
    mm_tn(a, b)  = a^T @ b      (last two dims of a swapped)
"""

import os
import sys

import numpy as np


def _numpy_has_blas():
    try:
        info = np.show_config(mode="dicts")
        return info["Build Dependencies"]["blas"]["name"] not in (None, "none")
    except Exception:  # noqa: BLE001  (older numpy without mode="dicts")
        return sys.platform != "emscripten"


_choice = os.environ.get("MINITORCH_MATMUL", "")
USE_EINSUM = _choice == "einsum" or (_choice != "blas" and not _numpy_has_blas())


def set_backend(name):
    """Switch the matrix-product kernels at runtime: "einsum" or "blas" (i.e. numpy `@`)."""
    global USE_EINSUM
    if name not in ("einsum", "blas"):
        raise ValueError("backend must be 'einsum' or 'blas'")
    USE_EINSUM = name == "einsum"


def _rows_last(a):
    """Contiguous copy with the last two dims swapped (so the summed index is last)."""
    return np.ascontiguousarray(np.swapaxes(a, -1, -2))


# einsum is fastest when the summed index is the LAST axis of both operands (every output
# element is then a dot product of two contiguous rows), so we transpose into that layout.

def mm(a, b):
    if USE_EINSUM:
        return np.einsum("...ik,...jk->...ij", a, _rows_last(b))
    return np.matmul(a, b)


def mm_nt(a, b):
    if USE_EINSUM:
        return np.einsum("...ik,...jk->...ij", a, b)
    return np.matmul(a, np.swapaxes(b, -1, -2))


def mm_tn(a, b):
    if USE_EINSUM:
        if a.ndim == 2 and b.ndim == 2:     # (for plain matrices this layout is as fast)
            return np.einsum("ki,kj->ij", a, b)
        return np.einsum("...ik,...jk->...ij", _rows_last(a), _rows_last(b))
    return np.matmul(np.swapaxes(a, -1, -2), b)
