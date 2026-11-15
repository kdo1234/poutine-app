"""
formatting -- `repr(tensor)` exactly like PyTorch prints it.

A port of torch/_tensor_str.py (default print options: 4 decimals, 80 columns,
summarize with "..." above 1000 elements, 3 edge items). The rules torch uses:

  * All elements share one width, so columns line up.
  * Floats that are all whole numbers print as "1.", "2." (int mode).
  * Scientific notation when the largest/smallest nonzero magnitude ratio > 1000,
    the largest > 1e8, or (non-integers) the smallest < 1e-4.
  * Suffixes: dtype=... unless float32 / int64 / bool; then grad_fn=<...> or
    requires_grad=True.
"""

import math

import numpy as np

PRECISION = 4
THRESHOLD = 1000
EDGEITEMS = 3
LINEWIDTH = 80


class _Formatter:
    """Decides the common width and number style for all elements of one tensor."""

    def __init__(self, values):
        # values: numpy array of the (possibly summarized) elements
        self.floating = values.dtype.kind == "f"
        self.int_mode = True
        self.sci_mode = False
        self.max_width = 1
        flat = values.reshape(-1)
        if not self.floating:
            for v in flat.tolist():
                self.max_width = max(self.max_width, len(str(v)))
            return
        finite = flat[np.isfinite(flat) & (flat != 0)].astype(np.float64)
        if finite.size == 0:
            return
        absval = np.abs(finite)
        vmin, vmax = absval.min(), absval.max()
        self.int_mode = bool(np.all(finite == np.ceil(finite)))
        items = finite.tolist()
        if self.int_mode:
            if vmax / vmin > 1000.0 or vmax > 1.0e8:
                self.sci_mode = True
                self.max_width = max(len(f"{v:.{PRECISION}e}") for v in items)
            else:
                self.max_width = max(len(f"{v:.0f}") + 1 for v in items)
        else:
            if vmax / vmin > 1000.0 or vmax > 1.0e8 or vmin < 1.0e-4:
                self.sci_mode = True
                self.max_width = max(len(f"{v:.{PRECISION}e}") for v in items)
            else:
                self.max_width = max(len(f"{v:.{PRECISION}f}") for v in items)

    def width(self):
        return self.max_width

    def format(self, value):
        if self.floating:
            if self.sci_mode:
                s = f"{value:{self.max_width}.{PRECISION}e}"
            elif self.int_mode:
                s = f"{value:.0f}"
                if not (math.isinf(value) or math.isnan(value)):
                    s += "."
            else:
                s = f"{value:.{PRECISION}f}"
        else:
            s = str(value)
        return (self.max_width - len(s)) * " " + s


def _summarized(a):
    """Keep only the first and last EDGEITEMS entries along every dim (for width calc)."""
    if a.ndim == 0:
        return a
    if a.ndim == 1:
        if a.shape[0] > 2 * EDGEITEMS:
            return np.concatenate([a[:EDGEITEMS], a[-EDGEITEMS:]])
        return a
    if a.shape[0] > 2 * EDGEITEMS:
        rows = [a[i] for i in range(EDGEITEMS)] + [a[i] for i in range(len(a) - EDGEITEMS, len(a))]
    else:
        rows = [a[i] for i in range(a.shape[0])]
    return np.stack([_summarized(r) for r in rows])


def _vector_str(a, indent, summarize, fmt):
    element_length = fmt.width() + 2
    per_line = max(1, int(math.floor((LINEWIDTH - indent) / element_length)))
    if summarize and a.shape[0] > 2 * EDGEITEMS:
        data = ([fmt.format(v) for v in a[:EDGEITEMS].tolist()] + [" ..."]
                + [fmt.format(v) for v in a[-EDGEITEMS:].tolist()])
    else:
        data = [fmt.format(v) for v in a.tolist()]
    lines = [", ".join(data[i:i + per_line]) for i in range(0, len(data), per_line)]
    return "[" + ("," + "\n" + " " * (indent + 1)).join(lines) + "]"


def _tensor_str(a, indent, summarize, fmt):
    if a.ndim == 0:
        return fmt.format(a.item())
    if a.ndim == 1:
        return _vector_str(a, indent, summarize, fmt)
    if summarize and a.shape[0] > 2 * EDGEITEMS:
        slices = ([_tensor_str(a[i], indent + 1, summarize, fmt) for i in range(EDGEITEMS)]
                  + ["..."]
                  + [_tensor_str(a[i], indent + 1, summarize, fmt)
                     for i in range(len(a) - EDGEITEMS, len(a))])
    else:
        slices = [_tensor_str(a[i], indent + 1, summarize, fmt) for i in range(a.shape[0])]
    return "[" + ("," + "\n" * (a.ndim - 1) + " " * (indent + 1)).join(slices) + "]"


def _add_suffixes(text, suffixes, indent):
    parts = [text]
    last_line_len = len(text) - text.rfind("\n") + 1
    for suffix in suffixes:
        if last_line_len + len(suffix) + 2 > LINEWIDTH:
            parts.append(",\n" + " " * indent + suffix)
            last_line_len = indent + len(suffix)
        else:
            parts.append(", " + suffix)
            last_line_len += len(suffix) + 2
    parts.append(")")
    return "".join(parts)


_DEFAULT_DTYPES = ("float32", "int64", "bool")


def tensor_repr(t):
    """repr(tensor) in torch's format. `t` is a minitorch Tensor."""
    a = t.array
    prefix = "tensor("
    indent = len(prefix)
    suffixes = []
    dtype_name = t.dtype.name
    if a.size == 0:
        if a.ndim != 1:
            suffixes.append("size=" + str(tuple(a.shape)))
        if dtype_name != "float32":
            suffixes.append("dtype=" + repr(t.dtype))
        body = "[]"
    else:
        if dtype_name not in _DEFAULT_DTYPES:
            suffixes.append("dtype=" + repr(t.dtype))
        summarize = a.size > THRESHOLD
        fmt = _Formatter(_summarized(a) if summarize else a)
        body = _tensor_str(a, indent, summarize, fmt)
    if t.grad_fn is not None:
        suffixes.append(f"grad_fn=<{t.grad_fn.name()}>")
    elif t.requires_grad:
        suffixes.append("requires_grad=True")
    return _add_suffixes(prefix + body, suffixes, indent)
