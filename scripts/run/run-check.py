#!/usr/bin/env python3
"""run-check.py CHECK ... - the run's guards, one command each; exit 0 passes, anything else names the check.

  where                       print the run dir and repo these scripts use (POUTINE_RUN_DIR, POUTINE_REPO or
                              the hard-coded defaults; hooks load no shell profile)
  layout [--no-tools]         LAYOUT holds 2, no old-layout file beside it, and the pinned tools worktree
                              (<run>/tools) is at the tip of fix/review-findings (exit 3)
  lock --as HARNESS:SESSION   state/coordinator.lock names this coordinator; the launch, merge and push steps
                              run it first (exit 4). --as defaults to POUTINE_COORDINATOR
  lock-take --as HARNESS:SESSION [--replace HARNESS:SESSION]
                              write state/coordinator.lock for this coordinator; a lock held by another one is
                              replaced only when --replace names it, after the owner confirmed it ended (exit 4)
  paths [--repo] [FILE...]    no old-folder path in scripts/run and the agent definitions (--repo), in the copied
                              run files, or in FILE (exit 6)
Run state: POUTINE_RUN_DIR, default runlib.DEFAULT_RUN_DIR (run-check.py where prints it)."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import checks  # noqa: E402
import runlib  # noqa: E402


def main(argv=None):
    ap = runlib.parser('run-check.py', __doc__)
    sub = ap.add_subparsers(dest='check', required=True)
    sub.add_parser('where')
    lp = sub.add_parser('layout'); lp.add_argument('--no-tools', action='store_true')
    kp = sub.add_parser('lock'); kp.add_argument('--as', dest='identity')
    tp = sub.add_parser('lock-take'); tp.add_argument('--as', dest='identity', required=True); tp.add_argument('--replace')
    pp = sub.add_parser('paths'); pp.add_argument('--repo', action='store_true'); pp.add_argument('files', nargs='*', type=runlib.path_arg)
    a = ap.parse_args(argv)
    root, repo = runlib.run_dir(), runlib.repo_dir()
    if a.check == 'where':
        print(f'run dir {root}\nrepo {repo}'); return 0
    try:
        if a.check == 'layout':
            runlib.check_layout(root, repo, tools=not a.no_tools)
            print(f'layout check: {root} is layout {runlib.LAYOUT_VERSION}' + ('' if a.no_tools else ', tools at the tip')); return 0
        run = runlib.check_layout(root, repo, tools=False)
        if a.check == 'lock':
            lock = runlib.check_lock(run, a.identity)
            print(f'coordinator.lock check: held by {lock["harness"]}:{lock["session"]}'); return 0
        if a.check == 'lock-take':
            previous = runlib.take_lock(run, a.identity, a.replace)
            print(f'coordinator.lock take: {a.identity} holds the run' + (f' (was {previous})' if previous and previous != a.identity else '')); return 0
        problems = checks.path_check(repo=repo if a.repo else None, run=root, extra=a.files)
        code, name = 6, 'path'
        for p in problems: print(f'{name} check: {p}', file=sys.stderr)
        if problems: return code
        print(f'{name} check: passed'); return 0
    except runlib.CheckFailed as e:
        print(e, file=sys.stderr); return e.code


if __name__ == '__main__':
    sys.exit(main())
