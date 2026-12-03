#!/usr/bin/env python3
"""efficiency-loop.py - the coordinator's 10-minute check, with no model.

Runs plan-status.py (rebuilds the status page) and agent-efficiency.py (nudge
state). Prints ACTION_REQUIRED SEAT <count> CONTINUE <id>, SEAT <count> START <id>,
DROPPED, NUDGE and FLAKE lines, and nothing when there is nothing to do. CONTINUE is a
unit the page calls started with no agent running and that has no active-agents row
whose session is still running. A finished session left in that file does not count.
It is printed ahead of START. session-monitor.py prints ACTION_REQUIRED CONTINUE
for that unit within 5 seconds, and again every minute, so it does not wait for this
loop. START names the first not-started unit on the status page. A
free seat with neither stays quiet. FLAKE names a new flake mail and one test path,
and it reprints until plan/units.tsv names that path. A unit in plan/after-all.txt
is proposed only when every other status-page row is done or dropped. 
  python3 scripts/run/efficiency-loop.py          # every 10 minutes, forever
  python3 scripts/run/efficiency-loop.py --once   # one check, for a test

Each pass starts the session viewer when 127.0.0.1:8765 is closed.

Run state: POUTINE_RUN_DIR, default runlib.DEFAULT_RUN_DIR. Debug lines go to
logs/efficiency-loop.log in the run dir, never to stdout.
"""
import datetime
import os
import re
import socket
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402

INTERVAL = 600
HERE = os.path.dirname(os.path.abspath(__file__))
SEAT_MAX = 6   # SEAT proposes a unit only while fewer than this many task agents run


def _registry_rows(active_text):
    """(id, unit, harness, log) for each active-agents row. The header and blank lines are skipped."""
    rows = []
    for line in active_text.splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        parts = line.split('\t')
        if len(parts) < 2:
            continue
        rows.append((
            parts[0].strip(),
            parts[1].strip(),
            parts[2].strip() if len(parts) > 2 else '',
            parts[6].strip() if len(parts) > 6 else '',
        ))
    return rows


def _running_rows(active_text):
    """rows whose session has not ended. A missing log still counts: the agent was just launched."""
    import runlib
    return [row for row in _registry_rows(active_text) if runlib.agent_still_running(row[2], row[0], row[3])]


def task_rows(active_text):
    """the number of task agents whose session has not ended. The header and blank lines are skipped."""
    return len(_running_rows(active_text))


PAUSED = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))), 'plan', 'paused.txt')


def paused_ids():
    """ids the owner paused (plan/paused.txt: one id per line, then a tab and the reason; # comments; a '*' line holds every not-started unit)"""
    try: lines = open(PAUSED, encoding='utf-8').read().splitlines()
    except OSError: return set()
    return {l.split('\t')[0].strip() for l in lines if l.strip() and not l.startswith('#')}


DROPPED = os.path.join(os.path.dirname(PAUSED), '..', 'state', 'dropped.tsv')


def new_drops():
    """units a merge dropped that have no fix unit yet (state/dropped.tsv rows in state "new")"""
    try: lines = open(DROPPED, encoding='utf-8').read().splitlines()
    except OSError: return []
    rows = [l.split('\t') for l in lines if l.strip() and not l.startswith('#')]
    return [r[0] for r in rows if len(r) >= 6 and r[5].strip() == 'new']


def dropped_ids():
    """ids the owner dropped (plan/units-dropped.txt: one id per line; # comments): never proposed, even on a stale page"""
    try: lines = open(os.path.join(os.path.dirname(PAUSED), 'units-dropped.txt'), encoding='utf-8').read().splitlines()
    except OSError: return set()
    return {l.strip() for l in lines if l.strip() and not l.startswith('#')}


def status_rows(html):
    """(status, id, phase) of each status-page row, in page order. A wide marker after <br> is not part of the phase."""
    return re.findall(
        r'<tr data-status="([^"]+)"><td class="nw">([^<]+)</td><td class="nw">([^<]*)(?:<br>[^<]*)?</td>',
        html or '')


def live_units(active_text):
    """unit ids with an active-agents row whose session has not ended."""
    return {row[1] for row in _running_rows(active_text)}


def hold():
    """(skip ids, paused tier labels), or None when a '*' line holds every proposal."""
    skip = paused_ids() | dropped_ids()
    if '*' in skip: return None
    tiers = {s[len('TIER '):] for s in skip if s.startswith('TIER ')}
    return skip, tiers


def eligible(uid, phase, skip, tiers):
    return uid not in skip and phase.removeprefix('Tier ') not in tiers


