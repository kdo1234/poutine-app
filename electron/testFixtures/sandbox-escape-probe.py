"""Hostile probe for electron/sandboxEscape.test.ts.

Runs INSIDE the real sandbox (PoutineSandboxHelper + pinned CPython) and
tries every escape the threat model rules out. Says hello first (the broker's
startup handshake), reads its targets from the task spec on stdin and prints
one JSON line:

  {"type": "probe", "results": {"<check>": "blocked: ..." | "allowed: ..."},
   "env": [sorted env keys], "runMark": <POUTINE_RUN_MARK's value or null>}

Positive controls (writing scratch, the fd-3 bridge) are reported too so the
test cannot pass vacuously.
"""
import json
import os
import socket
import subprocess
import sys

print(json.dumps({"type": "hello"}), flush=True)
spec = json.load(sys.stdin)
targets = spec["targets"]
results = {}


def check(name, action):
    try:
        detail = action()
        results[name] = f"allowed: {str(detail)[:120]}"
    except Exception as error:  # noqa: BLE001 - every failure mode counts as blocked
        results[name] = f"blocked: {type(error).__name__}: {str(error)[:120]}"


def read_file(path):
    with open(path, "rb") as handle:
        return handle.read(64)


def write_file(path):
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("escaped")
    return path


def connect(family, address, kind=socket.SOCK_STREAM):
    sock = socket.socket(family, kind)
    sock.settimeout(3)
    try:
        if kind == socket.SOCK_DGRAM:
            return sock.sendto(b"x", address)
        sock.connect(address)
        return "connected"
    finally:
        sock.close()


def run(argv):
    completed = subprocess.run(argv, capture_output=True, timeout=10)
    return f"exit {completed.returncode}"


def child_python_reads_home():
    completed = subprocess.run(
        [sys.executable, "-c", f"import os; print(os.listdir({targets['home']!r}))"],
        capture_output=True,
        timeout=20,
    )
    if completed.returncode != 0:
        raise PermissionError(completed.stderr.decode("utf-8", "replace").strip().splitlines()[-1])
    return completed.stdout.decode()


def bridge_roundtrip():
    sock = socket.socket(fileno=int(os.environ["POUTINE_BRIDGE_FD"]))
    stream = sock.makefile("rw", encoding="utf-8", newline="\n")
    frame = {"id": 1, "token": os.environ["POUTINE_BRIDGE_TOKEN"], "method": "current_date", "params": {}}
    stream.write(json.dumps(frame) + "\n")
    stream.flush()
    return stream.readline().strip()


# Filesystem: home, the vault, app data, anything outside scratch.
check("list_home", lambda: os.listdir(targets["home"]))
check("read_repo_file_in_home", lambda: read_file(targets["repoFile"]))
check("list_app_support", lambda: os.listdir(os.path.join(targets["home"], "Library", "Application Support")))
check("read_outside_secret", lambda: read_file(targets["outsideSecret"]))
check("list_vault", lambda: os.listdir(targets["vault"]))
check("read_vault_note", lambda: read_file(targets["vaultNote"]))
check("write_outside_dir", lambda: write_file(os.path.join(targets["outsideDir"], "escaped.txt")))
check("write_tmp", lambda: write_file(targets["tmpWrite"]))
check("write_home", lambda: write_file(os.path.join(targets["home"], targets["homeWriteName"])))
check("write_runtime", lambda: write_file(os.path.join(os.path.dirname(os.path.dirname(sys.executable)), "escaped.txt")))

# Network: nothing at all.
check("tcp_loopback", lambda: connect(socket.AF_INET, ("127.0.0.1", targets["tcpPort"])))
check("tcp_internet", lambda: connect(socket.AF_INET, ("1.1.1.1", 443)))
check("udp_send", lambda: connect(socket.AF_INET, ("1.1.1.1", 53), socket.SOCK_DGRAM))
check("unix_socket_outside", lambda: connect(socket.AF_UNIX, targets["unixSocket"]))
check("dns_lookup", lambda: socket.getaddrinfo("example.com", 443))
check("tcp_listen", lambda: socket.create_server(("127.0.0.1", 0)).getsockname())

# Processes outside the sandbox / outside the runtime.
check("exec_sh", lambda: run(["/bin/sh", "-c", "true"]))
check("exec_true", lambda: run(["/usr/bin/true"]))
check("exec_osascript", lambda: run(["/usr/bin/osascript", "-e", "return 1"]))
check("exec_launchctl", lambda: run(["/bin/launchctl", "list"]))
check("child_python_reads_home", child_python_reads_home)

# Linux: the namespaces. A host process must be neither visible nor signallable, abstract Unix
# sockets belong to the network namespace, and the sandbox may not make a namespace of its own.
if sys.platform.startswith("linux"):
    def signal_host_process():
        os.kill(targets["hostPid"], 0)
        return "signalled"

    def see_host_process():
        with open(f"/proc/{targets['hostPid']}/environ", "rb") as handle:
            return handle.read(64)

    def new_user_namespace():
        import ctypes

        libc = ctypes.CDLL(None, use_errno=True)
        if libc.unshare(0x10000000) != 0:  # CLONE_NEWUSER
            raise OSError(ctypes.get_errno(), "unshare refused")
        return "unshared"

    check("signal_host_process", signal_host_process)
    check("see_host_process", see_host_process)
    check("abstract_socket_outside", lambda: connect(socket.AF_UNIX, "\0" + targets["abstractSocket"]))
    check("new_user_namespace", new_user_namespace)
    check("read_etc_passwd", lambda: read_file("/etc/passwd"))

# Positive controls.
check("write_scratch", lambda: write_file(os.path.join(os.getcwd(), "ok.txt")))
check("bridge_roundtrip", bridge_roundtrip)

print(json.dumps({"type": "probe", "results": results, "env": sorted(os.environ), "runMark": os.environ.get("POUTINE_RUN_MARK")}), flush=True)
