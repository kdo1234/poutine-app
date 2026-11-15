"""Learn module rich outputs (design doc `docs/learn-module-design.md` §4).

Pure Python + numpy. Emits `VizSpec`-shaped dicts (the executable contract is
`src/learn/viz/spec.ts`) through a callback the kernel worker installs with
`lab.set_emit(callback)`.

Every helper here duck-types its tensor argument: it works with plain numpy
arrays, real `torch.Tensor`, and the `minitorch` `torch` shim (spec:
`python/learn/TORCH_SUBSET.md`, not required to be importable for this module
to work) as long as the value has `.shape` and either `.tolist()` or can be
handed to `np.asarray()`.

When no callback has been installed (e.g. importing this module directly in
a test, or in a plain REPL) every emitted spec is appended to `captured`
instead, so callers can inspect what would have been displayed.
"""

from __future__ import annotations

import json
import os
import sys

import numpy as np

# Specs recorded when no external callback is installed (tests, plain REPL).
captured = []

_emit_callback = None


def set_emit(callback):
    """Installs the worker's emit callback: `callback(spec: dict) -> None`.

    Pass `None` to go back to recording into `captured`.
    """
    global _emit_callback
    _emit_callback = callback


def clear_captured():
    """Empties `captured`. Useful between test cases."""
    captured.clear()


def _emit(spec):
    if _emit_callback is not None:
        _emit_callback(spec)
    else:
        captured.append(spec)


def _to_array(t):
    """Best-effort conversion of a duck-typed tensor to a numpy array."""
    if hasattr(t, "detach"):
        try:
            t = t.detach()
        except Exception:  # best-effort: a value that cannot detach is used as it is
            pass
    if isinstance(t, np.ndarray):
        return t
    if hasattr(t, "tolist"):
        return np.asarray(t.tolist())
    return np.asarray(t)


def _shape_of(t):
    if hasattr(t, "shape"):
        return tuple(int(d) for d in t.shape)
    return tuple(np.asarray(t).shape)


# One display stays well under the kernel's 64 MiB stdout cap. Graph nodes
# already stop at 200; these match that kind of quick-look bound.
PLOT_MAX_POINTS = 2048
ATTN_MAX_SIDE = 64
TOKEN_MAX_COUNT = 512
TOKEN_MAX_CHARS = 64


