"""testlib.py - shared setup for the scripts/run tests: load a hyphen-named script as a module, build a git repo
and a layout-2 run dir in a temp folder, and run a script as a subprocess with a chosen environment."""
import importlib.machinery
import importlib.util
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
BASE = 'fix/review-findings'
OLD_DATE = '2026-10-20T10:00:00'
GIT_ENV = {'GIT_AUTHOR_DATE': OLD_DATE, 'GIT_COMMITTER_DATE': OLD_DATE, 'GIT_AUTHOR_NAME': 't', 'GIT_AUTHOR_EMAIL': 't@t',
           'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@t', 'GIT_CONFIG_NOSYSTEM': '1'}


import runlib  # noqa: E402

REAL_RUN_DIR = runlib.DEFAULT_RUN_DIR
_Run_init = runlib.Run.__init__


def _guarded_run_init(self, root):
    if os.path.realpath(root) == os.path.realpath(REAL_RUN_DIR):
        raise AssertionError(f'runlib.Run({root}): a test opened the real run dir')
    _Run_init(self, root)


runlib.Run.__init__ = _guarded_run_init


def load_script(name, path=None):
    """a script file (plan-status.py) as a module"""
    mod = name.replace('-', '_').rsplit('.', 1)[0]
    ld = importlib.machinery.SourceFileLoader(mod, path or os.path.join(HERE, name))
    m = importlib.util.module_from_spec(importlib.util.spec_from_loader(mod, ld))
    sys.modules[mod] = m; ld.exec_module(m)
    return m


def git(repo, *args, env=None):
    e = dict(os.environ, **GIT_ENV); e.update(env or {})
    r = subprocess.run(['git', '-C', repo, *args], capture_output=True, text=True, env=e)
    if r.returncode: raise RuntimeError(f'git {" ".join(args)}: {r.stderr}')
    return r.stdout


def make_repo(path, files=None):
    """a repo on BASE with one commit holding files {rel: text}"""
    os.makedirs(path, exist_ok=True)
    git(path, 'init', '-q', '-b', BASE)
    for rel, text in (files or {}).items(): write(os.path.join(path, rel), text)
    git(path, 'add', '-A'); git(path, 'commit', '-q', '--allow-empty', '-m', 'init: fixture')
    return path


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f: f.write(text)


def make_run(root, repo, tools=True):
    """a layout-2 run dir; with tools, <root>/tools is a detached worktree of repo at BASE"""
    write(os.path.join(root, 'LAYOUT'), '2\n')
    if tools: git(repo, 'worktree', 'add', '-q', '--detach', os.path.join(root, 'tools'), BASE)
    return root


def _launch(args):
    """python3 and `/usr/bin/env -i script.py` are how a Mac hook starts these scripts. Windows has neither
    program, so the interpreter running the tests starts the same script. `env -i` also clears the environment."""
    argv = list(args)
    if argv and os.path.basename(argv[0]).lower() in ('python3', 'python', 'python3.exe', 'python.exe'):
        argv[0] = sys.executable
        return argv, None
    if len(argv) >= 3 and os.path.basename(argv[0]) == 'env' and argv[1] == '-i' and argv[2].endswith('.py'):
        return [sys.executable, *argv[2:]], {}
    return argv, None


def run(args, env=None, clean=False, cwd=None):
    """run a command; clean starts from an empty environment (like a hook), env adds to it"""
    argv, forced = _launch(args)
    base = dict(forced) if forced is not None else ({} if clean else dict(os.environ))
    base.pop('POUTINE_RUN_DIR', None) if clean else None
    base.update(env or {})
    # guard: a script under test never defaults to (or is pointed at) the real run dir
    if not clean and not base.get('POUTINE_RUN_DIR'):
        raise AssertionError(f'run({args[:2]}): no POUTINE_RUN_DIR, the script would use the real run dir {REAL_RUN_DIR}')
    if base.get('POUTINE_RUN_DIR') and os.path.realpath(base['POUTINE_RUN_DIR']) == os.path.realpath(REAL_RUN_DIR):
        raise AssertionError(f'run({args[:2]}): POUTINE_RUN_DIR is the real run dir')
    return subprocess.run(argv, capture_output=True, text=True, env=base, cwd=cwd)


def script(name): return os.path.join(HERE, name)
