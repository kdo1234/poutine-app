#!/usr/bin/env python3
"""claude-brief.py <unit id> [<previous unit id>] — writes brief.md in the unit's task folder (runlib.Run.task) for a task agent: the task rules,
the unit section from `unit.py brief` (any id of plan/units.tsv: a plan item, a part with its own and its sibling parts'
scopes, or a side batch with the item.md in its task folder), the plan slice path (not for a side batch), the code map, the previous
unit's handoff and the preflight notes.
Run state: POUTINE_RUN_DIR and the repo POUTINE_REPO, with the hard-coded defaults of runlib.py (hooks load no
shell profile), as run-check.py where prints them. The layout check runs first and stops it on old state."""
import datetime
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402
import unit  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
# The same ids the shell brief named: each one ends its tier.
TIER_END = ('38.1', '71', '89', '86', '102', '104')
# Trailers before this commit are grandfathered. The range matches the old brief writer.
GRANDFATHER_FROM = '3d17fb5e6'
FOLD_WIDTH = 120


def _py(*args):
    return subprocess.run([sys.executable, os.path.join(HERE, args[0]), *args[1:]], capture_output=True, text=True)


def _git(repo, *args):
    return subprocess.run(['git', '-C', repo, *args], capture_output=True, text=True)


def _fold_line(line, width):
    """One line wrapped like `fold -s -w`: break at the last space inside the width, and at the width when there is none."""
    pieces = []
    rest = line
    while len(rest) > width:
        window = rest[:width]
        cut = window.rfind(' ')
        if cut <= 0:
            pieces.append(rest[:width])
            rest = rest[width:]
        else:
            pieces.append(rest[:cut])
            rest = rest[cut + 1:]
    pieces.append(rest)
    return pieces


def fold_text(text, width=FOLD_WIDTH):
    """Short lines keep an 80-line read of the brief under about 8 KB (WF-BRIEF)."""
    out = []
    for line in runlib.split_lines(text):
        out.extend(_fold_line(line, width))
    return '\n'.join(out)


def _slice_path(stdout):
    """plan-slice.py prints "<path> <bytes> <md5> refs=...". The path may contain spaces."""
    m = re.match(r'^(.*?) \d+ [0-9a-f]{32} refs=', stdout.strip())
    return m.group(1) if m else None


def _skipped(path):
    """cut -f1,3, then tabs become ':' and newlines become spaces, first 800 characters. Empty and missing files are skipped."""
    try:
        if os.path.getsize(path) <= 0: return None
        text = open(path, encoding='utf-8').read()
    except OSError:
        return None
    rows = []
    for line in runlib.split_lines(text):
        fields = line.split('\t')
        rows.append(fields[0] + '\t' + fields[2] if len(fields) >= 3 else (fields[0] if fields else ''))
    shown = '\n'.join(rows).replace('\t', ':').replace('\n', ' ')[:800]
    return f'SKIPPED ITEMS: {shown}'


def _done_items(run, repo):
    try: grand = open(run.grandfathered, encoding='utf-8').read()
    except OSError as e:
        print(f'claude-brief.py: {e}', file=sys.stderr); return None
    log = _git(repo, 'log', f'{GRANDFATHER_FROM}..HEAD',
               '--format=%(trailers:key=Plan-Item-Done,valueonly,separator=%x20)')
    # A missing grandfather commit fails git log. The old brief kept going: the pipe's status was tr's.
    trailers = log.stdout.replace('\n', ' ').replace('\t', ' ')
    grand = grand.replace('\n', ' ').replace('\t', ' ')
    return 'DONE ITEMS:' + re.sub(r' +', ' ', f' {grand} {trailers} ')


