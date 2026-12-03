#!/usr/bin/env python3
"""launch.py before|after|done - the coordinator calls it around each agent launch and when the agent ends.

  before --as HARNESS:SESSION
      refuses (exit 4, "coordinator.lock check: ...") unless this coordinator holds state/coordinator.lock,
      and (exit 3) unless the layout check passes.
  after --as HARNESS:SESSION --id ID --unit UNIT --harness claude|grok|opencode --model M --effort E --worktree DIR --log PATH
      checks the lock again and records the agent in state/active-agents: id, unit, harness, model, effort,
      worktree, log path, launch time and where its report lands (tasks/<unit>/report.md). The status page and
      the efficiency monitor read liveness, model and effort from that row and the log it names.
  done --as HARNESS:SESSION --id ID [--status done|stopped|handoff]
      checks the lock again, appends the agent's row with the end time and status to state/agents-history.tsv and
      removes it from state/active-agents (exit 2 when the id is not there). The status page and the efficiency
      monitor read finished agents from the history.
  prepare --worktree DIR
      the once-per-launch slot step (needs no lock): when DIR's node_modules was not installed from the current
      package-lock.json (no node_modules, no recorded hash, or a different one), runs `scripts/heavy-run.sh sh -c
      'npm ci --no-audit --no-fund && npm run deps:rebuild'` there with the output in node_modules/.cache/
      poutine-install.log, records the lock's sha256 in node_modules/.cache/poutine-lock-hash and prints
      "prepare: reinstalled"; otherwise prints "prepare: up to date". Exit 1 when the install fails (the hash is
      then not written). The scheduled-gate worktree runs it before a scheduled gate.
--as defaults to POUTINE_COORDINATOR. Run state: POUTINE_RUN_DIR, default runlib.DEFAULT_RUN_DIR."""
import datetime
import hashlib
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402


INSTALL = "npm ci --no-audit --no-fund && npm run deps:rebuild"


def lock_hash(worktree):
    with open(os.path.join(worktree, 'package-lock.json'), 'rb') as f: return hashlib.sha256(f.read()).hexdigest()


def lock_is_stale(worktree):
    """True when node_modules is missing or was not installed from the current package-lock.json."""
    cache = os.path.join(worktree, 'node_modules', '.cache', 'poutine-lock-hash')
    try:
        with open(cache, encoding='utf-8') as f: return f.read().strip() != lock_hash(worktree)
    except OSError: return True


def prepare(worktree, install=None):
    """Reinstall node_modules in worktree when the lock changed since the last install; returns the exit code."""
    if not lock_is_stale(worktree):
        print('prepare: up to date'); return 0
    cache = os.path.join(worktree, 'node_modules', '.cache')
    stamp = os.path.join(cache, 'poutine-lock-hash')
    digest = lock_hash(worktree)
    if os.path.exists(stamp): os.remove(stamp)       # a crashed install must not leave the old stamp
    os.makedirs(cache, exist_ok=True)
    install = install or default_install
    log = os.path.join(cache, 'poutine-install.log')
    rc = install(worktree, log)
    if rc != 0:
        print(f'prepare: install failed (exit {rc}); log {log}', file=sys.stderr); return 1
    os.makedirs(cache, exist_ok=True)                # npm ci replaces node_modules, so the cache dir is new
    with open(stamp, 'w', encoding='utf-8') as f: f.write(digest + '\n')
    print('prepare: reinstalled'); return 0


def default_install(worktree, log):
    with open(os.path.join(worktree, '.poutine-install.log'), 'w', encoding='utf-8') as out:   # npm ci deletes node_modules/.cache
        rc = subprocess.call(['scripts/heavy-run.sh', 'sh', '-c', INSTALL], cwd=worktree, stdout=out, stderr=subprocess.STDOUT)
    os.makedirs(os.path.dirname(log), exist_ok=True)
    os.replace(os.path.join(worktree, '.poutine-install.log'), log)
    return rc


def main(argv=None, now=None):
    ap = runlib.parser('launch.py', __doc__)
    sub = ap.add_subparsers(dest='step', required=True)
    b = sub.add_parser('before'); b.add_argument('--as', dest='identity')
    f = sub.add_parser('after'); f.add_argument('--as', dest='identity')
    for k in ('id', 'unit', 'model', 'effort', 'worktree', 'log'): f.add_argument('--' + k, required=True)
    f.add_argument('--harness', required=True, choices=runlib.HARNESSES)
    d = sub.add_parser('done'); d.add_argument('--as', dest='identity'); d.add_argument('--id', required=True)
    d.add_argument('--status', default='done', choices=runlib.END_STATUSES)
    pr = sub.add_parser('prepare'); pr.add_argument('--worktree', required=True)
    a = ap.parse_args(argv)
    if a.step == 'prepare': return prepare(os.path.abspath(a.worktree))
    try:
        run = runlib.check_layout(runlib.run_dir())
        runlib.check_lock(run, a.identity)
    except runlib.CheckFailed as e:
        print(e, file=sys.stderr); return e.code
    if a.step == 'before':
        print('launch: this coordinator holds the lock; launch'); return 0
    now = now or datetime.datetime.now(datetime.timezone.utc)
    if a.step == 'done':
        rc = done(run, a.id, a.status, now)
        runlib.rebuild_status_page(run)
        return rc
    if any(r['id'] == a.id for r in runlib.read_registry(run.active_agents)):
        print(f'launch: {a.id} is already in {run.active_agents}', file=sys.stderr); return 2
    launched = now.isoformat(timespec='seconds')
    log = runlib.resolved_agent_log(a.harness, a.id, a.log)
    row = {'id': a.id, 'unit': a.unit, 'harness': a.harness, 'model': a.model, 'effort': a.effort,
           'worktree': os.path.abspath(a.worktree), 'log': log, 'launched': launched, 'report': run.task(a.unit, 'report.md')}
    try: runlib.append_registry(run.active_agents, row)
    except ValueError as e:
        print(f'launch: {e}', file=sys.stderr); return 2
    print(f'launch: recorded {a.id} ({a.unit}, {a.harness} {a.model} {a.effort}) in {run.active_agents}')
    runlib.rebuild_status_page(run)
    return 0



def done(run, aid, status, now):
    rows = runlib.read_registry(run.active_agents)
    mine = [r for r in rows if r['id'] == aid]
    if not mine:
        print(f'launch: {aid} is not in {run.active_agents}', file=sys.stderr); return 2
    # history first: a crash between the two writes leaves the row in both, and the history row wins
    runlib.append_registry(run.agents_history, dict(mine[0], ended=now.isoformat(timespec='seconds'), status=status), runlib.HISTORY_COLUMNS)
    runlib.write_atomic(run.active_agents, runlib.registry_header() + ''.join(runlib.registry_line(r) for r in rows if r['id'] != aid))
    print(f'launch: {aid} ({mine[0]["unit"]}) ended {status}; moved to {run.agents_history}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
