#!/usr/bin/env python3
"""tip-gate.py [TIP] [--worktree DIR] - the scheduled heavy gate, run by the coordinator with no agent (ONE-BRANCH).

TIP is a commit or branch of POUTINE_REPO, default fix/review-findings. It refuses (exit code in brackets):
  [3] the layout check, [4] a dirty gate worktree, [10] another run holding state/tip-gate.lock (never waits), [5] a TIP that is not a commit
Then, in the gate worktree (default poutine-speedups beside the main checkout, or POUTINE_TIP_WORKTREE):
  1. moves it to TIP, detached, and runs the `launch.py prepare` step (a reinstall only when package-lock.json changed);
  2. `npm run ratchets:measure`; when it changed pins, they become a real commit before any step runs (the gate refuses a dirty
     tree, and the green tip must contain its pins): on side/pins-<tip9> in the gate worktree, a normal `git commit` (the hook
     runs, no bypass) with a declared Plan-Item, landed with land.py (its rebase and re-check handle a moved tip), and the landed
     tip is what the steps gate and last-green-tip records. No change, no commit. A measure that fails (a strict pin rose) or a
     commit or landing that is refused commits nothing: the run is red (step `pins`) and the mail gives the reason;
  3. the old batch gate's two lanes, started together, every command through scripts/heavy-run.sh, each step's log
     tasks/tip/tmp/<tip9>-<step>.log ending `<step> rc=N`. Lane A: gate (POUTINE_GATE_FULL=1 npm run gate) beside swift
     (node scripts/run-swift-tests.mjs), then sim (mobile:simulator:build:check --offline). Lane B: e2e (Electron, 3 workers),
     then mobile (test:e2e:mobile:gate). A failed step does not stop the others; no step is retried.
What is skipped: nothing that a real code change needs. The files changed from the last green tip (state/last-green-tip.txt) to
TIP decide it. With no last green tip, or one that is not an ancestor of TIP, or a diff that cannot be read, every step runs.
The docs-only rule (land.py's old one): when every changed file is under docs/ or scripts/run/ or is a root .md file, the run
is `npm run gate` alone, with no swift, sim, e2e or mobile step. The sim step also needs a changed file under swift/, ios/ or mac/.
Output: one line per step as it finishes (`step <name> rc=N <seconds>s`), then one summary line: tip, green or red, each step's
rc and elapsed time, and on a failure the failing vitest files and the seed. No test log is printed. On a failure it writes
mail/tip-<tip9>-failure.md: the failing tests, the seed, how to rerun them, the last lines of a failed step's log when no FAIL line names a test, and the result of running the failing vitest files
alone twice (`npx vitest run --sequence.seed=N <files>`; logs <tip9>-rerun1.log, -rerun2.log). Those reruns only inform the
mail: the step is never retried and a failure is never turned into a pass.
--branch BRANCH: TIP is a local branch such as item/CFG, gated on its own before it lands (CFG lands once, at the end). Every step runs
(no docs-only skipping, no last-green comparison) against that branch's tip, in the same gate worktree, detached. Changed pins are
committed on side/pins-<tip9> through the hook as above (Plan-Item: TIP-GATE-PINS) but not landed: the branch is fast-forwarded to
the pins commit, in the worktree that has it checked out (`git merge --ff-only`; that worktree must be clean, else exit 6 before
anything runs) or, checked out nowhere, with `git branch -f` when that is a true fast-forward. fix/review-findings never moves and
land.py never runs; naming it, or a branch that does not exist, is exit 7. The result is state/last-green-<branch, / as ->.txt, never
last-green-tip.txt; the tip-gates.txt row and the mail name the branch. Without --branch nothing changes.
--no-move [--at COMMIT] (with --branch only; anywhere else exit 7): a stage gate that tests a commit while another agent keeps working on the
branch. It gates COMMIT (a commit of the branch's repo), else the branch's tip when the run starts, and pins that one commit: the branch may
move afterwards. Changed pins are still committed on side/pins-<tip9> so the gated tree is clean and measured, but the branch is never
fast-forwarded or touched, so the check that a worktree holding the branch is clean does not apply (naming fix/review-findings or an unknown
branch is still exit 7). The lock is the same. state/last-green-<branch>.txt is written only when green, with the commit that was tested (the
pins commit when pins changed); a run with changed pins says in the output, the mail and the tip-gates.txt row (`pins-not-applied=<sha>`) that the pins
commit was not applied to the branch. With --branch a last step `proof` runs `scripts/dev/one-file-field-proof.mjs` alone (it edits the tree and restores it); a failure fails the gate.
State: a green run (every step rc=0) rewrites state/last-green-tip.txt (`<sha> <time>`); every run appends a line to
state/tip-gates.txt. On macOS a green run (with --branch too) also writes the platform-verify record of the gated tree for
the suites its steps ran in full (STEP_SUITES, `node scripts/platform-verify.mjs gated`), so a landing does not rerun them;
the summary names what it recorded and what stays owed for `node scripts/platform-verify.mjs record`. A red run records nothing. The coordinator's push rule reads the first. Run state: POUTINE_RUN_DIR and POUTINE_REPO (runlib)."""
import concurrent.futures
import datetime
import importlib.util
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402