def after_all_ids():
    """ids in plan/after-all.txt. The loop proposes one only when every other row is done or dropped."""
    path = os.path.join(os.path.dirname(PAUSED), 'after-all.txt')
    try:
        lines = open(path, encoding='utf-8').read().splitlines()
    except OSError:
        return set()
    return {line.split('\t')[0].strip() for line in lines if line.strip() and not line.startswith('#')}


def others_unfinished(html, uid):
    """True when some other status-page row is neither done nor dropped."""
    return any(i != uid and status not in ('done', 'dropped') for status, i, _phase in status_rows(html))


def next_not_started(html):
    """the first not-started unit on the status page that the owner has not paused. The page is already in run order.

    A unit named in plan/after-all.txt is skipped while any other row is still unfinished.
    """
    held = hold()
    if held is None: return None  # the owner's hold: no new unit starts (a '*' line in plan/paused.txt)
    skip, tiers = held
    last = after_all_ids()
    found = [i for status, i, phase in status_rows(html) if status == 'not started' and eligible(i, phase, skip, tiers)]
    for uid in found:
        if uid in last and others_unfinished(html, uid):
            continue
        return uid
    return None


def stranded_ids(html, active_text):
    """units the page calls started with no agent running, that have no live active-agents row.

    A Done trailer is status done or committed, so it is not here. A '*' line holds every
    proposal. A paused or dropped id is not continued. A row whose session has ended does not keep
    the unit. A missing session stays running, so a just-launched agent is not started twice.
    """
    held = hold()
    if held is None: return []
    skip, tiers = held
    live = live_units(active_text)
    return [i for status, i, phase in status_rows(html)
            if status == 'started, no agent running' and i not in live and eligible(i, phase, skip, tiers)]


def next_continue(html, active_text):
    """the first stranded unit. CONTINUE beats START."""
    found = stranded_ids(html, active_text)
    return found[0] if found else None


CONTINUE_REPEAT = 60


def continue_alarms(ids, now, last, repeat=CONTINUE_REPEAT):
    """(lines, remembered print times). A stranded unit prints when it appears and every `repeat` seconds after.

    A unit that is no longer stranded is forgotten, so the next time it is stranded it prints at once.
    """
    lines, updated = [], dict(last)
    seen = set(ids)
    for uid in ids:
        prev = last.get(uid)
        if prev is None or now - prev >= repeat:
            lines.append(f'ACTION_REQUIRED CONTINUE {uid}')
            updated[uid] = now
    for uid in list(updated):
        if uid not in seen:
            del updated[uid]
    return lines, updated


_TEST_PATH = re.compile(r'(?:^|[\s`"\'(])([\w./-]+\.(?:test|spec)\.\w+)')


def is_flake_mail(name, text):
    """a tip-gate flake candidate, or an agent mail whose rerun passed with no code change."""
    if 'flake candidate: declare its FLAKE fix unit' in (text or ''):
        return True
    return '-flake-' in (name or '') and 'passed with no code change' in (text or '')


def flake_test_paths(text):
    """test and spec paths named in the mail, in order, once each."""
    return list(dict.fromkeys(_TEST_PATH.findall(text or '')))


def _read_mail(mail_dir):
    try:
        names = sorted(n for n in os.listdir(mail_dir) if n and not n.startswith('.'))
    except OSError:
        return None
    return names


def _write_seen(seen_path, names):
    os.makedirs(os.path.dirname(seen_path), exist_ok=True)
    with open(seen_path, 'w', encoding='utf-8') as fh:
        fh.write(''.join(n + '\n' for n in names))


def new_flake_lines(mail_dir, seen_path, units_text):
    """FLAKE <mail> <path> for a flake whose path is not already in units.tsv.

    The first call, when seen_path is missing, records every mail name and prints
    nothing, so mail already on disk is not reopened. A flake with a path still
    missing from units.tsv reprints on later calls. Other new mail is recorded and
    stays quiet. A flake that names no test path reprints the mail name, because
    there is no path to match in units.tsv.
    """
    names = _read_mail(mail_dir)
    if names is None:
        return []
    if not os.path.exists(seen_path):
        try:
            _write_seen(seen_path, names)
        except OSError:
            return []
        return []
    try:
        with open(seen_path, encoding='utf-8') as fh:
            seen = set(fh.read().splitlines())
    except OSError:
        seen = set()
    units = units_text or ''
    lines = []
    fresh = []
    for name in names:
        if name in seen:
            continue
        try:
            with open(os.path.join(mail_dir, name), encoding='utf-8') as fh:
                text = fh.read()
        except OSError:
            continue
        if not is_flake_mail(name, text):
            fresh.append(name)
            continue
        paths = flake_test_paths(text)
        pending = [p for p in paths if p not in units]
        if paths and not pending:
            fresh.append(name)
            continue
        if pending:
            lines.extend(f'FLAKE {name} {p}' for p in pending)
        else:
            lines.append(f'FLAKE {name}')
    if fresh:
        try:
            with open(seen_path, 'a', encoding='utf-8') as fh:
                for name in fresh:
                    if name not in seen:
                        fh.write(name + '\n')
        except OSError:  # best-effort: the seen-names cache is advisory
            pass
    return lines


