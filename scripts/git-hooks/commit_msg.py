#!/usr/bin/env python3
"""commit-msg: the commit gate on macOS, Linux and Windows. Runs never edit this file.
Do not bypass with --no-verify.

Tracked source: scripts/git-hooks/commit_msg.py. The installed copy is <main repo>/.git/hooks/commit-msg
(shared by every worktree); the maintainer installs it with scripts/dev/install_commit_hook.py. The copy
runs from .git/hooks, so this file imports nothing from the repo.

Mode (fail closed: anything unexpected means FULL):
  QUICK = `npm run gate:quick -- <staged files>` only when ALL hold: branch fix/review-findings,
          item/* or side/* (batch/* and every other branch stay FULL),
          a normal commit (no merge/cherry-pick/revert/rebase in progress), the message's trailer
          block has `Plan-Item: <id>` (id: letters, digits, '.', '-') and NO `Plan-Item-Done:`,
          at least one staged file, and the STAGED package.json defines "gate:quick".
  FULL  = `npm run gate` in every other case (a step's finishing commit with `Plan-Item-Done: <id>`,
          manual commits, other branches).
Hygiene, by commit kind, before the gate: a Done commit or a manual commit (no Plan-Item trailer) is
BLOCKED if the working tree has untracked non-ignored files; a Done commit also if tracked files have
changes that are not in the commit. A step's intermediate commit (Plan-Item without Done) only warns.
Where: the STAGED snapshot is checked out into a persistent detached worktree <gate-wt>/<repo>-<key>,
where <gate-wt> is $POUTINE_RUN_DIR/gate-wt when that is set and otherwise the default run dir's
gate-wt, <main checkout>-run/gate-wt beside the main checkout (DEFAULT_RUN_DIR in scripts/run/runlib.py),
never inside .git: Vite refuses to serve files under a .git folder, so the jsdom tests could not load
there (reset to the snapshot with checkout -f + clean -x each time; only changed files are rewritten, so
tsc/eslint caches stay warm; node_modules there is a copy of the repo's, copy-on-write where the file
system allows it, refreshed when it changes), and the gate runs there. One lock per snapshot is held
until the gate ends. Unstaged edits and untracked files never affect the result. If the export fails,
the FULL gate runs in the working tree. Every decision is logged to <git-common-dir>/gate-mode.log.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

LOCK_WAIT_SECONDS = 3600
MAC_TOOL_DIRS = ('/opt/homebrew/bin', '/usr/local/bin')


def alive(pid):
    """True when `pid` is a running process. On Windows os.kill(pid, 0) terminates it."""
    if pid <= 0:
        return False
    if os.name == 'nt':
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        code = wintypes.DWORD()
        running = bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
        kernel.CloseHandle(handle)
        return running
    try:
        os.kill(pid, 0)
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def git(args, cwd, env):
    return subprocess.run(['git', *args], cwd=cwd, env=env, capture_output=True, text=True, encoding='utf-8')


def log_line(log_path, top, branch, text):
    stamp = datetime.now().astimezone().strftime('%Y-%m-%d %H:%M:%S %Z')
    line = f'{stamp} commit-msg[{os.getpid()}] top={top} br={branch} {text}\n'
    try:
        with open(log_path, 'a', encoding='utf-8', newline='\n') as handle:
            handle.write(line)
    except OSError:
        pass  # best-effort: an unwritable log does not stop the message check
    print(f'commit-msg: {text}', file=sys.stderr)


def find_tool(name, env):
    """The first `name` on env's PATH. In each Windows folder a PATHEXT file (npm.cmd) comes before the
    bare name: Node ships an extensionless `npm` shell script beside npm.cmd."""
    suffixes = ['']
    if os.name == 'nt':
        extensions = env.get('PATHEXT', '.COM;.EXE;.BAT;.CMD').split(';')
        suffixes = [ext.lower() for ext in extensions if ext] + ['']
    for part in env.get('PATH', '').split(os.pathsep):
        for suffix in suffixes:
            candidate = os.path.join(part, name + suffix)
            if os.path.isfile(candidate):
                return candidate
    return None


def program_argv(program, args):
    """On Windows a program that is neither a PE file nor a batch file is a Python stand-in."""
    if os.name == 'nt' and not program.lower().endswith(('.cmd', '.bat')):
        with open(program, 'rb') as handle:
            if handle.read(2) != b'MZ':
                return [sys.executable, program, *args]
    return [program, *args]


def run_tool(argv, cwd, env):
    program = argv[0]
    if os.name == 'nt' and program.lower().endswith(('.cmd', '.bat')):
        return subprocess.run(argv, cwd=cwd, env=env, shell=True).returncode
    return subprocess.run(program_argv(program, argv[1:]), cwd=cwd, env=env).returncode


def trailers(message, cwd, env):
    result = subprocess.run(
        ['git', 'interpret-trailers', '--parse'],
        cwd=cwd, env=env, input=Path(message).read_text(encoding='utf-8', errors='replace'),
        capture_output=True, text=True, encoding='utf-8',
    )
    if result.returncode != 0:
        return None
    return result.stdout.splitlines()


def plan_item(line):
    return re.fullmatch(r'Plan-Item: *[A-Za-z0-9][A-Za-z0-9.-]* *', line) is not None


def pick_mode(message, branch, have_head, staged, cwd, env):
    if not message or not os.path.isfile(message):
        return 'full', 'no-message-file'
    if not (branch == 'fix/review-findings' or branch.startswith('item/') or branch.startswith('side/')):
        return 'full', 'branch'
    if not have_head:
        return 'full', 'no-head'
    for name in ('MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'):
        path = git(['rev-parse', '--git-path', name], cwd, env).stdout.strip()
        if path and os.path.exists(path if os.path.isabs(path) else os.path.join(cwd, path)):
            return 'full', f'in-progress-{name}'
    rows = trailers(message, cwd, env)
    if rows is None:
        return 'full', 'trailer-parse-error'
    if any(re.match(r'Plan-Item-Done\s*:', row, re.I) for row in rows):
        return 'full', 'done-trailer'
    if not any(plan_item(row) for row in rows):
        return 'full', 'no-plan-item-trailer'
    if any(re.match(r'Plan-Item[^:]*:', row, re.I) and not plan_item(row) for row in rows):
        return 'full', 'odd-plan-trailer'
    if not staged:
        return 'full', 'no-staged-files'
    shown = git(['show', ':package.json'], cwd, env)
    try:
        quick = json.loads(shown.stdout).get('scripts', {}).get('gate:quick')
    except (json.JSONDecodeError, AttributeError):
        quick = None
    if shown.returncode != 0 or not quick:
        return 'full', 'no-gate-quick-script'
    return 'quick', 'plan-item-without-done'


def kind_of(message, cwd, env):
    if not message or not os.path.isfile(message):
        return 'manual'
    rows = trailers(message, cwd, env)
    if rows is None:
        return 'manual'
    if any(re.match(r'Plan-Item-Done\s*:', row, re.I) for row in rows):
        return 'done'
    if any(re.match(r'Plan-Item\s*:', row, re.I) for row in rows):
        return 'item'
    return 'manual'


def short_key(text):
    return hashlib.md5(text.encode()).hexdigest()[:8]


def file_md5(path):
    try:
        return hashlib.md5(Path(path).read_bytes()).hexdigest()
    except OSError:
        return 'none'


def drop_commit_env(env):
    kept = dict(env)
    for name in (
        'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE',
        'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE',
        'GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_PREFIX', 'GIT_COMMON_DIR',
        'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    ):
        kept.pop(name, None)
    return kept


def take_lock(lock):
    """Wait for the snapshot's lock folder. A holder that is no longer running loses it."""
    deadline = time.monotonic() + LOCK_WAIT_SECONDS
    while True:
        try:
            os.mkdir(lock)
            Path(lock, 'pid').write_text(str(os.getpid()), encoding='utf-8')
            return True
        except FileExistsError:
            try:
                holder = Path(lock, 'pid').read_text(encoding='utf-8').strip()
            except OSError:
                holder = ''
            if holder.isdigit() and not alive(int(holder)):
                shutil.rmtree(lock, ignore_errors=True)
                continue
        if time.monotonic() >= deadline:
            return False
        time.sleep(1)


