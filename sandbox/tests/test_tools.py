"""The Python side of the shared tool manifest (shared/contracts/sandbox-agent-tools.json).

The broker sends the manifest's tools in the task spec; the sidecar turns
bridge tools into bridge calls and runs sidecar tools (run_python) itself.
"""
import base64
import importlib.util
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from poutine_sandbox_agent.protocol import expand_tool_definitions
from poutine_sandbox_agent.tools import SIDECAR_TOOLS, attach_file_in, run_python_in

LIMITS_PATH = Path(__file__).resolve().parents[2] / "shared" / "contracts" / "limits.json"
MAX_SOURCE_BYTES = json.loads(LIMITS_PATH.read_text(encoding="utf-8"))["maxSourceBytes"]
MANIFEST_PATH = Path(__file__).resolve().parents[2] / "shared" / "contracts" / "sandbox-agent-tools.json"
MANIFEST = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
TOOLS = expand_tool_definitions(MANIFEST["tools"], MANIFEST.get("$defs"))
HAS_PYDANTIC_AI = importlib.util.find_spec("pydantic_ai") is not None


def test_every_sidecar_tool_in_the_manifest_is_implemented_here():
    sidecar = {tool["name"] for tool in MANIFEST["tools"] if tool["runsIn"] == "sidecar"}
    assert sidecar == set(SIDECAR_TOOLS)


@pytest.mark.skipif(not HAS_PYDANTIC_AI, reason="pydantic-ai not installed")
def test_model_visible_tools_are_exactly_the_manifest_tools(tmp_path):
    from poutine_sandbox_agent.agent import build_tools

    class NoBridge:
        def request(self, method, params):
            raise AssertionError("not called")

    tools = build_tools(NoBridge(), TOOLS, tmp_path, MAX_SOURCE_BYTES)
    assert [tool.name for tool in tools] == [tool["name"] for tool in TOOLS]
    by_name = {tool.name: tool for tool in tools}
    assert by_name["search_vault"].function_schema.json_schema["required"] == ["query"]
    status = by_name["query_tasks"].function_schema.json_schema["properties"]["status"]
    assert "notDone" in status["enum"]
    assert "$include" not in by_name["query_tasks"].function_schema.json_schema["properties"]


@pytest.mark.skipif(not HAS_PYDANTIC_AI, reason="pydantic-ai not installed")
def test_unknown_sidecar_tools_are_refused(tmp_path):
    from poutine_sandbox_agent.agent import build_tools
    from poutine_sandbox_agent.protocol import BridgeError

    with pytest.raises(BridgeError):
        build_tools(object(), [{"name": "rm_rf", "runsIn": "sidecar", "description": "x", "inputSchema": {"type": "object"}}], tmp_path, MAX_SOURCE_BYTES)


def test_run_python_returns_output_and_the_files_it_wrote(tmp_path):
    result = run_python_in(tmp_path, "import pathlib\nprint('hi')\npathlib.Path('out.csv').write_bytes(b'a,b\\n1,2\\n')\n")
    assert result["exitCode"] == 0
    assert result["stdout"].strip() == "hi"
    assert result["files"] == [{"path": "out.csv", "bytes": 8}]
    # State persists across calls in the same run (same working directory).
    again = run_python_in(tmp_path, "print(open('out.csv').read().splitlines()[1])")
    assert again["stdout"].strip() == "1,2"
    assert again["files"] == []


def test_run_python_reports_errors_and_timeouts(tmp_path):
    failed = run_python_in(tmp_path, "raise SystemExit('boom')")
    assert failed["exitCode"] == 1 and "boom" in failed["stderr"]
    slow = run_python_in(tmp_path, "import time; time.sleep(5)", timeout_seconds=1)
    assert slow["timedOut"] is True and slow["exitCode"] is None


def test_run_python_output_is_truncated(tmp_path):
    result = run_python_in(tmp_path, "print('x' * 100000)")
    assert len(result["stdout"]) < 30000 and result["stdout"].endswith("[truncated]")


# The process rules every system shares (shared/contracts/sandbox-containment/rules.json).
_CONTAINMENT = json.loads((Path(__file__).resolve().parents[2] / "shared" / "contracts" / "sandbox-containment" / "rules.json").read_text(encoding="utf-8"))
_PLATFORM = "win32" if sys.platform == "win32" else "darwin" if sys.platform == "darwin" else "linux"
_RULES_HERE = {rule["id"]: rule[_PLATFORM] for rule in _CONTAINMENT["processRules"]}
_END_ALL = _RULES_HERE["ends-what-it-started"]
# These scripts use POSIX process calls. A system where the rule is a gap skips them with the recorded reason.
shared_process_rule = pytest.mark.skipif(_END_ALL != "enforced", reason=str(_END_ALL))


