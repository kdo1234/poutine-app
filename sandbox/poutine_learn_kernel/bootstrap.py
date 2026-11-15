"""Cell, test and trace helpers. Same behaviour as the iOS Pyodide worker's bootstrap."""

from __future__ import annotations

import ast
import os
import pkgutil
import sys
import traceback


def install_torch_shim() -> None:
    try:
        import minitorch
    except ImportError:
        return
    sys.modules["torch"] = minitorch
    path = getattr(minitorch, "__path__", None)
    if not path:
        return
    for _finder, name, _ispkg in pkgutil.walk_packages(path, prefix="minitorch."):
        try:
            mod = __import__(name, fromlist=["_"])
        except Exception:
            continue
        sys.modules["torch." + name[len("minitorch.") :]] = mod


NAMESPACE_BOOTSTRAP = """
import os
SNAPSHOT_DIR = os.environ.get("POUTINE_LEARN_SCRATCH", "/learn/snapshots")
try:
    import torch
except ImportError:  # best-effort: torch is optional in the kernel image
    pass
try:
    import lab
except ImportError:  # best-effort: the lab helper is optional in the kernel image
    pass
try:
    import torch.nn as nn
except ImportError:  # best-effort: torch is optional in the kernel image
    pass
try:
    import torch.nn.functional as F
except ImportError:  # best-effort: torch is optional in the kernel image
    pass
"""


def fresh_namespace() -> dict:
    ns: dict = {}
    exec(compile(NAMESPACE_BOOTSTRAP, "<bootstrap>", "exec"), ns)
    return ns


def trim_traceback(exc: BaseException) -> list[str]:
    te = traceback.TracebackException.from_exception(exc, capture_locals=False)
    lines: list[str] = []
    frames = [frame for frame in te.stack if frame.filename in ("<cell>", "<test>")]
    if frames:
        lines.append("Traceback (most recent call last):")
        for frame in frames:
            lines.append(f'  File "{frame.filename}", line {frame.lineno}, in {frame.name}')
            if frame.line:
                lines.append(f"    {frame.line}")
    lines.extend(line.rstrip("\n") for line in te.format_exception_only())
    return lines


def tensor_info(value):
    try:
        import lab

        return lab.tensor_info(value)
    except Exception:
        return None


def run_cell(ns: dict, code: str) -> dict:
    try:
        tree = ast.parse(code, mode="exec")
    except SyntaxError as exc:
        return {
            "ok": False,
            "ename": type(exc).__name__,
            "evalue": str(exc),
            "traceback": trim_traceback(exc),
            "has_result": False,
            "repr": None,
        }
    body = list(tree.body)
    tail = None
    if body and isinstance(body[-1], ast.Expr):
        tail = body.pop()
    try:
        if body:
            exec(compile(ast.Module(body=body, type_ignores=[]), "<cell>", "exec"), ns)
        if tail is not None:
            value = eval(compile(ast.Expression(tail.value), "<cell>", "eval"), ns)
            if value is not None:
                info = tensor_info(value)
                result = {"ok": True, "has_result": True, "repr": repr(value)}
                if info is not None:
                    result["tensor"] = info
                return result
        return {"ok": True, "has_result": False, "repr": None}
    except BaseException as exc:
        return {
            "ok": False,
            "ename": type(exc).__name__,
            "evalue": str(exc),
            "traceback": trim_traceback(exc),
            "has_result": False,
            "repr": None,
        }


def run_trace(ns: dict, code: str, max_steps: int) -> dict:
    try:
        import lab

        outcome = lab.trace_cell(ns, code, max_steps=max_steps)
    except SyntaxError as exc:
        return {
            "steps": [],
            "truncated": False,
            "error": {"ename": type(exc).__name__, "evalue": str(exc), "traceback": trim_traceback(exc)},
        }
    except Exception as exc:
        return {
            "steps": [],
            "truncated": False,
            "error": {"ename": type(exc).__name__, "evalue": str(exc), "traceback": trim_traceback(exc)},
        }
    error = outcome.get("error")
    return {
        "steps": outcome.get("steps") or [],
        "before": outcome.get("before") or {},
        "truncated": bool(outcome.get("truncated")),
        "error": None
        if error is None
        else {"ename": type(error).__name__, "evalue": str(error), "traceback": trim_traceback(error)},
    }


def run_test(ns: dict, code: str, tests: str) -> dict:
    scratch = dict(ns)
    stage = "code"
    try:
        exec(compile(code, "<cell>", "exec"), scratch)
        stage = "test"
        exec(compile(tests, "<test>", "exec"), scratch)
    except AssertionError as exc:
        if str(exc):
            return {"passed": False, "message": str(exc)}
        frames = [frame for frame in traceback.extract_tb(exc.__traceback__) if frame.filename == "<test>"]
        line = frames[-1].line.strip() if frames and frames[-1].line else ""
        if not line and frames:
            lines = tests.splitlines()
            lineno = frames[-1].lineno or 0
            line = lines[lineno - 1].strip() if 0 < lineno <= len(lines) else ""
        return {"passed": False, "message": f"This check failed: {line}" if line else "Assertion failed."}
    except BaseException as exc:
        return {
            "passed": False,
            "message": f"{type(exc).__name__}: {exc}",
            "error": {
                "ename": type(exc).__name__,
                "evalue": str(exc),
                "traceback": trim_traceback(exc),
                "stage": stage,
            },
        }
    return {"passed": True, "message": None}
