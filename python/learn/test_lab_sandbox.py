"""pytest for the sandbox helpers in `lab.py` (trace_cell, trace_value, tensor_info,
supported_api — design doc §11.3, PLAN §14.3 S3/S4/S7). Runs against minitorch always and
real torch when it is installed:

    .venv-torch/bin/python -m pytest python/learn/test_lab_sandbox.py

`trace_cell` is exactly what the kernel worker runs for a `trace` message, so these are also the
worker-level tests of the step-through trace (the worker only converts the result to JSON).
"""

import json
import os
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(__file__))
import lab  # noqa: E402
import minitorch  # noqa: E402

try:
    import torch as real_torch
except ImportError:
    real_torch = None

BACKENDS = [pytest.param(minitorch, id="minitorch")]
if real_torch is not None:
    BACKENDS.append(pytest.param(real_torch, id="torch"))


# ─── trace_cell ───────────────────────────────────────────────────────────


BPE_CELL = """words = {"low": 5, "lower": 2}
pairs = {}
for w, n in words.items():
    for a, b in zip(w, w[1:]):
        pairs[(a, b)] = pairs.get((a, b), 0) + n
best = max(pairs, key=pairs.get)
"""


def test_trace_records_each_line_after_it_runs():
    out = lab.trace_cell({}, "a = 1\nb = a + 1\nc = [a, b]\n")
    assert out["truncated"] is False and out["error"] is None
    assert [s["line"] for s in out["steps"]] == [1, 2, 3]
    assert out["steps"][0]["locals"] == {"a": {"repr": "1", "kind": "number"}}
    assert out["steps"][1]["locals"]["b"] == {"repr": "2", "kind": "number"}
    assert out["steps"][2]["locals"]["c"] == {"repr": "[1, 2]", "kind": "list"}


def test_trace_reports_the_variables_from_before_the_cell_ran():
    ns = {"q": 5}
    out = lab.trace_cell(ns, "import math\nq = 6\n")
    assert out["before"] == {"q": {"repr": "5", "kind": "number"}}
    assert out["steps"][-1]["locals"]["q"] == {"repr": "6", "kind": "number"}


def test_trace_follows_plain_python_dicts_through_a_loop():
    ns = {}
    out = lab.trace_cell(ns, BPE_CELL)
    lines = [s["line"] for s in out["steps"]]
    assert lines[:3] == [1, 2, 3]
    assert lines.count(5) == 2 + 4  # "low" has 2 pairs, "lower" has 4
    pairs_seen = [s["locals"]["pairs"]["repr"] for s in out["steps"] if s["line"] == 5]
    assert pairs_seen[0] == "{('l', 'o'): 5}"
    assert pairs_seen[-1] == "{('l', 'o'): 7, ('o', 'w'): 7, ('w', 'e'): 2, ('e', 'r'): 2}"
    assert out["steps"][-1]["locals"]["best"] == {"repr": "('l', 'o')", "kind": "list"}
    assert ns["best"] == ("l", "o")  # it really ran in the namespace, like Run does


def test_trace_steps_into_functions_the_cell_defines_but_not_library_code():
    out = lab.trace_cell({}, "def double(z):\n    q = z * 2\n    return q\nr = double(sorted([3, 1]))\n")
    lines = [s["line"] for s in out["steps"]]
    assert lines == [1, 2, 3, 4]
    assert out["steps"][1]["locals"] == {"z": {"repr": "[1, 3]", "kind": "list"},
                                         "q": {"repr": "[1, 3, 1, 3]", "kind": "list"}}
    assert out["steps"][3]["locals"]["r"]["repr"] == "[1, 3, 1, 3]"


def test_trace_stops_an_endless_loop_at_max_steps():
    out = lab.trace_cell({}, "i = 0\nwhile True:\n    i += 1\n", max_steps=25)
    assert out["truncated"] is True
    assert len(out["steps"]) == 25
    assert out["error"] is None


def test_trace_reports_the_learners_error_and_the_steps_before_it():
    out = lab.trace_cell({}, "a = 1\nb = a / 0\nc = 2\n")
    assert isinstance(out["error"], ZeroDivisionError)
    assert [s["line"] for s in out["steps"]] == [1, 2]


def test_trace_raises_syntax_errors_before_running_anything():
    with pytest.raises(SyntaxError):
        lab.trace_cell({}, "a = (\n")