DEFAULT_WORKTREE = runlib.DEFAULT_REPO + '-speedups'
DOCS_TOOLING = (re.compile(r'^docs/'), re.compile(r'^scripts/run/'), re.compile(r'^[^/]+\.md$'))
NATIVE = re.compile(r'^(swift|ios|mac)/')
STEPS = ('gate', 'swift', 'sim', 'e2e', 'mobile')
# The macOS suites of config/test-platforms.json a step runs in full, so a green run records them for the gated tree. 'gate'
# runs the vitest suite whole only with POUTINE_GATE_FULL=1 (the slow projects, then the bench); the docs-only run's plain gate
# leaves the slow tests out. scripts/test-platforms.mjs's checks are the gate's fail-fast and check steps, test-platforms:check
# its vitest test. 'swift' is run-swift-tests.mjs: SwiftFormat, SwiftLint and swiftSelection's tested packages. No step runs
# browser, swift-mac (mac/ShareExtension), mobile (the iOS app packages and every mobile spec, where the step runs a list) or
# the Python suites: they stay owed.
STEP_SUITES = {
    'gate': ('checks', 'typecheck', 'lint', 'security', 'vitest'),
    'swift': ('swiftformat', 'swiftlint', 'swift-file-protection', 'swift-permission-words', 'swift-registry', 'swift-sync', 'swift-git',
              'swift-index', 'swift-listening', 'swift-watch', 'swift-speech'),
    'sim': ('ios-simulator-build',),
    'e2e': ('electron',),
}
_WS = re.compile(r'\s')
_FAIL_MARKS = ('FAIL', '×', '✘')


def _is_ws(c):
    return _WS.fullmatch(c) is not None


def _test_token(tok):
    """True when '.test.' has text on both sides, the old token shape."""
    start = 0
    while True:
        pos = tok.find('.test.', start)
        if pos < 0:
            return False
        if 0 < pos < len(tok) - len('.test.'):
            return True
        start = pos + 1


def fail_file(line):
    """Test path on a vitest FAIL, × or ✘ line, or None.

    Same lines as the old FAIL regex: optional leading space, the mark, a word that may
    sit in front of the path, then only trailing space or a '>' tail. The old pattern
    nested quantifiers that re-scan the same token.
    """
    n = len(line)
    i = 0
    while i < n and _is_ws(line[i]):
        i += 1
    mark = next((m for m in _FAIL_MARKS if line.startswith(m, i)), None)
    if mark is None:
        return None
    i += len(mark)
    if i >= n or not _is_ws(line[i]):
        return None
    while i < n and _is_ws(line[i]):
        i += 1
    if i >= n:
        return None

    def token(at):
        j = at
        while j < n and not _is_ws(line[j]):
            j += 1
        return line[at:j], j

    def rest_ok(at):
        if at >= n:
            return True
        if not _is_ws(line[at]):
            return False
        while at < n and _is_ws(line[at]):
            at += 1
        return at >= n or line[at] == '>'

    tok1, j1 = token(i)
    k = j1
    while k < n and _is_ws(line[k]):
        k += 1
    if k < n:
        tok2, j2 = token(k)
        if _test_token(tok2) and rest_ok(j2):
            return tok2
    if _test_token(tok1) and rest_ok(j1):
        return tok1
    return None
