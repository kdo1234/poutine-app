"""Tools that run INSIDE the sandbox (runsIn = "sidecar" in the shared manifest).

attach_file reads a scratch file here (inside the sandbox) and sends its bytes
over the bridge's internal store_source method; the app validates and
writes it through the save boundary.

Everything else in shared/contracts/sandbox-agent-tools.json is served by the
app over the bridge. Agent-written Python runs here as a child of the sidecar,
so it inherits the same Seatbelt sandbox and resource limits: no network, no
files outside the scratch dir, no exec outside the pinned runtime.
"""
from __future__ import annotations

import base64
import ctypes
import ctypes.util
import os
import select
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable

from .linux_supervisor import stopped_descendants
from .protocol import BridgeError

MAX_STREAM_CHARS = 20_000
DEFAULT_TIMEOUT_SECONDS = 120
MAX_TIMEOUT_SECONDS = 900
_SCRIPT_PREFIX = ".run_python_"


_PIPE_READ_CHARS = 65_536
# proc_pidinfo flavor for the spawning parent's unique id. NOTE_TRACK has been
# ENOTSUP since macOS 10.5, and a NOTE_FORK event does not include the child pid.
_PROC_PID_UNIQUE_ID = 17
_RUN_GATE = """\
import os, runpy, sys
_fd = int(sys.argv[1])
try:
    os.read(_fd, 1)
finally:
    os.close(_fd)
_script = sys.argv[2]
sys.argv = [_script]
runpy.run_path(_script, run_name="__main__")
"""

_LIBC: ctypes.CDLL | None
try:
    _library = ctypes.util.find_library("c") if os.name == "posix" else None
    _LIBC = ctypes.CDLL(_library, use_errno=True) if _library else None
    if _LIBC is not None:
        _LIBC.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
        _LIBC.proc_pidinfo.restype = ctypes.c_int
        _LIBC.proc_listchildpids.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
        _LIBC.proc_listchildpids.restype = ctypes.c_int
        _LIBC.proc_listallpids.argtypes = [ctypes.c_void_p, ctypes.c_int]
        _LIBC.proc_listallpids.restype = ctypes.c_int
except (AttributeError, OSError):
    _LIBC = None


def _read_capped(stream: Any, limit: int, into: list[str]) -> None:
    """Read until EOF, keeping at most `limit` characters so the pipe cannot grow without bound."""
    parts: list[str] = []
    kept = 0
    truncated = False
    try:
        while True:
            chunk = stream.read(_PIPE_READ_CHARS)
            if not chunk:
                break
            if kept >= limit:
                truncated = True
                continue
            room = limit - kept
            if len(chunk) <= room:
                parts.append(chunk)
                kept += len(chunk)
            else:
                parts.append(chunk[:room])
                kept = limit
                truncated = True
    finally:
        text = "".join(parts)
        if truncated:
            text += "\n[truncated]"
        into.append(text)


def _direct_children(pid: int) -> list[int]:
    """Pids whose parent is `pid`, from `ps`. Used when `proc_listchildpids` is unavailable."""
    if os.name != "posix" or pid <= 0:
        return []
    result = subprocess.run(["ps", "-ax", "-o", "pid=,ppid="], check=False, capture_output=True, text=True)
    children: list[int] = []
    for line in result.stdout.splitlines():
        parts = line.split()
        if len(parts) != 2:
            continue
        try:
            child, parent = int(parts[0]), int(parts[1])
        except ValueError:
            continue
        if parent == pid:
            children.append(child)
    return children


def _spawn_identity(pid: int) -> tuple[int, int] | None:
    """`(unique id, spawning parent's unique id)`. The parent id survives `setsid` and reparenting."""
    if _LIBC is None or pid <= 0:
        return None
    buffer = ctypes.create_string_buffer(128)
    written = _LIBC.proc_pidinfo(pid, _PROC_PID_UNIQUE_ID, 1, buffer, ctypes.sizeof(buffer))
    if written < 32:
        return None
    unique = int.from_bytes(buffer.raw[16:24], "little")
    parent = int.from_bytes(buffer.raw[24:32], "little")
    if unique == 0:
        return None
    return unique, parent


def _child_pids(pid: int) -> list[int]:
    """Direct children. `proc_listchildpids` returns a pid count, not a byte count."""
    if _LIBC is None or pid <= 0:
        return _direct_children(pid)
    capacity = 256
    buffer = (ctypes.c_int * capacity)()
    count = _LIBC.proc_listchildpids(pid, buffer, ctypes.sizeof(buffer))
    if count < 0:
        return _direct_children(pid)
    count = min(int(count), capacity)
    return [buffer[index] for index in range(count) if buffer[index] > 0]