def test_trace_hides_modules_functions_private_and_bootstrap_names():
    ns = {"SNAPSHOT_DIR": "/learn/snapshots", "np": np, "_secret": 1}
    out = lab.trace_cell(ns, "def f():\n    return 1\nx = f()\n")
    assert out["steps"][-1]["locals"] == {"x": {"repr": "1", "kind": "number"}}


def test_trace_restores_the_previous_trace_function():
    before = sys.gettrace()
    lab.trace_cell({}, "x = 1\n")
    lab.trace_cell({}, "while True: pass\n", max_steps=3)
    assert sys.gettrace() is before


@pytest.mark.parametrize("torch", BACKENDS)
def test_trace_summarises_tensors_as_shape_and_dtype(torch):
    out = lab.trace_cell({"torch": torch}, "x = torch.ones(2, 3, 4)\ny = torch.tensor([1.0, 2.0])\n")
    x = out["steps"][-1]["locals"]["x"]
    assert x == {"repr": "tensor of shape (2, 3, 4), float32", "kind": "tensor", "shape": [2, 3, 4]}
    y = out["steps"][-1]["locals"]["y"]
    assert y == {"repr": "tensor([1., 2.])", "kind": "tensor", "shape": [2]}
    json.dumps(out["steps"])  # everything the worker posts must be plain JSON


# ─── trace_value ──────────────────────────────────────────────────────────


def test_trace_value_kinds_and_summaries():
    assert lab.trace_value(3) == {"repr": "3", "kind": "number"}
    assert lab.trace_value(np.float32(0.5))["kind"] == "number"
    assert lab.trace_value(True)["kind"] == "number"
    assert lab.trace_value("hi") == {"repr": "'hi'", "kind": "str"}
    assert lab.trace_value(list(range(100))) == {"repr": "[0, 1, 2, 3, 4, 5, 6, 7, … 92 more]", "kind": "list"}
    assert lab.trace_value((1,)) == {"repr": "(1,)", "kind": "list"}
    big = {i: i * i for i in range(10)}
    assert lab.trace_value(big) == {"repr": "{0: 0, 1: 1, 2: 4, 3: 9, 4: 16, 5: 25, … 4 more}", "kind": "dict"}
    assert lab.trace_value([[1, [2, [3]]]])["repr"] == "[[1, […]]]"
    assert lab.trace_value(object())["kind"] == "other"


def test_trace_value_caps_repr_at_120_characters():
    value = lab.trace_value("x" * 500)
    assert len(value["repr"]) == 120 and value["repr"].endswith("…")


def test_trace_value_survives_a_broken_repr():
    class Broken:
        def __repr__(self):
            raise RuntimeError("no")

    assert lab.trace_value(Broken()) == {"repr": "<Broken>", "kind": "other"}


# ─── tensor_info ──────────────────────────────────────────────────────────


@pytest.mark.parametrize("torch", BACKENDS)
def test_tensor_info_shape_dtype_and_first_slice_preview(torch):
    info = lab.tensor_info(torch.arange(24).reshape(2, 3, 4))
    assert info["shape"] == [2, 3, 4]
    assert info["dtype"] == "torch.int64"
    assert info["preview"] == [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11]]


@pytest.mark.parametrize("torch", BACKENDS)
def test_tensor_info_caps_preview_at_8_by_8_and_rounds(torch):
    info = lab.tensor_info(torch.ones(20, 30) / 3)
    assert info["shape"] == [20, 30]
    assert len(info["preview"]) == 8 and all(len(row) == 8 for row in info["preview"])
    assert info["preview"][0][0] == 0.3333


@pytest.mark.parametrize("torch", BACKENDS)
def test_tensor_info_scalars_vectors_and_bools(torch):
    assert lab.tensor_info(torch.tensor(2.5)) == {"shape": [], "dtype": "torch.float32", "preview": [[2.5]]}
    assert lab.tensor_info(torch.tensor([1.0, 2.0]))["preview"] == [[1.0, 2.0]]
    assert lab.tensor_info(torch.tensor([1.0, 2.0]) > 1.5)["preview"] == [[0, 1]]


def test_tensor_info_numpy_and_non_tensors():
    assert lab.tensor_info(np.zeros((2, 2)))["dtype"] == "float64"
    assert lab.tensor_info([1, 2]) is None
    assert lab.tensor_info(np.float64(1.0)) is None
    assert lab.tensor_info("text") is None


# ─── supported_api ────────────────────────────────────────────────────────