def decide(active_text, html, efficiency_stdout):
    """the lines a monitor should print. Empty means stay quiet.

    CONTINUE names a stopped unit before START names a new one. A free seat with neither stays quiet.
    Zero agents is not a decide() line: the mail and gate monitor prints that the moment the file empties.
    """
    lines = []
    count = task_rows(active_text)
    if count < SEAT_MAX:
        cont = next_continue(html, active_text)
        if cont:
            lines.append(f'ACTION_REQUIRED SEAT {count} CONTINUE {cont}')
        else:
            nxt = next_not_started(html)
            if nxt:
                lines.append(f'SEAT {count} START {nxt}')
    for uid in new_drops():
        lines.append(f'DROPPED {uid}: start its fix unit now (state/dropped.tsv, rules/schedule.md "Dropped units")')
    for line in (efficiency_stdout or '').splitlines():
        if line.startswith('NUDGE '):
            lines.append(line)
    return lines


def run_dir():
    import runlib
    return runlib.run_dir()


def _run(script):
    return subprocess.run([sys.executable, os.path.join(HERE, script)], cwd=HERE,
                          capture_output=True, text=True)


VIEWER_DIR = os.path.expanduser('~/' + '.grok' + '/session-view')


def session_view_up(timeout=2):
    sock = socket.socket()
    sock.settimeout(timeout)
    try:
        sock.connect(('127.0.0.1', 8765))
        return True
    except OSError:
        return False
    finally:
        sock.close()


def ensure_session_view(popen=None, up=None):
    """Start the session viewer when 127.0.0.1:8765 is closed."""
    if (up or session_view_up)():
        return None
    serve = os.path.join(VIEWER_DIR, 'serve.py')
    if not os.path.isfile(serve):
        return None
    popen = popen or subprocess.Popen
    log = open(os.path.join(VIEWER_DIR, 'serve.log'), 'a', encoding='utf-8')
    try:
        return popen(
            [sys.executable, '-u', serve],
            cwd=VIEWER_DIR,
            stdout=log,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            start_new_session=True,
        )
    finally:
        log.close()


def once(run=None):
    ensure_session_view()
    run = run or run_dir()
    status = _run('plan-status.py')
    efficiency = _run('agent-efficiency.py')
    active_path = os.path.join(run, 'state', 'active-agents')
    html_path = os.path.join(run, 'logs', 'status.html')
    active = open(active_path, encoding='utf-8').read() if os.path.exists(active_path) else ''
    html = open(html_path, encoding='utf-8').read() if os.path.exists(html_path) else ''
    lines = decide(active, html, efficiency.stdout)
    units_path = os.path.join(run, 'plan', 'units.tsv')
    try:
        units_text = open(units_path, encoding='utf-8').read()
    except OSError:
        units_text = ''
    lines.extend(new_flake_lines(
        os.path.join(run, 'mail'), os.path.join(run, 'state', 'flake-seen.txt'), units_text))
    _log(run, status, efficiency, lines)
    if status.returncode:
        lines = lines + [f'ACTION_REQUIRED efficiency plan-status rc={status.returncode}']
    if efficiency.returncode:
        lines = lines + [f'ACTION_REQUIRED efficiency agent-efficiency rc={efficiency.returncode}']
    for line in lines:
        print(line, flush=True)
    return lines


def _log(run, status, efficiency, lines):
    try:
        os.makedirs(os.path.join(run, 'logs'), exist_ok=True)
        path = os.path.join(run, 'logs', 'efficiency-loop.log')
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        shown = ' | '.join(lines) if lines else 'quiet'
        with open(path, 'a', encoding='utf-8') as fh:
            fh.write(f'{stamp} plan-status={status.returncode} agent-efficiency={efficiency.returncode} {shown}\n')
    except OSError:  # best-effort: the loop log is advisory
        pass


def main(argv=None):
    ap = runlib.parser('efficiency-loop.py', __doc__)
    ap.add_argument('--once', action='store_true', help='run one round and exit')
    once_only = ap.parse_args(argv).once
    if not once_only:
        time.sleep(INTERVAL)
    while True:
        try:
            once()
        except Exception as exc:
            print(f'ACTION_REQUIRED efficiency loop {exc}', flush=True)
        if once_only:
            return 0
        time.sleep(INTERVAL)


if __name__ == '__main__':
    sys.exit(main())
