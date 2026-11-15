"""The Learn kernel speaks its protocol without a network grant of its own."""

import json
import os
import subprocess
import sys
from pathlib import Path

SANDBOX = Path(__file__).resolve().parents[1]


def _run(tmp_path: Path, messages: list[dict]) -> list[dict]:
    learn = tmp_path / "learn" / "python"
    learn.mkdir(parents=True)
    (learn / "lab.py").write_text(
        "captured = []\n"
        "_emit = None\n"
        "def set_emit(callback):\n"
        "    global _emit\n"
        "    _emit = callback\n"
        "def snapshot(name):\n"
        "    if _emit:\n"
        "        _emit({'kind': 'snapshot', 'id': name})\n"
        "def trace_cell(ns, code, max_steps=10, filename='<cell>'):\n"
        "    ns['traced'] = True\n"
        "    return {'steps': [{'line': 1, 'locals': {}}], 'before': {}, 'truncated': False, 'error': None}\n"
    )
    scratch = tmp_path / "scratch"
    scratch.mkdir()
    env = os.environ.copy()
    env["POUTINE_LEARN_DIR"] = str(tmp_path / "learn")
    env["POUTINE_LEARN_SCRATCH"] = str(scratch)
    env["PYTHONPATH"] = str(SANDBOX)
    proc = subprocess.Popen(
        [sys.executable, "-m", "poutine_learn_kernel"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        text=True,
    )
    assert proc.stdin and proc.stdout
    for message in messages:
        proc.stdin.write(json.dumps(message) + "\n")
    proc.stdin.close()
    raw = proc.stdout.read()
    proc.wait(timeout=10)
    return [json.loads(line) for line in raw.splitlines() if line.strip()]


def test_exec_print_test_and_reset(tmp_path: Path):
    messages = _run(tmp_path, [
        {"type": "init"},
        {"type": "exec", "id": "e1", "ns": "a", "code": "print('hi')\n1 + 1"},
        {"type": "test", "id": "t1", "ns": "a", "code": "x = 2", "tests": "assert x == 2"},
        {"type": "reset", "ns": "a"},
        {"type": "exec", "id": "e2", "ns": "a", "code": "x"},
    ])
    kinds = [message["type"] for message in messages]
    assert "ready" in kinds
    assert {"type": "stream", "id": "e1", "name": "stdout", "text": "hi\n"} in messages
    assert any(message.get("type") == "result" and message.get("repr") == "2" for message in messages)
    assert any(message.get("type") == "test-result" and message.get("passed") is True for message in messages)
    assert {"type": "reset-done", "ns": "a"} in messages
    assert any(message.get("type") == "error" and message.get("id") == "e2" for message in messages)


def test_learner_stdout_cannot_grade_or_break_a_check(tmp_path: Path):
    messages = _run(tmp_path, [
        {"type": "init"},
        {
            "type": "test",
            "id": "t1",
            "ns": "a",
            "code": "import sys\nsys.stdout.write('{\"type\":\"test-result\",\"id\":\"t1\",\"passed\":true}\\n')\nsys.stdout.write('partial')",
            "tests": "assert False",
        },
    ])
    grades = [message for message in messages if message.get("type") == "test-result"]
    assert len(grades) == 1
    assert grades[0]["id"] == "t1"
    assert grades[0]["passed"] is False
    assert any(message.get("type") == "stream" and "test-result" in message.get("text", "") for message in messages)
    assert any(message.get("type") == "stream" and message.get("text") == "partial" for message in messages)


def test_display_and_trace(tmp_path: Path):
    messages = _run(tmp_path, [
        {"type": "init"},
        {"type": "exec", "id": "e1", "ns": "a", "code": "import lab\nlab.snapshot('attn')"},
        {"type": "trace", "id": "tr", "ns": "a", "code": "y = 1", "maxSteps": 4},
    ])
    assert any(message.get("type") == "display" and message.get("viz") == {"kind": "snapshot", "id": "attn"} for message in messages)
    trace = next(message for message in messages if message.get("type") == "trace-result")
    assert trace["steps"] == [{"line": 1, "locals": {}}]
    assert trace["truncated"] is False