def _downsample_2d(mat, max_side=64):
    """Downsamples a 2-D array to at most `max_side` x `max_side` by
    striding (not interpolating — this is for a quick-look display, not a
    faithful resample)."""
    rows, cols = mat.shape
    row_step = max(1, -(-rows // max_side))  # ceil division
    col_step = max(1, -(-cols // max_side))
    return mat[::row_step, ::col_step]


def show(t, name=None):
    """Emits a `shape` spec describing `t`, plus a `matrix` spec when `t` is
    2-D (or, for a higher-D tensor, its first 2-D slice — index 0 on every
    leading dimension). Matrices are downsampled to at most 64x64 for
    display."""
    label = name or "tensor"
    shape = _shape_of(t)
    _emit(
        {
            "primitive": "shape",
            "params": {"tensors": [{"name": label, "shape": list(shape)}]},
        }
    )

    arr = _to_array(t)
    mat = None
    if arr.ndim == 2:
        mat = arr
    elif arr.ndim > 2 and all(d > 0 for d in arr.shape[: arr.ndim - 2]):
        mat = arr[(0,) * (arr.ndim - 2)]
    if mat is not None and mat.ndim == 2 and mat.size > 0:
        mat = _downsample_2d(np.asarray(mat, dtype=float))
        _emit(
            {
                "primitive": "matrix",
                "params": {"data": mat.tolist(), "caption": label},
            }
        )


def _capped_plot_series(ys, xs, limit):
    """Keeps `ys` and `xs` the same length, striding both when they are longer than `limit`."""
    y = np.asarray(_to_array(ys), dtype=float).reshape(-1)
    x = None if xs is None else np.asarray(_to_array(xs), dtype=float).reshape(-1)
    count = int(y.size if x is None else min(y.size, x.size))
    y = y[:count]
    if x is not None:
        x = x[:count]
    if count > limit:
        step = max(1, (count + limit - 1) // limit)
        y = y[::step][:limit]
        if x is not None:
            x = x[::step][:limit]
    y_list = y.tolist()
    x_list = list(range(len(y_list))) if x is None else x.tolist()
    return x_list, y_list


def plot(ys, xs=None, label=None):
    """Emits a `line` spec with one series (`ys` against `xs`, or the index
    when `xs` is omitted). Longer series are strided to `PLOT_MAX_POINTS`."""
    xs_list, ys_list = _capped_plot_series(ys, xs, PLOT_MAX_POINTS)
    _emit(
        {
            "primitive": "line",
            "params": {"series": [{"label": label or "y", "x": xs_list, "y": ys_list}]},
        }
    )


def attn(weights, tokens):
    """Emits a `matrix` spec for an attention-weights matrix, labeled with
    `tokens` on both axes and a causal mask. Accepts a batched/multi-head
    tensor and uses its first 2-D slice."""
    mat = _to_array(weights).astype(float)
    if mat.ndim > 2:
        mat = mat[(0,) * (mat.ndim - 2)]
    if mat.ndim == 2:
        mat = _downsample_2d(mat, ATTN_MAX_SIDE)
    label_cap = max(mat.shape) if mat.ndim == 2 and mat.size else ATTN_MAX_SIDE
    token_labels = [str(tok)[:TOKEN_MAX_CHARS] for tok in list(tokens)[:label_cap]]
    _emit(
        {
            "primitive": "matrix",
            "params": {
                "data": mat.tolist(),
                "rowLabels": token_labels,
                "colLabels": token_labels,
                "mask": "causal",
            },
        }
    )


def _node_id(obj, seen_ids):
    key = id(obj)
    node_id = seen_ids.get(key)
    if node_id is None:
        node_id = f"n{len(seen_ids)}"
        seen_ids[key] = node_id
    return node_id


def _scalar(value):
    """Best-effort float conversion of a node's value/grad, for the graph
    label. Returns `None` (omit from the spec) when it isn't scalar-like."""
    if value is None:
        return None
    try:
        if hasattr(value, "item"):
            return float(value.item())
        if hasattr(value, "tolist"):
            listed = value.tolist()
            if isinstance(listed, list):
                return None
            return float(listed)
        return float(value)
    except Exception:
        return None


def _children_of(node):
    """Returns `(children, op_label)` for one autograd-graph node.

    Duck-types across two shapes:
    - a minitorch/micrograd-style node: `_prev` (iterable of parents) and
      `_op` (str op name)
    - a torch-style node: `grad_fn` with `next_functions` (a tuple of
      `(fn, input_index)` pairs, some possibly `None` for leaves)
    """
    prev = getattr(node, "_prev", None)
    if prev is not None:
        op = getattr(node, "_op", None) or ""
        return list(prev), op

    grad_fn = getattr(node, "grad_fn", None)
    # minitorch records one `Node` per op, holding the *input tensors* rather than torch's
    # `next_functions` chain of backward fns — so walk tensor to tensor, which also gives a
    # graph a learner recognises (their own variables, not `MulBackward0`).
    if grad_fn is not None and hasattr(grad_fn, "inputs"):
        raw = grad_fn.name() if callable(getattr(grad_fn, "name", None)) else str(getattr(grad_fn, "_name", ""))
        op = raw.replace("Backward", "").rstrip("0123456789")  # "MulBackward0" -> "Mul"
        return list(grad_fn.inputs), op
    if grad_fn is not None:
        children = []
        for entry in getattr(grad_fn, "next_functions", []) or []:
            fn = entry[0] if isinstance(entry, (tuple, list)) else entry
            if fn is not None:
                children.append(fn)
        op = type(grad_fn).__name__.replace("Backward", "").replace("0", "")
        return children, op

    return [], None


def graph(tensor, max_nodes=200):
    """Walks an autograd graph from `tensor` (minitorch's `_prev`/`_op`, or
    torch's `grad_fn`/`next_functions`) and emits a `graph` spec. Intended
    for a tensor produced by at least one operation — a bare leaf has no
    edges to show."""
    nodes = []
    edges = []
    seen_edges = set()
    seen_ids = {}
    visited = set()
    stack = [tensor]
    while stack and len(nodes) < max_nodes:
        node = stack.pop()
        key = id(node)
        if key in visited:
            continue
        visited.add(key)

        node_id = _node_id(node, seen_ids)
        label = getattr(node, "label", None) or type(node).__name__
        value = _scalar(getattr(node, "data", getattr(node, "value", None)))
        if value is None and hasattr(node, "shape") and getattr(node, "size", None) is not None:
            value = _scalar(node)  # a 0-d tensor (minitorch/torch): show its number
        # Reading `.grad` on a non-leaf torch tensor only warns; the value lives on leaves.
        grad = _scalar(getattr(node, "grad", None)) if getattr(node, "is_leaf", True) else None
        entry = {"id": node_id, "label": str(label)}
        if value is not None:
            entry["value"] = value
        if grad is not None:
            entry["grad"] = grad
        nodes.append(entry)

        children, op = _children_of(node)
        for child in children:
            child_id = _node_id(child, seen_ids)
            edge_key = (child_id, node_id)
            if edge_key not in seen_edges:
                seen_edges.add(edge_key)
                edge = {"from": child_id, "to": node_id}
                if op:
                    edge["op"] = op
                edges.append(edge)
            stack.append(child)

    _emit({"primitive": "graph", "params": {"nodes": nodes, "edges": edges}})


def tokens(ids, tokenizer):
    """Emits a `tokens` spec (`mode: "bpe"`) by decoding each id through
    `tokenizer`. Duck-types a Hugging-Face-style tokenizer
    (`convert_ids_to_tokens`) or one that only offers `decode([id])`."""
    id_list = [int(i) for i in np.asarray(_to_array(ids)).reshape(-1).tolist()]
    id_list = id_list[:TOKEN_MAX_COUNT]
    if hasattr(tokenizer, "convert_ids_to_tokens"):
        pieces = [str(piece)[:TOKEN_MAX_CHARS] for piece in tokenizer.convert_ids_to_tokens(id_list)]
    else:
        pieces = [str(tokenizer.decode([token_id]))[:TOKEN_MAX_CHARS] for token_id in id_list]
    _emit({"primitive": "tokens", "params": {"mode": "bpe", "tokens": pieces}})


# ---------------------------------------------------------------------------
# Snapshots (design doc §10.3): the only trained-model data the course has.
# Seven small JSON files captured once from a since-retired tiny GPT-2 and
# shipped under `packs/ai/content/snapshots/`. No model is loaded here.
# ---------------------------------------------------------------------------

SNAPSHOT_IDS = (
    "attention",
    "token-map",
    "positions",
    "next-token",
    "logit-lens",
    "samples",
    "loss-curve",
)

# Where the kernel stages the pack's snapshots in the in-app (Pyodide) FS.
IN_APP_SNAPSHOT_DIR = "/learn/snapshots"

# The on-disk pack, for pytest / a plain REPL run from the repo.
_REPO_SNAPSHOT_DIR = os.path.abspath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "content", "learn-pack", "snapshots")
)


def _snapshot_dir(explicit, caller_globals):
    """Resolution order: an explicit `snapshot_dir`; a `SNAPSHOT_DIR` variable
    in the caller's namespace (the kernel and the concept checker define one);
    `/learn/snapshots` when it exists (in-app); else the repo's pack folder."""
    if explicit:
        return explicit
    from_namespace = caller_globals.get("SNAPSHOT_DIR") if caller_globals else None
    if from_namespace:
        return from_namespace
    main = sys.modules.get("__main__")
    if main is not None and getattr(main, "SNAPSHOT_DIR", None):
        return main.SNAPSHOT_DIR
    if os.path.isdir(IN_APP_SNAPSHOT_DIR):
        return IN_APP_SNAPSHOT_DIR
    return _REPO_SNAPSHOT_DIR


def snapshot(snapshot_id, snapshot_dir=None):
    """Returns the parsed JSON of one snapshot, e.g. `lab.snapshot("attention")`.

    Every snapshot is a dict with a `provenance` object plus the fields listed
    in design doc §10.3 (`attention`: prompt/tokens/layers[].heads, `token-map`:
    trained/untrained points, `positions`: similarity, `next-token`: prompts,
    `logit-lens`: prompt/tokens/layers[].top, `samples`: untrained/trained,
    `loss-curve`: steps/train/val)."""
    if snapshot_id not in SNAPSHOT_IDS:
        raise ValueError(f"unknown snapshot {snapshot_id!r}; expected one of {', '.join(SNAPSHOT_IDS)}")
    frame = sys._getframe(1)
    directory = _snapshot_dir(snapshot_dir, frame.f_globals)
    with open(os.path.join(directory, f"{snapshot_id}.json"), encoding="utf-8") as f:
        return json.load(f)


# ---------------------------------------------------------------------------
# Sandbox helpers (design doc §11.3, PLAN §14.3 S3/S4/S7). Used by the kernel
# worker (`src/learn/kernel/kernel.worker.ts`) and the pack build; pure
# Python + numpy, duck-typed across numpy, real torch and minitorch.
# ---------------------------------------------------------------------------

import ast as _ast
import itertools as _itertools
import types as _types

TENSOR_PREVIEW_SIDE = 8
TRACE_REPR_CHARS = 120
TRACE_MAX_VARIABLES = 40
TRACE_DEFAULT_MAX_STEPS = 300

# Names every kernel namespace starts with (the worker's bootstrap); never interesting in a trace.
_BOOTSTRAP_NAMES = frozenset({"SNAPSHOT_DIR", "MODEL_DIR", "DATA_DIR"})


def _is_tensor(value):
    """A numpy array, a real torch tensor or a minitorch tensor (numpy scalars are numbers)."""
    if isinstance(value, np.generic):
        return False
    if isinstance(value, np.ndarray):
        return True
    return hasattr(value, "shape") and hasattr(value, "dtype") and hasattr(value, "tolist")


def _dtype_name(value):
    return str(getattr(value, "dtype", ""))


def _round(x):
    x = float(x)
    if x != x or x in (float("inf"), float("-inf")):
        return x
    return round(x, 4)


def tensor_info(value, max_side=TENSOR_PREVIEW_SIDE):
    """`{shape, dtype, preview}` for a tensor-like `value`, else `None` (design §11.3).

    `preview` is always 2-D and at most `max_side` x `max_side`: a 0-d tensor becomes `[[v]]`,
    a 1-D one a single row, and a 3-D+ one its first 2-D slice (index 0 on every leading dim).
    Values are rounded to 4 decimals; bools become 0/1."""
    if not _is_tensor(value):
        return None
    try:
        arr = _to_array(value)
        shape = [int(d) for d in _shape_of(value)]
        if arr.dtype == bool:
            arr = arr.astype(int)
        if arr.ndim == 0:
            mat = arr.reshape(1, 1)
        elif arr.ndim == 1:
            mat = arr.reshape(1, -1)
        else:
            mat = arr[(0,) * (arr.ndim - 2)] if all(d > 0 for d in arr.shape[:-2]) else np.zeros((0, 0))
        mat = mat[:max_side, :max_side]
        preview = [[_round(x) for x in row] for row in np.asarray(mat, dtype=float).tolist()]
        return {"shape": shape, "dtype": _dtype_name(value), "preview": preview}
    except Exception:
        return None


def _cap(text, limit=TRACE_REPR_CHARS):
    text = " ".join(str(text).split()) if "\n" in str(text) else str(text)
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _safe_repr(value):
    try:
        return repr(value)
    except Exception:
        return f"<{type(value).__name__}>"


def _brief(value, depth=0):
    """A short, one-line description: lists/dicts show a few items then "… N more";
    tensors show their values when tiny, else shape + dtype."""
    if _is_tensor(value):
        shape = tuple(int(d) for d in _shape_of(value))
        numel = int(np.prod(shape)) if shape else 1
        if numel <= 8:
            return " ".join(_safe_repr(value).split())
        dims = ", ".join(str(d) for d in shape)
        return f"tensor of shape ({dims}), {_dtype_name(value).replace('torch.', '')}"
    if isinstance(value, (list, tuple, set, frozenset)):
        opener, closer = {list: "[]", tuple: "()"}.get(type(value), "{}")
        if depth >= 2:
            return f"{opener}…{closer}"
        items = [_brief(item, depth + 1) for item in _itertools.islice(value, 8)]
        more = len(value) - len(items)
        body = ", ".join(items) + (f", … {more} more" if more > 0 else "")
        if isinstance(value, tuple) and len(value) == 1:
            body += ","
        return f"{opener}{body}{closer}"
    if isinstance(value, dict):
        if depth >= 2:
            return "{…}"
        items = [f"{_brief(k, depth + 1)}: {_brief(v, depth + 1)}" for k, v in _itertools.islice(value.items(), 6)]
        more = len(value) - len(items)
        return "{" + ", ".join(items) + (f", … {more} more" if more > 0 else "") + "}"
    return _cap(_safe_repr(value))


def trace_value(value):
    """`TraceValue` (design §11.3): `{repr, kind, shape?}`; `repr` is at most 120 characters."""
    if _is_tensor(value):
        return {
            "repr": _cap(_brief(value)),
            "kind": "tensor",
            "shape": [int(d) for d in _shape_of(value)],
        }
    if isinstance(value, (bool, int, float, complex, np.number, np.bool_)):
        kind = "number"
    elif isinstance(value, str):
        kind = "str"
    elif isinstance(value, (list, tuple, set, frozenset)):
        kind = "list"
    elif isinstance(value, dict):
        kind = "dict"
    else:
        kind = "other"
    return {"repr": _cap(_brief(value)), "kind": kind}


_HIDDEN_TYPES = (_types.ModuleType, _types.FunctionType, _types.BuiltinFunctionType, type)


def _trace_locals(mapping, is_module):
    out = {}
    for name, value in list(mapping.items()):
        if name.startswith("_") or isinstance(value, _HIDDEN_TYPES):
            continue
        if is_module and name in _BOOTSTRAP_NAMES:
            continue
        out[name] = trace_value(value)
        if len(out) >= TRACE_MAX_VARIABLES:
            break
    return out


class _TraceLimit(BaseException):
    """Raised from the trace function to stop a cell once `max_steps` steps are recorded."""


def trace_cell(ns, code, max_steps=TRACE_DEFAULT_MAX_STEPS, filename="<cell>"):
    """Runs `code` in the dict `ns` line by line (like Python Tutor) and records, after each line
    of the cell's own code (its module frame and any function the cell defines), the variables of
    the frame that ran it.

    Returns `{steps: [{line, locals}], before, truncated, error}`: `before` is the cell's
    variables as they were before it ran (so a value left by an earlier run isn't shown as new),
    `line` is 1-based in `code`, `locals`
    maps names to `trace_value`s, `truncated` is True when the cell was stopped after `max_steps`
    steps (so an endless loop still returns), and `error` is the exception the cell raised
    (or `None`). A SyntaxError is raised to the caller instead: nothing ran."""
    compiled = compile(code, filename, "exec")
    before = _trace_locals(ns, True)
    steps = []
    state = {"truncated": False}
    pending = {}

    def record(frame, line):
        if len(steps) >= max_steps:
            state["truncated"] = True
            raise _TraceLimit()
        steps.append({"line": line, "locals": _trace_locals(frame.f_locals, frame.f_code.co_name == "<module>")})

    def local_trace(frame, event, _arg):
        key = id(frame)
        if event == "line":
            if key in pending:
                record(frame, pending[key])
            pending[key] = frame.f_lineno
        elif event in ("return", "exception"):
            if key in pending:
                record(frame, pending.pop(key))
        return local_trace

    def global_trace(frame, event, _arg):
        if event == "call" and frame.f_code.co_filename == filename:
            return local_trace
        return None

    error = None
    previous = sys.gettrace()
    sys.settrace(global_trace)
    try:
        exec(compiled, ns)
    except _TraceLimit:
        state["truncated"] = True
    except BaseException as exc:  # the learner's error: reported, not raised
        error = exc
    finally:
        sys.settrace(previous)
    return {"steps": steps, "before": before, "truncated": state["truncated"], "error": error}


# ---------------------------------------------------------------------------
# Supported API (PLAN §14.3 S7): what the notebook's autocomplete offers.
# `npm run learn:pack:build` calls this and writes
# `src/learn/kernel/supportedApi.generated.json`.
# ---------------------------------------------------------------------------

# Public-looking names minitorch has for its own plumbing, not torch API.
_NOT_TORCH_API = frozenset({"install", "as_torch", "load_npz", "save_npz", "module_getattr",
                            "bernoulli_mask", "unsupported", "contextmanager", "array"})
_TORCH_SUBMODULES = frozenset({"nn", "optim", "autograd", "functional", "init", "utils"})


def _always_unsupported(fn):
    """True when `fn`'s body (after its docstring) is just `raise unsupported(...)`."""
    import inspect
    import textwrap

    try:
        tree = _ast.parse(textwrap.dedent(inspect.getsource(fn)))
    except (OSError, TypeError, SyntaxError):
        return False
    body = tree.body[0].body if tree.body and hasattr(tree.body[0], "body") else []
    if body and isinstance(body[0], _ast.Expr) and isinstance(getattr(body[0], "value", None), _ast.Constant):
        body = body[1:]
    if len(body) != 1 or not isinstance(body[0], _ast.Raise):
        return False
    call = body[0].exc
    return isinstance(call, _ast.Call) and getattr(call.func, "id", None) == "unsupported"


def _signature(obj):
    import inspect

    try:
        return str(inspect.signature(obj))
    except (TypeError, ValueError):
        return ""


def _api_entry(name, obj):
    if isinstance(obj, _types.ModuleType):
        return {"name": name, "kind": "module"}
    if isinstance(obj, type):
        return {"name": name, "kind": "class", "detail": _signature(obj)}
    if callable(obj):
        return {"name": name, "kind": "function", "detail": _signature(obj)}
    return {"name": name, "kind": "constant"}


def _module_api(module):
    entries = []
    for name in sorted(dir(module)):
        if name.startswith("_") or name in _NOT_TORCH_API:
            continue
        obj = getattr(module, name)
        if isinstance(obj, _types.ModuleType):
            if name not in _TORCH_SUBMODULES:
                continue
        elif callable(obj) and not str(getattr(obj, "__module__", "") or "").startswith("minitorch"):
            continue  # a helper minitorch imported (e.g. contextlib.contextmanager)
        entries.append(_api_entry(name, obj))
    return entries


def _tensor_api(tensor_cls):
    entries = []
    for name in sorted(dir(tensor_cls)):
        if name.startswith("_") or name in _NOT_TORCH_API:
            continue
        attr = tensor_cls.__dict__.get(name, getattr(tensor_cls, name, None))
        if callable(attr) and not isinstance(attr, property):
            if _always_unsupported(attr):
                continue
            detail = _signature(attr).replace("(self, ", "(", 1).replace("(self)", "()", 1)
            entries.append({"name": name, "kind": "method", "detail": detail})
        else:
            entries.append({"name": name, "kind": "property"})
    return entries


def supported_api():
    """`{torch, torch.nn, torch.nn.functional, Tensor, lab}`: each a sorted list of
    `{name, kind, detail?}` introspected from minitorch (and this module), for autocomplete."""
    import minitorch

    lab_module = sys.modules[__name__]
    lab_names = ("show", "plot", "attn", "graph", "tokens", "snapshot")
    return {
        "torch": _module_api(minitorch),
        "torch.nn": _module_api(minitorch.nn),
        "torch.nn.functional": _module_api(minitorch.nn.functional),
        "Tensor": _tensor_api(minitorch.Tensor),
        "lab": [_api_entry(name, getattr(lab_module, name)) for name in lab_names],
    }
