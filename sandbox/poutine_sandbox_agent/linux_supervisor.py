"""run_python's processes on Linux, which has no fork watch (tools.py has macOS's).

Run as a program (`linux_supervisor.py <gate fd> <script>`), this is the script's supervisor: as a
child subreaper it becomes the parent of every orphan below it (setsid and a double fork included),
so its own subtree is exactly what the script started. It runs the script in a child and ends that
subtree when the script ends. Imported, it reads the same subtree for a run that is out of time.
It never signals a process outside that subtree.
"""
import os
import runpy
import signal
import sys
from pathlib import Path

_PR_SET_CHILD_SUBREAPER = 36


def _processes() -> dict[int, tuple[int, bytes]]:
    """pid -> (parent pid, state) for every process /proc lists."""
    found: dict[int, tuple[int, bytes]] = {}
    for name in os.listdir("/proc"):
        if name.isdigit():
            try:
                fields = Path("/proc", name, "stat").read_bytes().rsplit(b")", 1)[1].split()
            except OSError:  # the process exited while /proc was read
                continue
            found[int(name)] = (int(fields[1]), fields[0])
    return found


def _send(pid: int, number: int) -> None:
    try:
        os.kill(pid, number)
    except OSError:  # best-effort: the process has already exited
        pass


def stopped_descendants(root: int) -> list[int]:
    """Every live process below `root`, each stopped as it is found so it cannot fork on. `root` is
    the run's supervisor, so an orphan is still below it. Empty off Linux."""
    if not sys.platform.startswith("linux") or root <= 1:
        return []
    found: set[int] = set()
    while True:
        table = _processes()
        below = {root} | found
        grew = True
        while grew:
            added = {pid for pid, (parent, _) in table.items() if parent in below} - below
            below |= added
            grew = bool(added)
        new = below - found - {root, os.getpid()}
        if not new:
            return sorted(found)
        for pid in new:
            _send(pid, signal.SIGSTOP)
        found |= new


def _end_children() -> None:
    """Kills and reaps until this supervisor has no child: killing one moves its children here."""
    while True:
        me = os.getpid()
        for pid, (parent, state) in _processes().items():
            if parent == me and state != b"Z":
                _send(pid, signal.SIGKILL)
        try:
            os.waitpid(-1, 0)
        except ChildProcessError:
            return


def main() -> None:
    gate = int(sys.argv[1])
    try:
        os.read(gate, 1)
    finally:
        os.close(gate)
    import ctypes

    if ctypes.CDLL(None, use_errno=True).prctl(_PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        sys.exit("the sandbox cannot track the processes this script starts")
    script_pid = os.fork()
    if script_pid:
        status = os.waitpid(script_pid, 0)[1]
        _end_children()
        if os.WIFSIGNALED(status):  # end the same way, so the caller reads the same exit
            number = os.WTERMSIG(status)
            if number != signal.SIGKILL:
                signal.signal(number, signal.SIG_DFL)
            _send(os.getpid(), number)
        os._exit(os.waitstatus_to_exitcode(status))
    script = sys.argv[2]
    sys.argv = [script]
    # As `python script.py`: the script's folder, not this module's, comes first on the path.
    sys.path[0] = os.path.dirname(os.path.abspath(script))
    runpy.run_path(script, run_name="__main__")


if __name__ == "__main__":
    main()
