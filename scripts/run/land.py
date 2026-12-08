#!/usr/bin/env python3
"""land.py [--note TEXT] [--lock-wait SECONDS] - an agent's landing step: fast-forwards fix/review-findings to the branch its
worktree has checked out (side/* or item/*), after the commit gate. Branches asking at once land as one stacked batch (a batch of one
is the common case).

Run it from the agent's own worktree, on a clean tree. It refuses (exit code in brackets):
  [3] the layout check, [4] a tree that is not clean or a branch that is not side/* or item/*, [5] a branch with no commit of its own
It then appends a request to state/land-queue/ and waits. The caller that takes state/land.lock (one at a time; [10] when neither the
lock nor a result came within --lock-wait seconds, default 900) serves the whole queue as one batch, its own request among it, so
a caller that finds a landing in progress just waits for its result:
  - the branches are stacked in arrival order, each rebased onto the one before (the first onto fix/review-findings) in its own
    worktree; a rebase conflict drops that branch alone ([6]: rebase aborted, resolve it with git rebase fix/review-findings and run
    land again) and the rest go on;
  - ONE re-check runs on the stacked tree: `npm run gate:quick -- <the changed files of every branch that moved or whose newest
    reflog entry is not a commit>`: tsc, lint, the fast checks and the tests of those files. git runs no commit-msg hook on a rebase,
    so a rebased commit carries no gate of its own. A branch that descends from what it sits on, last touched by a commit, was gated
    by the hook on exactly the tree that lands and adds no file;
  - the stack is checked in the last branch's worktree; the test file passes the other branches' commit gates recorded are merged into
    its gate cache first (scripts/dev/merge-gate-passes.mjs), and the gate reuses a pass only while the content of the test and its
    imports is unchanged, so a rebase that touches a test's closure makes it run again;
  - on a failure the stack is bisected: the first half is landed when it passes, the rest is restacked on the new tip and checked,
    and a lone failing branch is dropped ([7]; read it with gate-why) while the others land.
Before the fast-forward, scripts/platform-verify.mjs must show that the system landing has passed the tree about to land
([12], PORT-2; Markdown-only changes are exempt). The other systems' owed suites are printed, not required: each runs them
on its own next `node scripts/platform-verify.mjs record`. A line in <run>/state/land-platforms (e.g. `darwin,linux`) asks for
the systems it names instead, on the maintainer's word. Rebase onto fix/review-findings first, run
`node scripts/platform-verify.mjs record` here, then land.
Moving the main checkout is a fast-forward merge in POUTINE_REPO, which must be on fix/review-findings ([11]), the way the old
batch landing moved it: no other worktree's checkout is touched. <run>/tools moves to the tip, detached ([8]; refused before
anything moves when it has uncommitted edits to files the landing changes), running npm ci when package-lock.json changed.
Stacked work lands the same way: a branch holding an earlier unit's commits lands them with its own, and when the earlier unit
landed first the rebase finds them already on the tip and drops nothing of the new branch's own.
It never pushes: the coordinator does the one allowed push. Run state: POUTINE_RUN_DIR and POUTINE_REPO (runlib)."""
import datetime
import itertools
import json
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import heavy_run  # noqa: E402
import runlib  # noqa: E402

LANDABLE = re.compile(r'^(side|item)/.+')
LOCK_WAIT = 900


class Refused(Exception):
    def __init__(self, code, message): super().__init__(message); self.code = code