def test_supported_api_lists_minitorch_names_and_skips_plumbing():
    api = lab.supported_api()
    assert set(api) == {"torch", "torch.nn", "torch.nn.functional", "Tensor", "lab"}
    torch_names = {e["name"] for e in api["torch"]}
    assert {"tensor", "zeros", "softmax", "nn", "float32", "Tensor"} <= torch_names
    assert not {"install", "as_torch", "sys", "contextmanager", "load_npz", "dtypes"} & torch_names
    assert {"Linear", "Embedding", "functional"} <= {e["name"] for e in api["torch.nn"]}
    assert {"softmax", "cross_entropy"} <= {e["name"] for e in api["torch.nn.functional"]}
    tensor = {e["name"]: e for e in api["Tensor"]}
    assert tensor["view"]["kind"] == "method" and not tensor["view"]["detail"].startswith("(self")
    assert tensor["shape"]["kind"] == "property"
    assert "expand" not in tensor  # defined, but it only raises "not supported"
    assert "array" not in tensor  # minitorch's numpy storage
    json.dumps(api)


# ─── the worker's own Python (kernel.worker.ts BOOTSTRAP_PY) ──────────────


WORKER_TS = os.path.join(os.path.dirname(__file__), "..", "..", "src", "learn", "kernel", "kernel.worker.ts")


@pytest.fixture(scope="module")
def worker_py():
    """Runs the worker's BOOTSTRAP_PY (the exact Python Pyodide runs, unescaped from its TS template
    literal) in CPython with minitorch installed as torch — the worker-level test of `trace` and of
    the tensor summary on results, minus the Pyodide transport."""
    import re

    with open(WORKER_TS, encoding="utf-8") as f:
        source = f.read()
    body = re.search(r"const BOOTSTRAP_PY = `(.*?)`\n", source, re.S).group(1)
    body = body.replace("\\`", "`").replace("\\\\", "\\")
    def is_torch(name):
        return name == "torch" or name.startswith("torch.")

    saved = {name: module for name, module in sys.modules.items() if is_torch(name)}
    ns = {"__name__": "__worker__"}
    try:
        exec(compile(body, "<bootstrap>", "exec"), ns)  # installs minitorch as torch, like the worker
        yield ns
    finally:
        for name in [name for name in sys.modules if is_torch(name)]:
            del sys.modules[name]
        sys.modules.update(saved)


def test_worker_trace_round_trip(worker_py):
    cell_ns = worker_py["__fresh_namespace__"]()
    out = worker_py["__run_trace__"](cell_ns, "x = torch.ones(3, 4)\ny = x.sum()\n", 300)
    assert out["error"] is None and out["truncated"] is False
    assert [s["line"] for s in out["steps"]] == [1, 2]
    assert out["steps"][0]["locals"] == {"x": {"repr": "tensor of shape (3, 4), float32", "kind": "tensor", "shape": [3, 4]}}
    assert out["steps"][1]["locals"]["y"] == {"repr": "tensor(12.)", "kind": "tensor", "shape": []}
    json.dumps(out)


def test_worker_trace_errors_are_trimmed_to_the_cell(worker_py):
    cell_ns = worker_py["__fresh_namespace__"]()
    out = worker_py["__run_trace__"](cell_ns, "a = torch.ones(4, 3)\nb = a @ a\n", 300)
    assert out["error"]["ename"] == "RuntimeError"
    assert out["error"]["evalue"] == "mat1 and mat2 shapes cannot be multiplied (4x3 and 4x3)"
    assert out["error"]["traceback"][1] == '  File "<cell>", line 2, in <module>'
    syntax = worker_py["__run_trace__"](cell_ns, "a = (\n", 300)
    assert syntax["steps"] == [] and syntax["error"]["ename"] == "SyntaxError"


def test_worker_trace_stops_endless_loops(worker_py):
    out = worker_py["__run_trace__"](worker_py["__fresh_namespace__"](), "while True:\n    pass\n", 50)
    assert out["truncated"] is True and len(out["steps"]) == 50


def test_worker_result_carries_a_tensor_summary(worker_py):
    cell_ns = worker_py["__fresh_namespace__"]()
    out = worker_py["__run_cell__"](cell_ns, "x = torch.arange(6).reshape(2, 3)\nx")
    assert out["ok"] and out["has_result"]
    assert out["tensor"] == {"shape": [2, 3], "dtype": "torch.int64", "preview": [[0, 1, 2], [3, 4, 5]]}
    plain = worker_py["__run_cell__"](cell_ns, "1 + 1")
    assert plain["repr"] == "2" and plain["tensor"] is None
