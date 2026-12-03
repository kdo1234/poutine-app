"""Wait for a process to exit or a line to appear. The Mac runner remains scripts/dev/wait-for.sh.

Windows bash cannot probe a pid (its kill terminates, or misses a pid this process did not start).
This file is that contract: exit 0 when the wait ends, 1 at the time limit, 64 on usage.
"""
import os
import re
import sys
import time

_SCRIPTS = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
if _SCRIPTS not in sys.path:
    sys.path.insert(0, _SCRIPTS)
from heavy_run import alive as _alive

_DIGITS = re.compile(r'^[0-9]+$')
_DEFAULT_SHOW = r'^(started|PASS|FAIL|SKIP|stalled)|rc=|heavy-run: waiting'


def _fail(message):
    print(f'wait-for: {message}', file=sys.stderr)
    return 64


def _parse(argv):
    pid = line = path = limit = None
    step = 10
    every = 300
    show = _DEFAULT_SHOW
    index = 0
    while index < len(argv):
        key = argv[index]
        needs = key in ('--pid', '--line', '--file', '--max', '--step', '--every', '--show')
        if not needs:
            return _fail(f'unknown argument {key}'), None
        if index + 1 >= len(argv):
            return _fail(f'{key} needs a value'), None
        value = argv[index + 1]
        if key == '--pid':
            pid = value
        elif key == '--line':
            line = value
        elif key == '--file':
            path = value
        elif key == '--max':
            limit = value
        elif key == '--step':
            step = value
        elif key == '--every':
            every = value
        else:
            show = value
        index += 2
    if limit is None or not _DIGITS.fullmatch(limit):
        return _fail('--max <seconds> is required'), None
    if pid is not None:
        if not _DIGITS.fullmatch(pid):
            return _fail('--pid takes a number'), None
        if int(pid) == os.getpid():
            return _fail('refusing to wait on itself'), None
        what = f'process {pid} exited'
    elif line and path:
        what = f"'{line}' appeared in {path}"
    else:
        print('usage: wait-for --pid <pid> --max <s> | wait-for --line <regex> --file <path> --max <s>', file=sys.stderr)
        return 64, None
    try:
        shown = re.compile(show)
        sought = re.compile(line) if line else None
    except re.error as error:
        return _fail(str(error)), None
    return 0, {
        'pid': int(pid) if pid is not None else None,
        'line': sought,
        'path': path,
        'max': int(limit),
        'step': int(step),
        'every': int(every),
        'show': shown,
        'what': what,
    }


def _follow(state, final):
    path = state['path']
    if not path or not os.path.isfile(path):
        return
    size = os.path.getsize(path)
    if size < state['off']:
        state['off'] = 0
    if size <= state['off']:
        return
    with open(path, 'rb') as handle:
        handle.seek(state['off'])
        data = handle.read(size - state['off'])
    if not final and b'\n' not in data:
        return
    if not final:
        data = data[:data.rfind(b'\n') + 1]
    for found in data.decode('utf-8', 'replace').splitlines():
        if state['show'].search(found):
            print(found[:300], flush=True)
    state['off'] += len(data)


def _ready(state):
    if state['pid'] is not None:
        return not _alive(state['pid'])
    path = state['path']
    if not path or not os.path.isfile(path):
        return False
    with open(path, 'rb') as handle:
        text = handle.read().decode('utf-8', 'replace')
    return state['line'].search(text) is not None


def main(argv):
    sys.stdout.reconfigure(newline='\n')
    code, state = _parse(argv)
    if state is None:
        return code
    state['off'] = 0
    if state['path'] and os.path.isfile(state['path']):
        state['off'] = os.path.getsize(state['path'])
    start = int(time.time())
    last = start
    while True:
        _follow(state, False)
        if _ready(state):
            _follow(state, True)
            print(f"wait-for: {state['what']} after {int(time.time()) - start}s", flush=True)
            return 0
        elapsed = int(time.time()) - start
        if elapsed >= state['max']:
            print(f"wait-for: time limit {state['max']}s reached; not yet: {state['what']}", flush=True)
            return 1
        now = int(time.time())
        if state['pid'] is not None and now - last >= state['every']:
            print(f"wait-for: still waiting after {now - start}s (limit {state['max']}s): {state['what']}", flush=True)
            last = now
        time.sleep(state['step'])


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