def clone_modules(source, destination):
    """Copy node_modules with its links kept. macOS and Linux share the file data where they can
    (APFS clone, reflink); `cp -c` exists on macOS only."""
    if sys.platform == 'darwin':
        command = ['/bin/cp', '-c', '-R', source, destination]
    elif os.name != 'nt':
        command = ['cp', '-a', '--reflink=auto', source, destination]
    else:
        shutil.copytree(source, destination, symlinks=True)
        return True
    return subprocess.run(command, capture_output=True).returncode == 0


def fill_snapshot(top, common, work, tree, have_head, env):
    """Reset `work` to the staged tree. Returns '' or why it could not."""
    commit_env = drop_commit_env(env)
    commit_env.update({
        'GIT_AUTHOR_NAME': 'gate', 'GIT_AUTHOR_EMAIL': 'gate@localhost',
        'GIT_COMMITTER_NAME': 'gate', 'GIT_COMMITTER_EMAIL': 'gate@localhost',
    })
    parent = ['-p', have_head] if have_head else []
    made = git(['commit-tree', tree, *parent, '-m', 'staged snapshot for the commit gate (not a branch commit)'], top, commit_env)
    if made.returncode != 0 or not made.stdout.strip():
        return 'commit-tree'
    commit = made.stdout.strip()
    same = os.path.exists(os.path.join(work, '.git')) and git(['-C', work, 'rev-parse', '--path-format=absolute', '--git-common-dir'], top, commit_env).stdout.strip() == common
    if same:
        if git(['-C', work, '-c', 'advice.detachedHead=false', 'checkout', '-q', '-f', '--detach', commit], top, commit_env).returncode != 0:
            return 'checkout'
    else:
        shutil.rmtree(work, ignore_errors=True)
        if git(['worktree', 'add', '-q', '-f', '--detach', work, commit], top, commit_env).returncode != 0:
            return 'worktree add'
    if git(['-C', work, 'clean', '-ffdqx', '-e', '/node_modules'], top, commit_env).returncode != 0:
        return 'clean'
    if git(['-C', work, 'status', '--porcelain', '--untracked-files=normal'], top, commit_env).stdout.strip():
        return 'snapshot not clean'
    if git(['-C', work, 'rev-parse', 'HEAD^{tree}'], top, commit_env).stdout.strip() != tree:
        return 'tree mismatch'
    modules = os.path.join(top, 'node_modules')
    target = os.path.join(work, 'node_modules')
    stamp = file_md5(os.path.join(modules, '.package-lock.json'))
    stamp_path = Path(target, '.gate-stamp')
    try:
        current = stamp_path.read_text(encoding='utf-8').strip()
    except OSError:
        current = ''
    if os.path.islink(target) or not os.path.isdir(target) or current != stamp:
        if os.path.islink(target):
            os.unlink(target)
        else:
            shutil.rmtree(target, ignore_errors=True)
        if not clone_modules(modules, target):
            return 'node_modules clone'
        stamp_path.write_text(stamp + '\n', encoding='utf-8')
    return ''