def git(repo, *args):
    r = subprocess.run(['git', '-C', repo, *args], capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


def gate_quick(wt, files):
    """the re-check: the commit hook's quick gate over the files the branch changes"""
    r = runlib.npm(wt, 'run', 'gate:quick', '--', *files)
    return r.returncode, (r.stdout + r.stderr)[-400:]


def dirty_tools_files(tools, tip):
    """(differing, same): the tracked files of <run>/tools with uncommitted edits that the landing also changes, split into
    those whose content differs from the tip's version (a refusal) and those already equal to it (git still refuses to
    move over them, so land stages the tip's version first)."""
    rc, old = git(tools, 'rev-parse', 'HEAD')
    if rc: raise Refused(8, f'{tools} is not a git worktree')
    dirty = set(git(tools, 'diff', '--name-only', 'HEAD')[1].splitlines())
    if not dirty: return [], []
    moved = set(git(tools, 'diff', '--name-only', old, tip)[1].splitlines())
    differing = sorted(f for f in dirty & moved if git(tools, 'diff', '--quiet', tip, '--', f)[0])
    return differing, sorted((dirty & moved) - set(differing))


def npm_ci(tools):
    return runlib.npm(tools, 'ci').returncode


def last_touch_is_commit(wt, branch):
    """True when the branch's newest reflog entry is a commit (the hook gated it); a rebase, pick or reset leaves another subject"""
    rc, out = git(wt, 'reflog', 'show', '--format=%gs', '-n', '1', f'refs/heads/{branch}')
    return rc == 0 and out.startswith('commit')


def preconditions(wt):
    rc, branch = git(wt, 'symbolic-ref', '--short', 'HEAD')
    if rc or not LANDABLE.match(branch): raise Refused(4, f'{wt} is on {branch or "a detached HEAD"}: land from a worktree on a side/* or item/* branch')
    rc, out = git(wt, 'status', '--porcelain', '--untracked-files=all')
    if out: raise Refused(4, f'{wt} is not clean (commit or remove): ' + ', '.join(l.split(None, 1)[-1] for l in out.splitlines()[:5]))
    return branch


def own_commits(wt, branch):
    return [c for c in git(wt, 'rev-list', f'{runlib.BASE}..{branch}')[1].splitlines() if c]


class Item:
    """one queued branch while a batch is served: its request, the commit its own commits sit on, whether it needs the re-check, its result"""
    def __init__(self, req):
        self.id, self.wt, self.branch, self.note = req['id'], req['wt'], req['branch'], req.get('note', '')
        self.base = None; self.need = False; self.result = None

    def tip(self): return git(self.wt, 'rev-parse', '--verify', self.branch + '^{commit}')[1]

    def files(self):
        return [f for f in git(self.wt, 'diff', '--name-only', '--diff-filter=ACMR', '--no-renames', self.base, self.branch)[1].splitlines() if f]


def restack(items, tip):
    """rebase the items in order, each onto the one before (the first onto tip); a conflicting item is dropped with exit 6 and the
    next sits on the last good one. Returns the survivors. An item that moved needs the re-check."""
    survivors, onto = [], tip
    for it in items:
        if it.base is None: moved = git(it.wt, 'merge-base', '--is-ancestor', onto, it.branch)[0] != 0; args = ('rebase', onto)
        else: moved = it.base != onto; args = ('rebase', '--onto', onto, it.base, it.branch)
        if moved:
            rc, out = git(it.wt, *args)
            if rc:
                git(it.wt, 'rebase', '--abort')
                it.result = (6, f'rebasing {it.branch} onto {runlib.BASE} ({onto[:9]}) conflicts: {out[-300:]}; run git rebase {runlib.BASE} here, resolve it, then land again')
                continue
            it.need = True
        it.base = onto
        survivors.append(it); onto = it.tip()
    return survivors


PASSES = os.path.join('node_modules', '.cache', 'poutine-gate', 'passes')


def share_passes(items):
    """the stack is checked in the last item's worktree, whose gate cache holds only that branch's commit-gate passes: bring in the
    test file passes of the other items' worktrees (scripts/dev/merge-gate-passes.mjs). The gate keys a pass on the content of the
    test and its imports, so a test the rebase did not touch is reused and one it touched (or an importer of it) runs again."""
    tool = os.path.join(items[-1].wt, 'scripts', 'dev', 'merge-gate-passes.mjs')
    if len(items) > 1 and os.path.exists(tool):
        subprocess.run(['node', tool, '--into', os.path.join(items[-1].wt, PASSES), *[os.path.join(it.wt, PASSES) for it in items[:-1]]], capture_output=True, text=True)


def check_stack(check, items):
    """ONE re-check of the stacked tree (the last item's worktree) over the union of the files of the items that need it"""
    files = sorted({f for it in items if it.need for f in it.files()})
    if not files: return 0, ''
    share_passes(items)
    return check(items[-1].wt, files)


def settle(run, repo, items, check, note_now, install, verify):
    """land the stacked items: one re-check over the stack, then a fast-forward through all of it; on a failure bisect: land the first
    half when it passes, restack the rest on the new tip and go on; a lone failing item is dropped with exit 7"""
    while items:
        rc, why = check_stack(check, items)
        if not rc:
            tip, base = items[-1].tip(), git(repo, 'rev-parse', '--verify', runlib.BASE + '^{commit}')[1]
            owed, what = verify(items[-1].wt, tip, base) if tip != base else (0, '')
            if not owed: return advance(run, repo, items, note_now, install)
            # Nothing is bisected: a part of the stack is another tree, which no system has run either.
            for it in items: it.result = (12, f'{tip[:12]} has not passed on every system, so nothing landed:\n{what}')
            return
        if len(items) == 1:
            it = items[0]
            it.result = (7, f'the re-check (gate:quick) of {it.branch} on {runlib.BASE} failed: node scripts/dev/gate-why.mjs {it.wt}\n{why}')
            return
        half = len(items) // 2
        settle(run, repo, items[:half], check, note_now, install, verify)
        items = restack(items[half:], git(repo, 'rev-parse', '--verify', runlib.BASE + '^{commit}')[1])


def advance(run, repo, items, now, install):
    """under the lock: fast-forward the main checkout through the stack, move tools, record one history line per branch. Sets each item's result"""
    tip = items[-1].tip()
    base = git(repo, 'rev-parse', '--verify', runlib.BASE + '^{commit}')[1]
    if tip == base:
        for it in items: it.result = (0, it.tip(), False)
        return
    mine, same = dirty_tools_files(run.tools, tip)
    if mine: raise Refused(8, f'{run.tools} has uncommitted edits to files the landing changes: {", ".join(mine)}; commit them or discard them by path, then land again (nothing was moved)')
    rc, cur = git(repo, 'symbolic-ref', '--short', 'HEAD')
    if cur != runlib.BASE: raise Refused(11, f'the main checkout {repo} is on {cur or "a detached HEAD"}, not {runlib.BASE}')
    rc, out = git(repo, 'merge', '--ff-only', '-q', tip)
    if rc: raise Refused(11, f'fast-forward of {repo} to {tip[:12]} failed: {out[-300:]}')
    tools = run.tools
    rc, old = git(tools, 'rev-parse', 'HEAD')
    if same: git(tools, 'checkout', '-q', tip, '--', *same)
    rc, out = git(tools, 'checkout', '-q', '--detach', tip)
    if rc: raise Refused(8, f'moving {tools} to {tip[:12]} failed: {out[-300:]}')
    lock_changed = bool(git(repo, 'diff', '--name-only', old, tip, '--', 'package-lock.json')[1])
    if lock_changed and install(tools): raise Refused(8, f'npm ci in {tools} failed')
    when = (now or datetime.datetime.now()).strftime('%Y-%m-%d %H:%M')
    lines = []
    for it in items:
        it.result = (0, it.tip(), lock_changed)
        lines.append(' '.join(x for x in (it.result[1][:9], it.branch, 'landed', when, it.note) if x))
    with open(run.p('state', 'merge-history.txt'), 'a', encoding='utf-8') as f: f.write('\n'.join(lines) + '\n')
    names = ' '.join(it.branch for it in items)
    for args in (('add', 'state/merge-history.txt'), ('commit', '-q', '-m', f'land {names} at {tip[:9]}', '--', 'state/merge-history.txt')):
        rc, out = git(run.root, *args)
        if rc: raise Refused(9, f'committing the run repo failed: {out[-300:]}')
    runlib.rebuild_status_page(run)


def queue_dir(run): return run.p('state', 'land-queue')
def result_path(run, rid): return run.p('state', 'land-results', rid + '.json')


_request_numbers = itertools.count()


def enqueue(run, wt, branch, note):
    """append this branch's request to the queue (a file per request, named by time so the order is the arrival order)"""
    # Windows' clock steps about every 16 ms, so two requests of one process can read the same time: the count keeps them apart.
    rid = f'{time.time_ns():020d}-{os.getpid()}-{next(_request_numbers):06d}'
    runlib.write_atomic(os.path.join(queue_dir(run), rid + '.json'), json.dumps({'id': rid, 'pid': os.getpid(), 'wt': wt, 'branch': branch, 'note': note}))
    return rid


def pending(run):
    """the queued requests in arrival order; the request of a caller that died is dropped"""
    reqs = []
    for name in sorted(os.listdir(queue_dir(run))) if os.path.isdir(queue_dir(run)) else []:
        if not name.endswith('.json'): continue
        path = os.path.join(queue_dir(run), name)
        try:
            with open(path, encoding='utf-8') as f: req = json.load(f)
            running = heavy_run.alive(req['pid'])          # never os.kill(pid, 0): on Windows that is not a question
        except (OSError, ValueError, KeyError):
            running = False
        if not running:
            if os.path.exists(path): os.unlink(path)
            continue
        reqs.append(req)
    return reqs


def serve(run, repo, now, install, check, verify):
    """under the lock: take every queued request as one batch, stack and land it; repeat until the queue is empty"""
    while True:
        reqs = pending(run)
        if not reqs: return
        items = []
        for req in reqs:
            it = Item(req)
            try:
                if preconditions(it.wt) != it.branch: raise Refused(4, f'{it.wt} is no longer on {it.branch}')
                if not own_commits(it.wt, it.branch): raise Refused(5, f'{it.branch} has no commit that {runlib.BASE} lacks: nothing to land')
                it.need = not last_touch_is_commit(it.wt, it.branch)
            except Refused as e: it.result = (e.code, str(e))
            items.append(it)
        try:
            tip = git(repo, 'rev-parse', '--verify', runlib.BASE + '^{commit}')[1]
            settle(run, repo, restack([it for it in items if it.result is None], tip), check, now, install, verify)
        except Refused as e:
            for it in items:
                if it.result is None: it.result = (e.code, str(e))
        for it in items:
            res = it.result or (10, f'{it.branch} was not landed')
            body = {'code': res[0], 'branch': it.branch, 'message': res[1]} if res[0] else {'code': 0, 'branch': it.branch, 'tip': res[1], 'lock_changed': res[2]}
            runlib.write_atomic(result_path(run, it.id), json.dumps(body))
            os.unlink(os.path.join(queue_dir(run), it.id + '.json'))


def read_result(run, rid):
    try:
        with open(result_path(run, rid), encoding='utf-8') as f: return json.load(f)
    except (OSError, ValueError): return None


def land_platforms(run):
    """the systems a landing asks for: state/land-platforms (one line, e.g. `darwin,linux`, a maintainer ruling), else the
    system that lands (PORT-2: nobody can test all three before landing; the others' owed suites are named, not required)"""
    try: text = open(run.p('state', 'land-platforms'), encoding='utf-8').read().strip()
    except OSError: text = ''
    named = [p for p in re.split(r'[,\s]+', text) if p]
    return named or ([sys.platform] if sys.platform in ('darwin', 'linux', 'win32') else None)


def platforms_verified(wt, tip, base):
    """the system landing (or the systems state/land-platforms names) has passed the tree about to land; the other systems'
    owed suites are printed, not required (PORT-2, scripts/platform-verify.mjs): (code, what is owed)"""
    platforms = land_platforms(runlib.Run(runlib.run_dir()))
    argv = ['node', 'scripts/platform-verify.mjs', 'check', tip, '--base', base] + (['--platforms', ','.join(platforms)] if platforms else [])
    r = subprocess.run(argv, cwd=wt, capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


def land(run, repo, wt, note='', now=None, install=npm_ci, check=gate_quick, lock_wait=LOCK_WAIT, sleep=time.sleep, verify=platforms_verified):
    """queue this branch, then wait: the caller that takes the landing lock serves the whole queue (its own request among it)"""
    branch = preconditions(wt)
    if not own_commits(wt, branch): raise Refused(5, f'{branch} has no commit that {runlib.BASE} lacks: nothing to land')
    rid = enqueue(run, wt, branch, note)
    deadline = time.monotonic() + lock_wait
    while True:
        res = read_result(run, rid)
        lock = None if res else runlib.try_lock(run.p('state', 'land.lock'))
        if lock:
            try:
                res = read_result(run, rid)
                if not res: serve(run, repo, now, install, check, verify); res = read_result(run, rid)
            finally: lock.close()
        if res: break
        if time.monotonic() >= deadline:
            if os.path.exists(os.path.join(queue_dir(run), rid + '.json')): os.unlink(os.path.join(queue_dir(run), rid + '.json'))
            raise Refused(10, f'another landing holds {run.p("state", "land.lock")} (waited {lock_wait}s); run land again')
        sleep(2)
    os.unlink(result_path(run, rid))
    if res['code']: raise Refused(res['code'], res['message'])
    return res['branch'], res['tip'], res['lock_changed']


def main(argv=None, now=None, install=npm_ci, check=gate_quick, cwd=None, verify=platforms_verified):
    ap = runlib.parser('land.py', __doc__)
    ap.add_argument('--note', default=''); ap.add_argument('--lock-wait', type=int, default=LOCK_WAIT)
    a = ap.parse_args(argv)
    try:
        run = runlib.check_layout(runlib.run_dir(), tools=False)
        branch, tip, lock_changed = land(run, runlib.repo_dir(), cwd or os.getcwd(), a.note, now, install, check, a.lock_wait, verify=verify)
    except (runlib.CheckFailed, Refused) as e:
        print(f'land: {e}', file=sys.stderr); return e.code
    print(f'land: {branch} at {tip[:12]}: {runlib.BASE}, the main checkout and tools moved'
          f'{" (npm ci ran)" if lock_changed else ""}; merge history committed')
    return 0


if __name__ == '__main__':
    sys.exit(main())