FULL_LOG = re.compile(r'^\s*full log:\s*(\S+)')
SEED = re.compile(r'[Ss]eed\W{0,3}(\d+)')
HEAVY = 'scripts/heavy-run.sh'
PINS_ITEM = 'TIP-GATE-PINS'
BRANCH_FF = 'a fast-forward of the named branch'
PINS_SUBJECT = 'fix: the ratchet pins are what the tip measures'
TAIL_LINES, TAIL_CHARS = 15, 1500


class Refused(Exception):
    def __init__(self, code, message): super().__init__(message); self.code = code


def git(repo, *args):
    r = subprocess.run(['git', '-C', repo, *args], capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


def branch_green_name(branch): return 'last-green-' + branch.replace('/', '-') + '.txt'


def branch_worktree(repo, branch):
    """the worktree path that has local `branch` checked out, or None"""
    path = None
    for line in git(repo, 'worktree', 'list', '--porcelain')[1].splitlines():
        if line.startswith('worktree '): path = line[9:]
        elif line == f'branch refs/heads/{branch}': return path
    return None


def check_branch(repo, branch, wt, no_move=False):
    """refuses [7] fix/review-findings or a branch that is not a local branch, [6] a dirty worktree that has it checked out (not with no_move)"""
    if branch == runlib.BASE: raise Refused(7, f'--branch never takes {runlib.BASE}: it is gated without --branch')
    if git(repo, 'rev-parse', '--verify', '-q', f'refs/heads/{branch}')[0]: raise Refused(7, f'{branch} is not a local branch of {repo}')
    other = branch_worktree(repo, branch)
    if other and os.path.realpath(other) == os.path.realpath(wt): raise Refused(4, f'{branch} is checked out in the gate worktree {wt}')
    if other and not no_move and git(other, 'status', '--porcelain', '--untracked-files=all')[1]:
        raise Refused(6, f'{branch} is checked out in {other}, which is not clean: it cannot be fast-forwarded')


def move_branch(repo, branch, to):
    """fast-forwards `branch` to `to` (a ref of the same repo): in the worktree that has it with merge --ff-only, else branch -f when
    it is a true fast-forward; (rc, text). Never touches any other branch."""
    other = branch_worktree(repo, branch)
    if other:
        if git(other, 'status', '--porcelain', '--untracked-files=all')[1]: return 6, f'{other} (has {branch}) is not clean'
        rc, out = git(other, 'merge', '--ff-only', '-q', to)
        return rc, out
    if git(repo, 'merge-base', '--is-ancestor', f'refs/heads/{branch}', to)[0]: return 8, f'{to} is not {BRANCH_FF}'
    return git(repo, 'branch', '-f', branch, to)


def plan_steps(changed):
    """the steps this run needs, from the changed files since the last green tip (None: unknown, so everything)"""
    if changed is None: return list(STEPS)
    if changed and all(any(rx.search(f) for rx in DOCS_TOOLING) for f in changed): return ['gate']
    steps = list(STEPS)
    if not any(NATIVE.search(f) for f in changed): steps.remove('sim')
    return steps


def gated_suites(results, full_gate):
    """the suites the passed steps in `results` ran in full; vitest only when the gate ran with POUTINE_GATE_FULL=1"""
    return [s for name, suites in STEP_SUITES.items() if name in results and results[name][0] == 0 for s in suites if full_gate or s != 'vitest']


def record_platform(wt, tip, suites):
    """writes this Mac's platform-verify record of `suites` for the gated tree in `wt`: (rc, the script's last lines)"""
    if sys.platform != 'darwin': return 0, 'not macOS, and STEP_SUITES names the macOS suites: nothing recorded'
    r = subprocess.run(['node', 'scripts/platform-verify.mjs', 'gated', tip, '--suite', ','.join(suites)], cwd=wt, capture_output=True, text=True)
    return r.returncode, '; '.join((r.stdout + r.stderr).strip().splitlines()[-3:])


def changed_since_green(repo, tip, green):
    if not green: return None
    if git(repo, 'merge-base', '--is-ancestor', green, tip)[0]: return None
    rc, out = git(repo, 'diff', '--name-only', '--no-renames', f'{green}..{tip}')
    return None if rc else [f for f in out.splitlines() if f.strip()]


def step_command(name, wt):
    """(argv, env additions) of one step, every one through the heavy-run queue"""
    return {
        'gate': ([HEAVY, 'npm', 'run', 'gate'], {'POUTINE_GATE_FULL': '1'}),
        'swift': ([HEAVY, 'node', 'scripts/run-swift-tests.mjs', '--scratch-root', os.path.join(wt, 'node_modules/.cache/poutine-gate/swift-build')], {}),
        'sim': ([HEAVY, 'npm', 'run', 'mobile:simulator:build:check', '--', '--offline'], {}),
        'e2e': ([HEAVY, '--window-heavy', 'npm', 'run', 'test:e2e:electron', '--', '--workers=3'], {}),
        'mobile': ([HEAVY, '--window-heavy', 'npm', 'run', 'test:e2e:mobile:gate'], {}),
        'bundle': ([HEAVY, 'npx', 'vitest', 'run', '--config', 'vitest.perf.config.ts', 'tests/perf/bundleBudget.perf.test.ts', '-t', 'lazy modules'], {}),
        'proof': ([HEAVY, 'node', 'scripts/dev/one-file-field-proof.mjs'], {}),
    }[name]


def shell_step(name, argv, env, log, cwd):
    """runs one step with its output in `log`, ends the log with `<name> rc=N`, returns N"""
    with open(log, 'w', encoding='utf-8') as f:
        rc = subprocess.run(argv, cwd=cwd, env={**os.environ, **env}, stdout=f, stderr=subprocess.STDOUT).returncode
        f.write(f'\n{name} rc={rc}\n')
    return rc


def failing_vitest(log, wt=None):
    """(failing test files, seed) read from a step's log; absolute paths are made relative to the worktree, and with no
    seed line the seed is read from the vitest.log the summary names ("full log: <path>")"""
    files, seed, full = [], None, None
    try: lines = open(log, encoding='utf-8', errors='replace').read().splitlines()
    except OSError: return [], None
    for line in lines:
        f = fail_file(line)
        if f:
            if wt:
                root, norm = os.path.normpath(wt), os.path.normpath(f)
                if os.path.isabs(norm) and (norm == root or norm.startswith(root + os.sep)): f = runlib.posix_rel(norm, root)
            if f not in files: files.append(f)
        if 'seed' in line.lower() and 'Running tests' in line:
            s = SEED.search(line)
            if s: seed = s.group(1)
        fl = FULL_LOG.match(line)
        if fl: full = fl.group(1)
    if not seed and full:
        try:
            for line in open(full, encoding='utf-8', errors='replace'):
                if 'seed' in line.lower() and 'Running tests' in line and SEED.search(line):
                    seed = SEED.search(line).group(1); break
        except OSError: pass  # best-effort: an unreadable log leaves the seed unknown
    return files, seed


def take_lock(path):
    f = runlib.try_lock(path)
    if f is None: raise Refused(10, f'another tip gate holds {path}')
    return f


def prepare_worktree(wt, tip, prepare):
    if not os.path.isdir(wt): raise Refused(4, f'{wt} is not a directory: create it with git worktree add --detach')
    rc, out = git(wt, 'status', '--porcelain', '--untracked-files=all')
    if rc: raise Refused(4, f'{wt} is not a git worktree: {out[-200:]}')
    if out: raise Refused(4, f'{wt} is not clean: ' + ', '.join(l.split(None, 1)[-1] for l in out.splitlines()[:5]))
    rc, out = git(wt, 'checkout', '-q', '--detach', tip)
    if rc: raise Refused(4, f'moving {wt} to {tip[:9]} failed: {out[-300:]}')
    if prepare(wt): raise Refused(4, f'prepare in {wt} failed')


def default_prepare(wt):
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'launch.py')
    spec = importlib.util.spec_from_file_location('launch', path)
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod.prepare(wt)