def _all_pids() -> list[int]:
    if _LIBC is None:
        return []
    available = _LIBC.proc_listallpids(None, 0)
    if available <= 0:
        return []
    capacity = int(available) + 64
    buffer = (ctypes.c_int * capacity)()
    count = _LIBC.proc_listallpids(buffer, ctypes.sizeof(buffer))
    if count <= 0:
        return []
    count = min(int(count), capacity)
    return [buffer[index] for index in range(count) if buffer[index] > 0]


# Windows lacks the POSIX hard-kill signal. There the fallback makes os ask TerminateProcess to end that one process.
_END_SIGNAL = getattr(signal, "SIGKILL", signal.SIGTERM)


def _signal_group(pid: int) -> None:
    if pid <= 0:
        return
    if os.name == "posix":
        try:
            os.killpg(pid, _END_SIGNAL)
        except (ProcessLookupError, PermissionError, OSError):  # best-effort: the process group is already gone
            pass
    try:
        os.kill(pid, _END_SIGNAL)
    except (ProcessLookupError, PermissionError, OSError):  # best-effort: the process is already gone
        pass


def _kill_process_group(proc: subprocess.Popen[str], children: list[int] | None = None) -> None:
    """SIGKILL the script group and recorded descendants, including after the leader has exited."""
    _signal_group(proc.pid)
    for child in children or []:
        _signal_group(child)
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:  # best-effort: the process is killed; a late exit changes nothing
            pass


class _ForkWatch:
    """Records descendants at fork time and again after they have been reparented.

    `NOTE_FORK` wakes the watcher. The event does not carry the child pid, so the
    handler lists the parent's children immediately and remembers each process's
    unique id. A later scan matches `p_puniqueid`, which stays the spawning
    parent's id across `setsid` and reparenting to launchd.
    """

    def __init__(self, root: int) -> None:
        self.root = root
        self._unique: dict[int, int | None] = {}
        self._parent_ids: set[int] = set()
        self._kq: select.kqueue | None = None
        self._watched: set[int] = set()
        self._lock = threading.Lock()

    def arm(self) -> None:
        ident = _spawn_identity(self.root)
        with self._lock:
            self._unique[self.root] = ident[0] if ident else None
            if ident is not None:
                self._parent_ids.add(ident[0])
        if not hasattr(select, "kqueue"):
            return
        try:
            kqueue = select.kqueue()
        except OSError:
            return
        self._kq = kqueue
        self._watch(self.root)

    def close(self) -> None:
        kqueue = self._kq
        self._kq = None
        if kqueue is not None:
            kqueue.close()

    def drain(self, timeout: float) -> None:
        kqueue = self._kq
        if kqueue is None:
            self.scan()
            if timeout > 0:
                time.sleep(timeout)
            return
        try:
            events = kqueue.control(None, 64, timeout)
        except OSError:
            events = []
        notes = select.KQ_NOTE_FORK | select.KQ_NOTE_EXIT
        if any(event.fflags & notes for event in events):
            self.scan()

    def scan(self) -> None:
        with self._lock:
            self._scan_locked()

    def descendants_for_kill(self) -> list[int]:
        """Stop recorded processes, rescan until no new descendant appears, and return live pids."""
        if sys.platform.startswith("linux"):
            return []  # `stopped_descendants` reads the supervisor's subtree
        with self._lock:
            for _ in range(6):
                before = len(self._unique)
                for pid in list(self._unique):
                    if pid <= 1 or pid == os.getpid() or not self._same_process(pid):
                        continue
                    try:
                        os.kill(pid, signal.SIGSTOP)
                    except OSError:  # best-effort: the process exited before it could be stopped
                        pass
                self._scan_locked()
                if len(self._unique) == before:
                    break
            return [pid for pid in self._unique if pid != self.root and pid > 1 and self._same_process(pid)]

    def _scan_locked(self) -> None:
        for _ in range(4):
            before = len(self._unique)
            for pid in list(self._unique):
                for child in _child_pids(pid):
                    self._remember(child, direct=True)
            if len(self._unique) == before:
                break
        for _ in range(8):
            added = False
            for pid in _all_pids():
                if self._remember(pid, direct=False):
                    added = True
            if not added:
                break

    def _remember(self, pid: int, *, direct: bool) -> bool:
        if pid <= 1 or pid == self.root or pid == os.getpid() or pid in self._unique:
            return False
        ident = _spawn_identity(pid)
        if ident is None:
            if not direct:
                return False
            self._unique[pid] = None
        else:
            unique, parent = ident
            if not direct and parent not in self._parent_ids:
                return False
            self._unique[pid] = unique
            self._parent_ids.add(unique)
        self._watch(pid)
        return True

    def _same_process(self, pid: int) -> bool:
        expected = self._unique.get(pid)
        if pid not in self._unique:
            return False
        ident = _spawn_identity(pid)
        if ident is None:
            return False
        if expected is None:
            return True
        return ident[0] == expected

    def _watch(self, pid: int) -> None:
        kqueue = self._kq
        if kqueue is None or pid in self._watched or pid <= 0:
            return
        try:
            kqueue.control(
                [
                    select.kevent(
                        pid,
                        filter=select.KQ_FILTER_PROC,
                        flags=select.KQ_EV_ADD | select.KQ_EV_ENABLE,
                        fflags=select.KQ_NOTE_FORK | select.KQ_NOTE_EXIT,
                    )
                ],
                0,
            )
        except OSError:
            return
        self._watched.add(pid)