def test_every_shared_process_rule_names_tests_that_exist():
    named = {name for rule in _CONTAINMENT["processRules"] for name in rule["pytest"]}
    assert named and all(callable(getattr(sys.modules[__name__], name, None)) for name in named), named


def _process_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    result = subprocess.run(["ps", "-p", str(pid), "-o", "stat="], check=False, capture_output=True, text=True)
    stat = result.stdout.strip()
    return result.returncode == 0 and stat != "" and not stat.startswith("Z")


@shared_process_rule
def test_run_python_timeout_kills_the_spawned_sleeper_and_truncates_stdout(tmp_path):
    # The sleeper stays in the script's process group (no new session). A timeout must killpg, not only the direct child.
    code = """\
import pathlib
import subprocess
import sys
import time

subprocess.Popen(
    [
        sys.executable,
        "-c",
        "import os, time, pathlib; pathlib.Path('sleeper.pid').write_text(str(os.getpid())); time.sleep(120)",
    ],
    start_new_session=False,
)
deadline = time.time() + 20
while not pathlib.Path("sleeper.pid").exists():
    if time.time() > deadline:
        raise SystemExit("sleeper did not start")
    time.sleep(0.02)
print("x" * 100000, flush=True)
time.sleep(120)
"""
    pid_path = tmp_path / "sleeper.pid"
    try:
        result = run_python_in(tmp_path, code, timeout_seconds=5)
        assert result["timedOut"] is True and result["exitCode"] is None
        assert pid_path.exists(), result
        pid = int(pid_path.read_text())
        deadline = time.time() + 2
        while time.time() < deadline and _process_alive(pid):
            time.sleep(0.05)
        assert not _process_alive(pid)
        assert result["stdout"].endswith("[truncated]")
        assert len(result["stdout"]) < 30_000
    finally:
        if pid_path.exists():
            try:
                os.kill(int(pid_path.read_text()), signal.SIGKILL)
            except (ProcessLookupError, ValueError):
                pass


@shared_process_rule
def test_run_python_kills_group_and_session_sleepers_after_a_clean_exit(tmp_path):
    code = """\
import pathlib
import subprocess
import sys
import time

subprocess.Popen(
    [sys.executable, "-c", "import os, time, pathlib; pathlib.Path('group.pid').write_text(str(os.getpid())); time.sleep(30)"],
    start_new_session=False,
)
subprocess.Popen(
    [sys.executable, "-c", "import os, time, pathlib; pathlib.Path('session.pid').write_text(str(os.getpid())); time.sleep(30)"],
    start_new_session=True,
)
deadline = time.time() + 10
while time.time() < deadline:
    if pathlib.Path("group.pid").exists() and pathlib.Path("session.pid").exists():
        break
    time.sleep(0.02)
else:
    raise SystemExit("sleepers did not start")
time.sleep(0.4)
"""
    group_path = tmp_path / "group.pid"
    session_path = tmp_path / "session.pid"
    try:
        result = run_python_in(tmp_path, code, timeout_seconds=20)
        assert result["exitCode"] == 0, result
        group_pid = int(group_path.read_text())
        session_pid = int(session_path.read_text())
        deadline = time.time() + 2
        while time.time() < deadline and (_process_alive(group_pid) or _process_alive(session_pid)):
            time.sleep(0.05)
        assert not _process_alive(group_pid)
        assert not _process_alive(session_pid)
    finally:
        for path in (group_path, session_path):
            if not path.exists():
                continue
            try:
                os.kill(int(path.read_text()), signal.SIGKILL)
            except (ProcessLookupError, ValueError):
                pass