def measure_ratchets(wt, tmp, tip9, step):
    """runs ratchets:measure; (rc, whether it changed any tracked file)"""
    rc = step('ratchets', [HEAVY, 'npm', 'run', 'ratchets:measure'], {}, os.path.join(tmp, f'{tip9}-ratchets.log'), wt)
    return rc, bool(git(wt, 'status', '--porcelain')[1])


def log_tail(log):
    """the last lines of a step's log, capped, for a mail about a step that named no failing test"""
    try: lines = open(log, encoding='utf-8', errors='replace').read().splitlines()
    except OSError: return '(no log)'
    return '\n'.join(lines[-TAIL_LINES:])[-TAIL_CHARS:]


def publish_pins(wt, tip9, log, branch=None, move=True):
    """commits the changed pins on side/pins-<tip9> through the normal hook and lands them with land.py; (rc, text). With a branch
    they are not landed: the branch is fast-forwarded to the pins commit"""
    here = os.path.dirname(os.path.abspath(__file__))
    msg = (f'{PINS_SUBJECT}\n\nFIX. ratchets:measure at the scheduled gate on {tip9} changed these pins; they are committed so the gated tree is clean '
           'and the green tip contains them.\n\nThis commit does not change a hook or git config.\n\n'
           f'Plan-Item: {PINS_ITEM}\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>\n')
    steps = [['checkout', '-q', '-B', f'side/pins-{tip9}'], ['add', '-A'], ['commit', '-q', '-F', '-']]
    out = ''
    for i, args in enumerate(steps):
        r = subprocess.run(['git', '-C', wt, *args], capture_output=True, text=True, input=msg if i == 2 else None)
        out += r.stdout + r.stderr
        if r.returncode: return r.returncode, f'git {args[0]} refused: {out[-600:]}'
    if branch and not move:
        with open(log, 'w', encoding='utf-8') as f: f.write(out)
        return 0, f'side/pins-{tip9} committed, branch {branch} left alone'
    if branch:
        rc, text = move_branch(wt, branch, f'side/pins-{tip9}')
        with open(log, 'w', encoding='utf-8') as f: f.write(out + text + '\n')
        return rc, (f'moving {branch} to the pins commit failed (rc {rc}): {text[-400:]}' if rc else f'{branch} fast-forwarded')
    r = subprocess.run([sys.executable, os.path.join(here, 'land.py'), '--note', 'tip gate pins'], cwd=wt, capture_output=True, text=True)
    out += r.stdout + r.stderr
    with open(log, 'w', encoding='utf-8') as f: f.write(out)
    return r.returncode, f'land.py exit {r.returncode}: {out[-600:]}' if r.returncode else out[-200:]