def gate_wt_root(common, env):
    """Where snapshots live: $POUTINE_RUN_DIR/gate-wt, else <main checkout>-run/gate-wt (the default run
    dir). `common` is the main checkout's .git folder; a repository whose git folder has another name
    (a bare or separate git dir) is not inside a .git folder, so its snapshots stay beside it."""
    run_dir = env.get('POUTINE_RUN_DIR')
    if not run_dir:
        main = os.path.dirname(common) if os.path.basename(common) == '.git' else common
        run_dir = main + '-run'
    return os.path.join(run_dir, 'gate-wt')


def export_snapshot(top, common, tree, have_head, env):
    """(work, error, lock). The caller removes `lock` after the gate, when it is not None."""
    if not tree:
        return None, 'no tree (write-tree failed)', None
    if not os.path.isdir(os.path.join(top, 'node_modules')):
        return None, f'no node_modules in {top}', None
    gatewt = gate_wt_root(common, env)
    work = os.path.join(gatewt, f'{os.path.basename(top)}-{short_key(top)}')
    lock = work + '.lock'
    try:
        os.makedirs(gatewt, exist_ok=True)
        if not take_lock(lock):
            return None, 'lock timeout', None
    except OSError as problem:
        return None, f'lock: {problem}', None
    try:
        error = fill_snapshot(top, common, work, tree, have_head, env)
    except (OSError, shutil.Error) as problem:
        error = f'snapshot: {problem}'
    return (None if error else work), error, lock


def hygiene(untracked, unstaged, kind, fail):
    bad = False
    if untracked:
        label = 'ERROR' if fail else 'warning'
        print(f'commit-msg: {label}: untracked files in the working tree (commit them, delete your own scratch files, or add a deliberate .gitignore entry; never delete files you did not create):', file=sys.stderr)
        for line in untracked.splitlines()[:50]:
            print(f'  ?? {line}', file=sys.stderr)
        bad = True
    if unstaged and (not fail or kind == 'done'):
        label = 'ERROR' if fail else 'warning'
        print(f'commit-msg: {label}: tracked files with changes that are not in this commit (an item must end with everything committed):', file=sys.stderr)
        for line in unstaged.splitlines()[:50]:
            print(f'  M  {line}', file=sys.stderr)
        bad = True
    return bad


