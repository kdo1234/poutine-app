#!/usr/bin/env python3
"""overlap-check.py <id>... - before starting a task, list the running or unmerged branches whose own code changes
touch the files the task is expected to touch. Expected files: paths named in the task's spec (tasks/<id>/item.md),
its follow-up ledger lines, its plan line and its code map (tasks/<id>/codemap.md). Branch files: each branch's diff from
fix/review-findings plus uncommitted changes, minus files changed by the gate commits (shared by every branch) and
minus docs/, config/ lists and generated files (the merge agent unions those). Prints CLEAR or the overlaps.
Shapes (plan/units.tsv): a wide unit is refused (exit 3, a REFUSED line) while another wide unit is running
(state/active-agents), and a unit is refused beside a running unit of the other shape when their files overlap: a wide
unit's files are the lines under `## Files` in its tasks/<id>/item.md (its expected files when it has none), a narrow
unit's are its expected files. Run state: POUTINE_RUN_DIR (runlib)."""
import os, re, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402
ap = runlib.parser('overlap-check.py', __doc__)
ap.add_argument('ids', nargs='*', metavar='id', help='unit ids to check')
IDS = ap.parse_args().ids
RUN = runlib.start(); R = runlib.repo_dir(); BASE = runlib.BASE
SKIP = re.compile(r'^(docs/|config/|.*\.generated\.|ios/App/App/App/public|AGENTS\.md|CLAUDE\.md|README|'
                  r'src/tests/(principleRatchets|concernOwners|sourceReadingTestsPolicy)\.test\.ts$|(?:scripts/lib/slowTests))')
PATH = re.compile(r'\b((?:src|electron|swift|ios|mac|scripts|tests|shared|kinds)/[\w./-]+\.\w+)')
_WIDE_RUN = re.compile(r'[\w./-]+')


def _wide_paths(text):
    """Runs of word, dot, slash and dash with a slash that has a character on each side.

    Same hits as the old two-quantifier search. That pattern's quantifiers both ate slashes.
    """
    return [m.group(0) for m in _WIDE_RUN.finditer(text) if '/' in m.group(0)[1:-1]]
git = lambda cwd, *a: subprocess.run(['git', '-C', cwd, *a], capture_output=True, text=True).stdout
gate = set()
for l in runlib.read_lines(RUN.gate_commits):
    if l.strip() and not l.startswith('#'): gate |= set(git(R, 'show', '--name-only', '--format=', l.split()[0]).split())

def expected(i):
    text = ''
    f = RUN.task(i, 'item.md')
    if os.path.exists(f): text += open(f, encoding='utf-8').read()
    f = RUN.task(i, 'codemap.md')
    if os.path.exists(f):  # only the map's file guesses: its "Concern owners" list is the same for every unit
        text += ''.join(m.group(1) for m in re.finditer(r'^## Likely (?:files|tests)\n(.*?)(?=(?:^## )|\Z)', open(f, encoding='utf-8').read(), re.M | re.S))
    plan = '\n'.join(runlib.read_lines(RUN.plan_compact))
    m = re.search(rf'^  {re.escape(i)}\. .*$', plan, re.M)
    if m: text += m.group(0)
    text += '\n'.join(l for l in runlib.read_lines(RUN.ledger) if re.search(rf'→ {re.escape(i)}\b', l))
    return {p.rstrip('.,:;)') for p in PATH.findall(text) if not SKIP.match(p)}

def branches():
    out = {}
    # One read of the whole base. An 800-subject window left landed branches such as
    # fix-capture-desktop looking unmerged.
    merged_subjects = set(runlib.split_lines(git(R, 'log', '--format=%s', BASE)))
    for block in git(R, 'worktree', 'list', '--porcelain').split('\n\n'):
        p = re.search(r'^worktree (.+)$', block, re.M); b = re.search(r'^branch refs/heads/(.+)$', block, re.M)
        if not (p and b) or '/gate-wt/' in p.group(1) or b.group(1) == BASE: continue
        w = p.group(1); base = git(w, 'merge-base', 'HEAD', BASE).strip()
        if not base or git(w, 'rev-parse', 'HEAD').strip() == base and not git(w, 'status', '--short', '--untracked-files=no').strip(): continue
        files = set(git(w, 'diff', '--name-only', base).split()) | set(git(w, 'diff', '--name-only', '--cached').split()) | set(git(w, 'diff', '--name-only').split())
        own = {f for f in files if f not in gate and not SKIP.match(f)}
        # A branch whose own commits are all on fix/review-findings already (merged as copies, matched
        # by subject) and has no uncommitted work no longer competes.
        mine = [s for s in runlib.split_lines(git(w, 'log', '--format=%s', f'{base}..HEAD')) if s]
        if mine and all(s in merged_subjects for s in mine) and not git(w, 'status', '--short', '--untracked-files=no').strip(): continue
        if own: out[b.group(1)] = own
    return out

def wide_files(i):
    f = RUN.task(i, 'item.md')
    m = re.search(r'^## Files\s*\n(.*?)(?=(?:^## )|\Z)', open(f, encoding='utf-8').read(), re.M | re.S) if os.path.exists(f) else None
    got = {p.rstrip('.,:;)') for p in _wide_paths(m.group(1))} if m else set()
    return got or expected(i)

def shape_refusals(i, units):
    mine = units.get(i)
    running = [r['unit'] for r in runlib.read_registry(RUN.active_agents) if r['unit'] != i and r['unit'] in units]
    out = []
    if mine and mine.wide:
        out += [f'{i}: REFUSED, wide unit {w} is running (one wide unit at a time)' for w in running if units[w].wide]
    for r in running:
        if bool(mine and mine.wide) == units[r].wide: continue
        wide_id, narrow_id = (i, r) if mine and mine.wide else (r, i)
        shared = sorted(wide_files(wide_id) & (expected(narrow_id) if narrow_id == i else wide_files(narrow_id)))
        if shared: out.append(f'{i}: REFUSED, narrow {narrow_id} shares files with wide {wide_id}: {", ".join(shared[:4])}{"…" if len(shared) > 4 else ""}')
    return out

units, _ = runlib.parse_units(RUN.units)
refused = [l for i in IDS for l in shape_refusals(i, units)]
for l in refused: print(l)
if refused: sys.exit(3)
br = branches()
for i in IDS:
    exp = expected(i)
    hits = {b: sorted(exp & f) for b, f in br.items() if exp & f}
    # also a directory-level match for paths named as folders in the spec
    if not exp: print(f'{i}: no files named in its spec/plan/ledger; check by hand'); continue
    if not hits: print(f'{i}: CLEAR ({len(exp)} named files, no running/unmerged branch touches them)'); continue
    print(f'{i}: OVERLAP with ' + '; '.join(f'{b} ({len(v)}: {", ".join(v[:4])}{"…" if len(v) > 4 else ""})' for b, v in hits.items()))