def rerun_alone(wt, tmp, tip9, files, seed, step):
    out = []
    for n in (1, 2):
        argv = [HEAVY, 'npx', 'vitest', 'run', *([f'--sequence.seed={seed}'] if seed else []), *files]
        out.append(step(f'rerun{n}', argv, {}, os.path.join(tmp, f'{tip9}-rerun{n}.log'), wt))
    return out


def write_mail(run, tip, results, failed_log_info, reruns, tails, pins_note, now, branch=None):
    tip9 = tip[:9]
    files, seed = failed_log_info
    rerun = f'npx vitest run {"--sequence.seed=" + seed + " " if seed else ""}{" ".join(files)}' if files else '(no failing vitest file was named; read the step log with node scripts/dev/gate-why.mjs <worktree>)'
    lines = [f'# Tip gate {tip9}{f" on branch {branch}" if branch else ""} failed ({now:%Y-%m-%d %H:%M})', '',
             'Steps: ' + ', '.join(f'{n} rc={rc}' for n, (rc, _) in results.items()), '']
    if files:
        lines += ['Failing vitest files:'] + [f'- {f}' for f in files] + [f'Seed: {seed or "not found in the log"}', f'Rerun: `{rerun}`', '']
        if reruns: lines += ['Run alone twice on the same tip: ' + ('both passed (a flake candidate: declare its FLAKE fix unit)' if all(rc == 0 for rc in reruns) else 'it failed again (a real failure)') + f' (rc {reruns[0]}, {reruns[1]}).', '']
    else:
        lines += ['No failing vitest file was named; the failed step is not a vitest step or its log has no FAIL lines.', f'Rerun: {rerun}', '']
    for name, tail in tails.items(): lines += [f'Reason, the last lines of the {name} log:', '```', tail, '```', '']
    lines += ['The step was not retried and the run is red whatever the alone runs say.']
    if pins_note: lines += ['', pins_note]
    path = run.p('mail', f'tip-{branch.replace("/", "-") + "-" if branch else ""}{tip9}-failure.md')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f: f.write('\n'.join(lines) + '\n')
    return path


