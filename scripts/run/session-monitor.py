#!/usr/bin/env python3
"""session-monitor.py - the coordinator's fast monitor. Quiet until something needs a turn.

Prints a failed commit-gate line, a new escalations.txt line, a new mail file, and
ACTION_REQUIRED zero agents when the running-agent list becomes empty. A unit the
status page calls started with no agent running, with no active-agents row whose
session is still running, prints ACTION_REQUIRED CONTINUE <id> on the next poll and
again every minute until an agent is recorded. A finished session left in that file
does not count. Polls every 5 seconds. Does not start a model.

  python3 scripts/run/session-monitor.py
"""
import importlib.machinery
import importlib.util
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import runlib  # noqa: E402

POLL = 5


def load_loop():
    path = os.path.join(HERE, 'efficiency-loop.py')
    loader = importlib.machinery.SourceFileLoader('efficiency_loop_monitor', path)
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(mod)
    return mod


def gate_log(repo):
    gate = subprocess.check_output(
        ['git', '-C', repo, 'rev-parse', '--git-path', 'gate-mode.log'], text=True).strip()
    if not os.path.isabs(gate):
        gate = os.path.join(repo, gate)
    return gate


def size(path):
    try:
        return os.path.getsize(path)
    except OSError:
        return 0


def agent_count(path):
    try:
        text = open(path, encoding='utf-8').read()
    except OSError:
        return None
    count = 0
    for line in text.splitlines():
        if line.strip() and not line.lstrip().startswith('#') and len(line.split('\t')) >= 2:
            count += 1
    return count


def read(path):
    try:
        return open(path, encoding='utf-8', errors='replace').read()
    except OSError:
        return ''


def main(argv=None):
    runlib.parser('session-monitor.py', __doc__).parse_args(argv)
    loop = load_loop()
    run = runlib.run_dir()
    repo = runlib.repo_dir()
    gate = gate_log(repo)
    esc = os.path.join(run, 'escalations.txt')
    mail = os.path.join(run, 'mail')
    active = os.path.join(run, 'state', 'active-agents')
    html_path = os.path.join(run, 'logs', 'status.html')
    esc_pos = size(esc)
    gate_pos = size(gate)
    seen = set(os.listdir(mail)) if os.path.isdir(mail) else set()
    prev = agent_count(active)
    alarms = {}
    if prev == 0:
        print('ACTION_REQUIRED zero agents', flush=True)
    while True:
        if size(esc) > esc_pos:
            with open(esc, encoding='utf-8', errors='replace') as fh:
                fh.seek(esc_pos)
                for line in fh:
                    line = line.strip()
                    if line:
                        print('ESC ' + line[:300], flush=True)
                esc_pos = fh.tell()
        elif size(esc) < esc_pos:
            esc_pos = 0
        if os.path.isdir(mail):
            now_names = set(os.listdir(mail))
            for name in sorted(now_names - seen):
                if not name.startswith('.'):
                    print('MAIL ' + name, flush=True)
            seen = now_names
        if size(gate) > gate_pos:
            with open(gate, encoding='utf-8', errors='replace') as fh:
                fh.seek(gate_pos)
                for line in fh:
                    if 'rc=' in line and 'rc=0' not in line:
                        print('GATE ' + line.strip()[:300], flush=True)
                gate_pos = fh.tell()
        elif size(gate) < gate_pos:
            gate_pos = 0
        count = agent_count(active)
        if count == 0 and prev != 0:
            print('ACTION_REQUIRED zero agents', flush=True)
        if count is not None:
            prev = count
        lines, alarms = loop.continue_alarms(
            loop.stranded_ids(read(html_path), read(active)), time.time(), alarms)
        for line in lines:
            print(line, flush=True)
        time.sleep(POLL)


if __name__ == '__main__':
    main()
