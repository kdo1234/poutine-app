"""Newline-delimited kernel protocol on stdin/stdout.

The process is started by PoutineSandboxHelper on the no-network profile.
Lesson files are read from POUTINE_LEARN_DIR. Snapshots go to POUTINE_LEARN_SCRATCH.
"""

from __future__ import annotations

import json
import sys
import time
import traceback

from poutine_learn_kernel.bootstrap import fresh_namespace, install_torch_shim, run_cell, run_test, run_trace

REAL_STDOUT = sys.stdout
namespaces: dict[str, dict] = {}
current_id = ""


def emit(message: dict) -> None:
    REAL_STDOUT.write(json.dumps(message, separators=(",", ":")) + "\n")
    REAL_STDOUT.flush()


class _Capture:
    def __init__(self, name: str, exec_id: str) -> None:
        self.name = name
        self.exec_id = exec_id
        self.pending = ""

    def write(self, text: str) -> int:
        if not text:
            return 0
        self.pending += text
        while "\n" in self.pending:
            line, self.pending = self.pending.split("\n", 1)
            emit({"type": "stream", "id": self.exec_id, "name": self.name, "text": line + "\n"})
        return len(text)

    def flush(self) -> None:
        if self.pending:
            emit({"type": "stream", "id": self.exec_id, "name": self.name, "text": self.pending})
            self.pending = ""


def on_display(spec) -> None:
    if isinstance(spec, dict):
        emit({"type": "display", "id": current_id, "viz": spec})


def install_display() -> None:
    try:
        import lab

        lab.set_emit(on_display)
    except Exception as exc:
        emit({"type": "warning", "message": f"[learn kernel] could not install lab display hook: {exc}"})


def ready() -> None:
    started = time.perf_counter()
    learn = __import__("os").environ.get("POUTINE_LEARN_DIR", "")
    python_dir = __import__("os").path.join(learn, "python") if learn else ""
    if python_dir and python_dir not in sys.path:
        sys.path.insert(0, python_dir)
    install_torch_shim()
    install_display()
    numpy_version = ""
    try:
        import numpy

        numpy_version = str(numpy.__version__)
    except Exception as exc:
        emit({"type": "warning", "message": f"[learn kernel] numpy is not available: {exc}"})
    emit({
        "type": "ready",
        "pyodide": f"cpython-{sys.version.split()[0]}",
        "numpy": numpy_version,
        "ms": int((time.perf_counter() - started) * 1000),
    })


def namespace(name: str) -> dict:
    existing = namespaces.get(name)
    if existing is None:
        existing = fresh_namespace()
        namespaces[name] = existing
    return existing


def with_captured(exec_id: str):
    previous_out, previous_err = sys.stdout, sys.stderr
    sys.stdout = _Capture("stdout", exec_id)
    sys.stderr = _Capture("stderr", exec_id)
    return previous_out, previous_err


def restore_stdio(previous) -> None:
    sys.stdout.flush()
    sys.stderr.flush()
    sys.stdout, sys.stderr = previous


def handle_exec(message: dict) -> None:
    global current_id
    exec_id = str(message.get("id") or "")
    current_id = exec_id
    started = time.perf_counter()
    previous = with_captured(exec_id)
    try:
        outcome = run_cell(namespace(str(message.get("ns") or "")), str(message.get("code") or ""))
        if outcome.get("ok"):
            if outcome.get("has_result"):
                result = {"type": "result", "id": exec_id, "repr": str(outcome.get("repr"))}
                if outcome.get("tensor") is not None:
                    result["tensor"] = outcome["tensor"]
                emit(result)
        else:
            emit({
                "type": "error",
                "id": exec_id,
                "ename": str(outcome.get("ename")),
                "evalue": str(outcome.get("evalue")),
                "traceback": outcome.get("traceback") or [],
            })
    except Exception as exc:
        emit({"type": "error", "id": exec_id, "ename": "KernelError", "evalue": str(exc), "traceback": []})
    finally:
        restore_stdio(previous)
        current_id = ""
        emit({"type": "done", "id": exec_id, "ms": int((time.perf_counter() - started) * 1000)})


def handle_test(message: dict) -> None:
    exec_id = str(message.get("id") or "")
    started = time.perf_counter()
    # Learner stdout stays off the protocol stream. A printed test-result line
    # would otherwise be graded, and a write without a newline would glue onto
    # the real result so the check never settles.
    previous = with_captured(exec_id)
    try:
        outcome = run_test(namespace(str(message.get("ns") or "")), str(message.get("code") or ""), str(message.get("tests") or ""))
        payload = {
            "type": "test-result",
            "id": exec_id,
            "passed": bool(outcome.get("passed")),
            "ms": int((time.perf_counter() - started) * 1000),
        }
        if outcome.get("message") is not None:
            payload["message"] = str(outcome["message"])
        if outcome.get("error") is not None:
            payload["error"] = outcome["error"]
        emit(payload)
    except Exception as exc:
        emit({"type": "test-result", "id": exec_id, "passed": False, "message": str(exc), "ms": 0})
    finally:
        restore_stdio(previous)


def handle_trace(message: dict) -> None:
    global current_id
    exec_id = str(message.get("id") or "")
    current_id = exec_id
    previous = with_captured(exec_id)
    try:
        outcome = run_trace(namespace(str(message.get("ns") or "")), str(message.get("code") or ""), int(message.get("maxSteps") or 0))
        error = outcome.get("error")
        if error:
            emit({"type": "error", "id": exec_id, "ename": str(error.get("ename")), "evalue": str(error.get("evalue")), "traceback": error.get("traceback") or []})
        emit({
            "type": "trace-result",
            "id": exec_id,
            "steps": outcome.get("steps") or [],
            "before": outcome.get("before") or {},
            "truncated": bool(outcome.get("truncated")),
        })
    except Exception as exc:
        emit({"type": "error", "id": exec_id, "ename": "KernelError", "evalue": str(exc), "traceback": []})
        emit({"type": "trace-result", "id": exec_id, "steps": [], "truncated": False})
    finally:
        restore_stdio(previous)
        current_id = ""


def handle_reset(message: dict) -> None:
    name = str(message.get("ns") or "")
    namespaces.pop(name, None)
    emit({"type": "reset-done", "ns": name})


def dispatch(message: dict) -> None:
    kind = message.get("type")
    if kind == "init":
        ready()
    elif kind == "exec":
        handle_exec(message)
    elif kind == "test":
        handle_test(message)
    elif kind == "trace":
        handle_trace(message)
    elif kind == "reset":
        handle_reset(message)


def main() -> None:
    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        try:
            message = json.loads(text)
        except json.JSONDecodeError as exc:
            emit({"type": "warning", "message": f"[learn kernel] ignored a malformed request: {exc}"})
            continue
        if not isinstance(message, dict):
            continue
        try:
            dispatch(message)
        except Exception:
            emit({"type": "fatal", "message": traceback.format_exc()})
            return


if __name__ == "__main__":
    main()