@shared_process_rule
def test_run_python_kills_a_setsid_grandchild_and_leaves_an_unrelated_process(tmp_path):
    # Real processes: the grandchild double-forks, calls setsid, and its parent
    # exits before a poll could see it. An unrelated session must stay alive.
    unrelated = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(300)"],
        start_new_session=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    code = """\
import os
import pathlib
import time

pid = os.fork()
if pid == 0:
    os.setsid()
    grand = os.fork()
    if grand == 0:
        pathlib.Path("grand.pid").write_text(str(os.getpid()))
        time.sleep(300)
        os._exit(0)
    os._exit(0)
os.waitpid(pid, 0)
"""
    grand_path = tmp_path / "grand.pid"
    try:
        started = time.time()
        result = run_python_in(tmp_path, code, timeout_seconds=20)
        # Waiting for the escaped process to end by itself is not killing it.
        assert time.time() - started < 15, result
        assert result["exitCode"] == 0, result
        assert grand_path.exists(), result
        grand_pid = int(grand_path.read_text())
        deadline = time.time() + 2
        while time.time() < deadline and _process_alive(grand_pid):
            time.sleep(0.05)
        assert not _process_alive(grand_pid)
        assert _process_alive(unrelated.pid)
    finally:
        if unrelated.poll() is None:
            try:
                os.kill(unrelated.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        unrelated.wait(timeout=5)
        if grand_path.exists():
            try:
                os.kill(int(grand_path.read_text()), signal.SIGKILL)
            except (ProcessLookupError, ValueError):
                pass


def test_run_python_does_not_hand_agent_code_the_bridge(tmp_path, monkeypatch):
    monkeypatch.setenv("POUTINE_BRIDGE_TOKEN", "secret-token")
    monkeypatch.setenv("POUTINE_BRIDGE_FD", "3")
    result = run_python_in(tmp_path, "import os; print(sorted(k for k in os.environ if k.startswith('POUTINE_BRIDGE')))")
    assert result["stdout"].strip() == "[]"
    assert os.environ["POUTINE_BRIDGE_TOKEN"] == "secret-token"
    assert sys.executable


@pytest.mark.skipif(not HAS_PYDANTIC_AI, reason="pydantic-ai not installed")
def test_tool_retries_stay_paired_with_their_tool_call():
    from pydantic_ai.messages import ModelRequest, RetryPromptPart

    from poutine_sandbox_agent.agent import messages_to_wire

    wire = messages_to_wire([ModelRequest(parts=[RetryPromptPart(content="bad args", tool_name="read_object", tool_call_id="c9")])])
    assert wire[0]["role"] == "tool" and wire[0]["toolCallId"] == "c9" and "bad args" in wire[0]["content"]


class RecordingBridge:
    def __init__(self, result=None, error=None):
        self.calls = []
        self._result = result if result is not None else {"id": "source_x", "path": "assets/sources/source_x/chart.png"}
        self._error = error

    def request(self, method, params):
        self.calls.append((method, params))
        if self._error:
            raise self._error
        return self._result


def test_attach_file_sends_the_scratch_file_bytes_to_the_app(tmp_path):
    (tmp_path / "plots").mkdir()
    (tmp_path / "plots" / "chart.png").write_bytes(b"\x89PNG\r\n\x1a\nbytes")
    bridge = RecordingBridge()
    result = attach_file_in(tmp_path, bridge, "plots/chart.png", title="Weekly chart", taskId="task_1", max_source_bytes=MAX_SOURCE_BYTES)
    assert result == {"id": "source_x", "path": "assets/sources/source_x/chart.png"}
    method, params = bridge.calls[0]
    assert method == "store_source"
    assert params["fileName"] == "chart.png"
    assert base64.b64decode(params["dataBase64"]) == b"\x89PNG\r\n\x1a\nbytes"
    assert params["title"] == "Weekly chart" and params["taskId"] == "task_1" and "projectId" not in params


def test_attach_file_only_reads_files_inside_the_working_directory(tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    (tmp_path / "secret.txt").write_text("outside")
    (work / "link.txt").symlink_to(tmp_path / "secret.txt")
    bridge = RecordingBridge()
    for path in ["../secret.txt", str(tmp_path / "secret.txt"), "link.txt", "missing.csv", "."]:
        assert "error" in attach_file_in(work, bridge, path, max_source_bytes=MAX_SOURCE_BYTES), path
    assert bridge.calls == []


def test_attach_file_refuses_files_over_the_limit_without_reading_them(tmp_path):
    big = tmp_path / "big.bin"
    with big.open("wb") as handle:
        handle.truncate(MAX_SOURCE_BYTES + 1)
    bridge = RecordingBridge()
    assert "error" in attach_file_in(tmp_path, bridge, "big.bin", max_source_bytes=MAX_SOURCE_BYTES)
    assert bridge.calls == []


def test_attach_file_reports_app_rejections_as_tool_errors(tmp_path):
    from poutine_sandbox_agent.protocol import BridgeError

    (tmp_path / "a.csv").write_text("a,b\n")
    result = attach_file_in(tmp_path, RecordingBridge(error=BridgeError("quota exceeded", code="quota")), "a.csv", max_source_bytes=MAX_SOURCE_BYTES)
    assert result == {"error": "quota exceeded", "code": "quota"}


@shared_process_rule
def test_run_python_timeout_kills_a_setsid_grandchild(tmp_path):
    # The script is still running when its time is up: the escaped process is below the run, not in its group.
    code = """\
import os, pathlib, time
if os.fork() == 0:
    os.setsid()
    if os.fork() == 0:
        pathlib.Path("grand.pid").write_text(str(os.getpid()))
        time.sleep(300)
    os._exit(0)
time.sleep(300)
"""
    started = time.time()
    result = run_python_in(tmp_path, code, timeout_seconds=3)
    assert result["timedOut"], result
    assert time.time() - started < 15, result
    grand_pid = int((tmp_path / "grand.pid").read_text())
    deadline = time.time() + 2
    while time.time() < deadline and _process_alive(grand_pid):
        time.sleep(0.05)
    assert not _process_alive(grand_pid)


def test_run_python_reports_the_scripts_exit_code(tmp_path):
    assert run_python_in(tmp_path, "raise SystemExit(7)")["exitCode"] == 7