def write_brief(uid, prev=''):
    run = runlib.start()
    repo = runlib.repo_dir()
    try: item, lines = unit.brief(run, uid)
    except unit.Refused as e:
        print(f'unit: {e}', file=sys.stderr); return 2
    sid = item or '-'
    task = run.task(uid)
    slice_path = os.path.join(task, 'item.md')
    if sid != '-':
        sliced = _py('plan-slice.py', run.plan_compact, sid)
        if sliced.returncode:
            print(f'slicer failed: {sliced.stdout}{sliced.stderr}', file=sys.stderr); return 1
        slice_path = _slice_path(sliced.stdout)
        if not slice_path or not os.path.isfile(slice_path) or os.path.getsize(slice_path) <= 0:
            print(f'no slice: {sliced.stdout}{sliced.stderr}', file=sys.stderr); return 1
    os.makedirs(task, exist_ok=True)
    cmid = uid if sid == '-' else sid
    cm_path = os.path.join(task, 'codemap.md')
    mapped = _py('codemap.py', cmid, slice_path, repo, cm_path, '4096')
    cm = cm_path if mapped.returncode == 0 and os.path.isfile(cm_path) and os.path.getsize(cm_path) > 0 else ''
    done = _done_items(run, repo)
    if done is None: return 1
    try: rules = open(run.task_rules, encoding='utf-8').read()
    except OSError as e:
        print(f'claude-brief.py: {e}', file=sys.stderr); return 1
    branch = _git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.strip()
    recent = _git(repo, 'log', '-12',
                  '--format=  %h %s | %(trailers:key=Plan-Item,key=Plan-Item-Done,valueonly,separator=%x2C)').stdout
    status = _git(repo, 'status', '--porcelain').stdout
    if status.strip():
        raw = ''.join(status.splitlines(keepends=True)[:20]).replace('\r\n', '\n').replace('\n', ';')
        tree = 'NOT clean: ' + raw
    else:
        tree = 'clean'
    stamp = datetime.datetime.now().astimezone().strftime('%Y-%m-%d %H:%M:%S %Z')
    body = [f'# Item {uid} brief (Claude Code run of the v4 plan, {stamp})', '', rules.rstrip('\n'), '',
            f'# Item {uid}',
            f'Repo {repo}, branch {branch} (never push). Python is {sys.executable}.',
            done]
    skipped = _skipped(run.skipped)
    if skipped: body.append(skipped)
    body.append('RECENT COMMITS:')
    if recent.endswith('\n'): body.append(recent[:-1])
    elif recent: body.append(recent)
    body.append(f'TREE: {tree}')
    body.append('')
    body.extend(lines)
    if sid != '-':
        size = os.path.getsize(slice_path)
        body.append('')
        body.append(f'PLAN SLICE for item {sid}: {slice_path} ({size} bytes). Search it for the item\'s line ("  {sid}. ") and the spec sections it names; read only those ranges. For anything missing read {run.plan_compact} and {run.plan_reference} (the full plan wins).')
    if uid in TIER_END:
        body.append(f'Item {uid} ends its tier: after it do the phase-end gate and commit (STANDING RULE S5 in the plan).')
    if prev:
        hand = run.task(prev, 'handoff.md')
        if os.path.isfile(hand) and os.path.getsize(hand) > 0:
            chunk = open(hand, 'rb').read(3000).decode('utf-8', errors='replace')
            body.append('')
            body.append(f'NOTES FROM THE PREVIOUS ITEM ({prev}):')
            body.extend(chunk.splitlines())
            if chunk.endswith(('\n', '\r\n')): body.append('')
    if cm:
        body.append('')
        body.append('CODE MAP (hints only, generated from plan text and git grep):')
        body.extend(open(cm, encoding='utf-8').read().splitlines())
    preflight = os.path.join(task, 'preflight.md')
    if os.path.isfile(preflight) and os.path.getsize(preflight) > 0:
        body.append('')
        body.append('PREFLIGHT NOTES (a reviewer checked this item against HEAD before you started; verify, the plan text wins):')
        body.extend(open(preflight, encoding='utf-8').read().splitlines())
    out = os.path.join(task, 'brief.md')
    text = fold_text('\n'.join(body) + '\n')
    with open(out, 'w', encoding='utf-8', newline='\n') as f: f.write(text)
    print(out)
    return 0


def main(argv=None):
    ap = runlib.parser('claude-brief.py', __doc__)
    ap.add_argument('id')
    ap.add_argument('previous', nargs='?')
    a = ap.parse_args(argv)
    return write_brief(a.id, a.previous or '')


if __name__ == '__main__':
    sys.exit(main())