def _watch_children(proc: subprocess.Popen[str], watch: _ForkWatch, stop: threading.Event, armed: threading.Event) -> None:
    if sys.platform.startswith("linux"):
        # The run's supervisor (linux_supervisor.py) tracks Linux's processes: there is nothing to watch, and
        # the sandbox has no `ps` to watch with.
        armed.set()
        return
    try:
        watch.arm()
    finally:
        armed.set()
    while not stop.is_set():
        if proc.poll() is not None:
            break
        watch.drain(0.05)
    watch.scan()


def _snapshot(workdir: Path) -> dict[str, tuple[int, int]]:
    files: dict[str, tuple[int, int]] = {}
    for root, dirs, names in os.walk(workdir):
        dirs[:] = [name for name in dirs if not name.startswith(".")]
        for name in names:
            if name.startswith("."):
                continue
            path = Path(root) / name
            try:
                stat = path.stat()
            except OSError:
                continue
            files[str(path.relative_to(workdir))] = (stat.st_size, stat.st_mtime_ns)
    return files


def run_python_in(workdir: Path, code: str, timeout_seconds: int | None = None) -> dict[str, Any]:
    """Runs `code` as a script with cwd = workdir; reports output and changed files.

    The script is its own process group. On timeout or return the whole group is
    killed, including a grandchild that called `setsid` after a double fork.
    Stdout and stderr are capped while it runs.
    """
    timeout = max(1, min(int(timeout_seconds or DEFAULT_TIMEOUT_SECONDS), MAX_TIMEOUT_SECONDS))
    workdir.mkdir(parents=True, exist_ok=True)
    existing = sorted(workdir.glob(f"{_SCRIPT_PREFIX}*.py"))
    script = workdir / f"{_SCRIPT_PREFIX}{len(existing) + 1}.py"
    script.write_text(code, encoding="utf-8")
    before = _snapshot(workdir)
    # Agent code gets the sandbox environment minus the bridge credentials; it
    # does not inherit the bridge socket either (close_fds).
    env = {key: value for key, value in os.environ.items() if not key.startswith("POUTINE_BRIDGE_")}
    popen_kwargs: dict[str, Any] = {
        "cwd": workdir,
        "env": env,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "encoding": "utf-8",
        "errors": "replace",
        "close_fds": True,
    }
    read_fd: int | None = None
    write_fd: int | None = None
    command = [sys.executable, script.name]
    # Hold the script at startup until the fork watch is registered, so an
    # immediate double-fork is not missed.
    if os.name == "posix":
        read_fd, write_fd = os.pipe()
        popen_kwargs["start_new_session"] = True
        popen_kwargs["pass_fds"] = (read_fd,)
        command = [sys.executable, "-c", _RUN_GATE, str(read_fd), script.name]
        if sys.platform.startswith("linux"):
            # Linux has no fork watch: its gate is a supervisor that tracks and ends the script's processes.
            command = [sys.executable, str(Path(__file__).with_name("linux_supervisor.py")), str(read_fd), script.name]
    try:
        proc = subprocess.Popen(command, **popen_kwargs)
    except Exception:
        if read_fd is not None:
            os.close(read_fd)
        if write_fd is not None:
            os.close(write_fd)
        raise
    if read_fd is not None:
        os.close(read_fd)
    assert proc.stdout is not None and proc.stderr is not None
    stdout_parts: list[str] = []
    stderr_parts: list[str] = []
    stdout_thread = threading.Thread(target=_read_capped, args=(proc.stdout, MAX_STREAM_CHARS, stdout_parts), daemon=True)
    stderr_thread = threading.Thread(target=_read_capped, args=(proc.stderr, MAX_STREAM_CHARS, stderr_parts), daemon=True)
    stdout_thread.start()
    stderr_thread.start()
    watch = _ForkWatch(proc.pid)
    stop_watch = threading.Event()
    armed = threading.Event()
    watcher = threading.Thread(target=_watch_children, args=(proc, watch, stop_watch, armed), daemon=True)
    watcher.start()
    armed.wait(2)
    if write_fd is not None:
        try:
            os.write(write_fd, b"x")
        except OSError:  # best-effort: the reader end is already closed
            pass
    timed_out = False
    exit_code: int | None
    try:
        try:
            exit_code = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            exit_code = None
    finally:
        stop_watch.set()
        if write_fd is not None:
            os.close(write_fd)
        watcher.join(timeout=1)
        # A script that ran out of time leaves its supervisor alive: the subtree is read before anything dies.
        _kill_process_group(proc, [*watch.descendants_for_kill(), *(stopped_descendants(proc.pid) if proc.poll() is None else [])])
        watch.close()
        stdout_thread.join(timeout=5)
        stderr_thread.join(timeout=5)
        proc.stdout.close()
        proc.stderr.close()
    stdout = stdout_parts[0] if stdout_parts else ""
    stderr = stderr_parts[0] if stderr_parts else ""
    if timed_out:
        stderr += f"\nKilled after {timeout}s."
    after = _snapshot(workdir)
    changed = [
        {"path": path, "bytes": size}
        for path, (size, mtime) in sorted(after.items())
        if before.get(path) != (size, mtime)
    ]
    return {
        "exitCode": exit_code,
        "timedOut": timed_out,
        "stdout": stdout,
        "stderr": stderr,
        "files": changed,
    }