def tip_gate(run, repo, wt, tip_ref, now=None, step=shell_step, prepare=default_prepare, out=print, publish=publish_pins, branch=None, no_move=False, at=None, verify=record_platform):
    if (no_move or at) and not branch: raise Refused(7, '--no-move and --at need --branch')
    if at and not no_move: raise Refused(7, '--at needs --no-move')
    if branch: check_branch(repo, branch, wt, no_move); tip_ref = (at or f'refs/heads/{branch}') if no_move else f'refs/heads/{branch}'
    rc, tip = git(repo, 'rev-parse', '--verify', tip_ref + '^{commit}')
    if rc: raise Refused(5, f'{tip_ref} is not a commit of {repo}')
    tip9 = orig9 = tip[:9]
    if no_move: tip_ref = tip      # the one commit this run tests, whatever the branch does meanwhile
    lock = take_lock(run.p('state', 'tip-gate.lock'))
    measured = False
    try:
        prepare_worktree(wt, tip, prepare)
        tmp = run.task('tip', 'tmp'); os.makedirs(tmp, exist_ok=True)
        green_file = run.p('state', branch_green_name(branch) if branch else 'last-green-tip.txt')
        green = (runlib.read_lines(green_file) or [''])[0].split()[:1]
        steps = list(STEPS) if branch else plan_steps(changed_since_green(repo, tip, green[0] if green else ''))
        full_gate = steps != ['gate']      # the docs-only run's gate is the plain commit gate
        results = {}
        measured = True        # from here the worktree is ours to restore
        rrc, changed = measure_ratchets(wt, tmp, tip9, step)
        results['ratchets'] = (rrc, 0)
        out(f'step ratchets rc={rrc}')
        pins_note, pins_ok, pins_sha = '', True, ''
        if changed and rrc == 0:
            prc, text = publish(wt, tip9, os.path.join(tmp, f'{tip9}-pins.log'), **({'branch': branch, 'move': False} if no_move else {'branch': branch} if branch else {}))
            results['pins'] = (prc, 0); out(f'step pins rc={prc}')
            if prc: pins_ok, pins_note = False, f'The changed ratchet pins were not landed: {text}'
            else:
                rc, landed = git(repo, 'rev-parse', '--verify', (f'refs/heads/side/pins-{tip9}' if no_move else tip_ref) + '^{commit}')
                if rc or git(wt, 'checkout', '-q', '--detach', landed)[0]: raise Refused(4, f'moving {wt} to the landed tip failed')
                tip, tip9 = landed, landed[:9]
                pins_note = f'The changed ratchet pins were committed and {"the branch fast-forwarded" if branch else "landed"}; the gated tip is {tip9}.'
                if no_move: pins_note = f'The changed ratchet pins are commit {tip9} on side/pins-{orig9}; it was NOT applied to {branch} (--no-move). The gated tip is {tip9}.'
                pins_sha = tip9
        elif changed:
            pins_note = f'ratchets:measure failed (rc {rrc}); a strict pin that rose needs a code fix. Its partial pin changes were not committed.'
        if not pins_ok or (changed and rrc): git(wt, 'checkout', '-q', '-f', '--detach', tip)      # the pins stay out of the gated tree
        def one(name):
            argv, env = step_command(name, wt)
            if name == 'gate' and not full_gate: env = {}
            t0 = time.monotonic()
            rc = step(name, argv, env, os.path.join(tmp, f'{tip9}-{name}.log'), wt)
            results[name] = (rc, round(time.monotonic() - t0))
            out(f'step {name} rc={rc} {results[name][1]}s')
        def lane_a():
            names = [n for n in ('gate', 'swift') if n in steps]
            with concurrent.futures.ThreadPoolExecutor(len(names)) as ex: list(ex.map(one, names))
            if 'sim' in steps: one('sim')
        def lane_b():
            for n in ('e2e', 'mobile'):
                if n in steps: one(n)
        with concurrent.futures.ThreadPoolExecutor(2) as ex:
            for fut in [ex.submit(lane_a), ex.submit(lane_b)]: fut.result()
        steps.append('bundle'); one('bundle')      # the lazy-modules check of tests/perf/bundleBudget (two vite builds, about 25 s); the 1.5 MB byte tests fail since before CFG and stay out
        if branch: steps.append('proof'); one('proof')      # the one-file-field proof edits the tree and restores it, so it runs alone, after the lanes
        results = {n: results[n] for n in ['ratchets', 'pins', *steps] if n in results}
        green_run = bool(results) and all(rc == 0 for rc, _ in results.values())
        info, reruns, mail = ([], None), None, None
        if not green_run:
            failed = [n for n, (rc, _) in results.items() if rc != 0]
            info = failing_vitest(os.path.join(tmp, f'{tip9}-gate.log'), wt) if 'gate' in failed else ([], None)
            reruns = rerun_alone(wt, tmp, tip9, info[0], info[1], step) if info[0] else None
            tails = {n: log_tail(os.path.join(tmp, f'{orig9 if n in ("ratchets", "pins") else tip9}-{n}.log')) for n in failed if not (n == 'gate' and info[0])}
            mail = write_mail(run, tip, results, info, reruns, tails, pins_note, now or datetime.datetime.now(), branch)
        verified = ''
        if green_run:      # the worktree still holds the gated tree; the script refuses any other, or a dirty one
            vrc, text = verify(wt, tip, gated_suites(results, full_gate))
            verified = f'platform-verify {"recorded" if vrc == 0 else f"not recorded (rc {vrc})"}: {text}'
        when = (now or datetime.datetime.now()).strftime('%Y-%m-%d %H:%M')
        if green_run:
            with open(green_file, 'w', encoding='utf-8') as f: f.write(f'{tip} {when}\n')
        with open(run.p('state', 'tip-gates.txt'), 'a', encoding='utf-8') as f:
            f.write(f'{tip9} {when} {"green" if green_run else "red"} ' + (f'branch={branch} ' if branch else '') + (f'pins-not-applied={pins_sha} ' if no_move and pins_sha else '') + ' '.join(f'{n} rc={rc}' for n, (rc, _) in results.items()) + '\n')
        summary = f'tip-gate: {tip9} {"green" if green_run else "red"} ' + ' '.join(f'{n} rc={rc} {s}s' for n, (rc, s) in results.items())
        if info[0]: summary += f' | failing: {", ".join(info[0][:8])}{" ..." if len(info[0]) > 8 else ""} seed {info[1] or "unknown"}'
        if branch: summary += f' | branch {branch}'
        if mail: summary += f' | mail: {mail}'
        if pins_note: summary += f' | {pins_note}'
        if verified: summary += f' | {verified}'
        out(summary)
        return green_run
    finally:
        if measured: git(wt, 'checkout', '-q', '-f', '--detach', 'HEAD')     # clean for the next run
        lock.close()


def main(argv=None, now=None, step=shell_step, prepare=default_prepare, publish=publish_pins, verify=record_platform):
    ap = runlib.parser('tip-gate.py', __doc__)
    ap.add_argument('tip', nargs='?', default=runlib.BASE); ap.add_argument('--worktree'); ap.add_argument('--branch', action='store_true', help='TIP is a local branch gated on its own (see above)')
    ap.add_argument('--no-move', action='store_true', help='with --branch: pin one commit, never move the branch (see above)'); ap.add_argument('--at', help='with --no-move: the commit to test')
    a = ap.parse_args(argv)
    try:
        run = runlib.check_layout(runlib.run_dir(), tools=False)
        ok = tip_gate(run, runlib.repo_dir(), a.worktree or os.environ.get('POUTINE_TIP_WORKTREE') or DEFAULT_WORKTREE, a.tip, now, step, prepare, publish=publish, branch=a.tip if a.branch else None, no_move=a.no_move, at=a.at, verify=verify)
    except (runlib.CheckFailed, Refused) as e:
        print(f'tip-gate: {e}', file=sys.stderr); return e.code
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
