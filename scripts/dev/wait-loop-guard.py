#!/usr/bin/env python3
"""Start the PreToolUse guard on any OS.

.claude/settings.json runs this as `python3 scripts/dev/wait-loop-guard.py`.
That one command is valid in sh and in Windows PowerShell 5.1. The old entry
was a bash one-liner (`[ -x ]`, `||`, Homebrew paths). PowerShell stopped at
the first quote and the guard never ran.

The guard inherits stdin and stdout, and this process exits with the guard's
code. `os.execv` on Windows returns 0 and drops the guard's code, so the guard
is a subprocess. A missing guard or a missing node exits 2: the hook fails
closed. Node is the pinned install when it is present
(${POUTINE_NODE_HOME:-~/.local/share/poutine-node}/<version>), then Homebrew
on macOS, then `node` on PATH. Nothing is downloaded.
"""
import os
import shutil
import subprocess
import sys

_GUARD = os.path.join('scripts', 'dev', 'wait-loop-guard.mjs')


def fail(message):
    print(message, file=sys.stderr)
    raise SystemExit(2)


def project_dir(env):
    named = env.get('CLAUDE_PROJECT_DIR')
    if named:
        return named
    return os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))


def read_version(project):
    path = os.path.join(project, '.node-version')
    try:
        with open(path, encoding='utf-8') as handle:
            version = handle.read().strip(' \t\r\n')
    except OSError:
        return None
    parts = version.split('.')
    if len(parts) != 3 or not all(part.isdigit() for part in parts):
        return None
    return version


def node_home(env):
    return env.get('POUTINE_NODE_HOME') or os.path.join(os.path.expanduser('~'), '.local', 'share', 'poutine-node')


def launch_prefixes(path):
    """How to run `path`. A Windows test stand-in is a Python file, not an exe."""
    if not os.path.isfile(path):
        return
    yield [path]
    if os.name == 'nt':
        yield [sys.executable, path]


def node_version(prefix):
    try:
        result = subprocess.run(prefix + ['-v'], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if result.returncode != 0:
        return None
    return (result.stdout or '').strip() or None


def runnable(path, want):
    for prefix in launch_prefixes(path):
        got = node_version(prefix)
        if got is not None and (want is None or got == want):
            return prefix
    return None


def pinned_node(project, env):
    version = read_version(project)
    if not version:
        return None
    root = os.path.join(node_home(env), version)
    # Unix installs bin/node. The Windows zip unpacks node.exe at the version root.
    candidates = [
        os.path.join(root, 'bin', 'node'),
        os.path.join(root, 'bin', 'node.exe'),
        os.path.join(root, 'node.exe'),
    ]
    want = f'v{version}'
    for path in candidates:
        prefix = runnable(path, want)
        if prefix:
            return prefix
    return None


def homebrew_nodes():
    if sys.platform != 'darwin':
        return []
    found = []
    homebrew = '/opt/homebrew/bin/node'
    if os.path.isfile(homebrew):
        found.append(homebrew)
    cellar = '/opt/homebrew/Cellar/node'
    try:
        names = sorted(os.listdir(cellar))
    except OSError:
        names = []
    if names:
        found.append(os.path.join(cellar, names[-1], 'bin', 'node'))
    return found


def choose_node(project, env):
    pinned = pinned_node(project, env)
    if pinned:
        return pinned
    for path in homebrew_nodes():
        prefix = runnable(path, None)
        if prefix:
            return prefix
    which = shutil.which('node')
    if which:
        return runnable(which, None)
    return None


def main(env=None):
    env = os.environ if env is None else env
    project = project_dir(env)
    guard = os.path.join(project, _GUARD)
    if not os.path.isfile(guard):
        fail(f'pre-tool-hook: no guard at {guard}')
    prefix = choose_node(project, env)
    if not prefix:
        fail('pre-tool-hook: node is not installed')
    argv = prefix + [guard]
    try:
        result = subprocess.run(argv)
    except OSError as error:
        fail(f'pre-tool-hook: could not run {argv[0]}: {error}')
    raise SystemExit(result.returncode if result.returncode is not None else 2)


if __name__ == '__main__':
    main()