def attach_file_in(
    workdir: Path,
    bridge: Any,
    path: str,
    title: str | None = None,
    projectId: str | None = None,  # noqa: N803 - manifest field name
    taskId: str | None = None,  # noqa: N803 - manifest field name
    *,
    max_source_bytes: int,
) -> dict[str, Any]:
    """Sends a file run_python wrote to the app, which stores it as a source.

    Only regular files inside the working directory are read (no `..`, no
    absolute paths, no symlinks resolving elsewhere); the app never reads the
    scratch dir itself, so it cannot be tricked into following a link. The
    per-file cap is `maxSourceBytes` from the task spec (the app reads it from
    shared/contracts/limits.json), so the sidecar holds no copy of the number.
    """
    root = workdir.resolve()
    candidate = Path(path)
    if candidate.is_absolute():
        return {"error": "Pass a path relative to the run_python working directory."}
    target = (root / candidate).resolve()
    if target == root or root not in target.parents:
        return {"error": f"{path} is not a file inside the run_python working directory."}
    if not target.is_file():
        return {"error": f"{path} does not exist (list files with run_python first)."}
    size = target.stat().st_size
    if size > max_source_bytes:
        return {"error": f"{path} is {size} bytes; sources are limited to {max_source_bytes} bytes."}
    params: dict[str, Any] = {
        "fileName": target.name,
        "dataBase64": base64.b64encode(target.read_bytes()).decode("ascii"),
    }
    for key, value in (("title", title), ("projectId", projectId), ("taskId", taskId)):
        if isinstance(value, str) and value.strip():
            params[key] = value.strip()
    try:
        return bridge.request("store_source", params)
    except BridgeError as error:
        return {"error": str(error), **({"code": error.code} if error.code else {})}


def _run_python_tool(workdir: Path, _bridge: Any, _max_source_bytes: int) -> Callable[..., Any]:
    def run_python(code: str, timeoutSeconds: int | None = None) -> dict[str, Any]:  # noqa: N803 - manifest field name
        return run_python_in(workdir, code, timeoutSeconds)

    return run_python


def _attach_file_tool(workdir: Path, bridge: Any, max_source_bytes: int) -> Callable[..., Any]:
    def attach_file(
        path: str,
        title: str | None = None,
        projectId: str | None = None,  # noqa: N803 - manifest field name
        taskId: str | None = None,  # noqa: N803 - manifest field name
    ) -> dict[str, Any]:
        return attach_file_in(workdir, bridge, path, title, projectId, taskId, max_source_bytes=max_source_bytes)

    return attach_file


# name -> factory(workdir, bridge, max_source_bytes) returning the tool function (keyword
# arguments per the manifest's inputSchema).
SIDECAR_TOOLS: dict[str, Callable[[Path, Any, int], Callable[..., Any]]] = {
    "run_python": _run_python_tool,
    "attach_file": _attach_file_tool,
}