def main(argv):
    message = argv[1] if len(argv) > 1 else ''
    env = dict(os.environ)
    top_result = git(['rev-parse', '--show-toplevel'], os.getcwd(), env)
    if top_result.returncode != 0:
        return 1
    top = top_result.stdout.strip()
    common_result = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], top, env)
    if common_result.returncode != 0:
        return 1
    common = common_result.stdout.strip()
    log_path = os.path.join(common, 'gate-mode.log')
    branch_result = git(['symbolic-ref', '-q', '--short', 'HEAD'], top, env)
    branch = branch_result.stdout.strip() or 'DETACHED'
    started = time.time()
    node_pin = os.path.join(top, 'scripts', 'dev', 'node_pin.py')
    pin = subprocess.run([sys.executable, node_pin, '--path'], cwd=top, env=env, capture_output=True, text=True, encoding='utf-8')
    if pin.returncode != 0:
        log_line(log_path, top, branch, 'mode=none rc=1 BLOCKED no-pinned-node')
        sys.stderr.write(pin.stderr or '')
        print('commit-msg: commit blocked: install the pinned node, do not use --no-verify.', file=sys.stderr)
        return 1
    pinned = pin.stdout.strip()
    if sys.platform == 'darwin':
        # A Git app started outside a shell has no Homebrew folders on PATH. They go last, so PATH's own tools win.
        have = env.get('PATH', '').split(os.pathsep)
        env['PATH'] = os.pathsep.join([*have, *(folder for folder in MAC_TOOL_DIRS if folder not in have)])
    env['PATH'] = os.path.dirname(pinned) + os.pathsep + env.get('PATH', '')
    head = git(['rev-parse', '-q', '--verify', 'HEAD^{commit}'], top, env)
    have_head = head.stdout.strip() if head.returncode == 0 else ''
    staged = []
    if have_head:
        names = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '--no-renames', 'HEAD'], top, env)
        staged = [line for line in names.stdout.splitlines() if line]
    tree = git(['write-tree'], top, env).stdout.strip()
    status = git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'], top, env)
    untracked = '\n'.join(line[3:] for line in status.stdout.splitlines() if line.startswith('?? '))
    unstaged = git(['--no-optional-locks', 'diff', '--name-only'], top, env).stdout.strip()
    try:
        mode, why = pick_mode(message, branch, have_head, staged, top, env)
    except (OSError, ValueError):
        mode, why = 'full', 'pick-error'
    kind = kind_of(message, top, env)
    try:
        subject = Path(message).read_text(encoding='utf-8').splitlines()[0][:100]
    except (OSError, IndexError):
        subject = ''
    later = drop_commit_env(env)
    work, error, lock = export_snapshot(top, common, tree, have_head, later)
    try:
        if work:
            where = f'snapshot {work}'
            run_dir = work
        else:
            where = f'WORKING TREE (snapshot export failed: {error})'
            run_dir = top
            if mode == 'quick':
                mode = 'full'
                why = f'{why}; export-failed'
        if kind != 'item':
            if hygiene(untracked, unstaged, kind, True):
                log_line(log_path, top, branch, f'mode=full rc=1 BLOCKED working-tree-hygiene kind={kind} reason=[{why}] subject=[{subject}]')
                print('commit-msg: commit blocked before the gate ran. Fix the working tree, do not use --no-verify.', file=sys.stderr)
                return 1
        else:
            hygiene(untracked, unstaged, kind, False)
        log_line(log_path, top, branch, f'mode={mode} kind={kind} reason=[{why}] files={len(staged)} where={where} subject=[{subject}]')
        npm = find_tool('npm', later)
        if npm is None:
            print('commit-msg: npm was not found', file=sys.stderr)
            return 1
        if mode == 'quick':
            print('commit-msg: running the QUICK gate (npm run gate:quick) on the staged snapshot; the step\'s Plan-Item-Done commit runs the full gate', file=sys.stderr)
            code = run_tool([npm, 'run', 'gate:quick', '--', *staged], run_dir, later)
        else:
            print(f'commit-msg: running the FULL gate (npm run gate) on the {where.split()[0]}...', file=sys.stderr)
            code = run_tool([npm, 'run', 'gate'], run_dir, later)
        elapsed = int(time.time() - started)
        log_line(log_path, top, branch, f'mode={mode} rc={code} elapsed={elapsed}s subject=[{subject}]')
        if code != 0:
            print(f'commit-msg: the {mode} gate FAILED; commit blocked. Fix the failures, do not use --no-verify.', file=sys.stderr)
            return 1
        return 0
    finally:
        if lock:
            shutil.rmtree(lock, ignore_errors=True)


if __name__ == '__main__':
    try:
        sys.stdout.reconfigure(newline='\n')
        sys.stderr.reconfigure(newline='\n')
    except (AttributeError, OSError):
        pass  # best-effort: a stream that cannot be reconfigured keeps its line endings
    raise SystemExit(main(sys.argv))
