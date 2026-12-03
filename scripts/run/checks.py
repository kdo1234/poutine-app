"""checks.py - the path check ("Keeping old and new apart" in the layout proposal).

path check: no run script, agent definition, commit hook or copied run file still names the old folder."""
import os
import re

import pathmap
import runlib

SESSION_TEMP_RX = re.compile(r'/private/tmp/claude-\d+')
# scripts/run files that must name the old folder, with the reason
PATH_ALLOWED = {
    'scripts/run/pathmap.py': 'the old-path map: it matches old paths, so it spells the old folder',
}
MAX_TEXT = 4 << 20


# ------------------------------------------------------------------ paths
def _text(path):
    try:
        if os.path.getsize(path) > MAX_TEXT: return None
        with open(path, 'rb') as f: data = f.read()
        return data.decode('utf-8')
    except (OSError, UnicodeDecodeError):
        return None


def scan(path, rx_list):
    """[(line number, line)] of the lines matching any regex"""
    text = _text(path)
    if text is None or not any(rx.search(text) for rx in rx_list): return []
    return [(n, l.strip()[:160]) for n, l in enumerate(runlib.split_lines(text), 1) if any(rx.search(l) for rx in rx_list)]


def scan_text(text):
    """the lines of text that name the old folder"""
    return [l.strip()[:160] for l in runlib.split_lines(text) if pathmap.OLD_PATH_RX.search(l)]


def _slash(rel):
    """Forward slashes, so a skip regex written with / matches on Windows too."""
    return rel.replace('\\', '/')


def walk(top, skip_dir=lambda rel: False):
    for d, dirs, files in os.walk(top):
        rel_d = _slash(os.path.relpath(d, top))
        dirs[:] = sorted(x for x in dirs if not skip_dir(_slash(os.path.normpath(os.path.join(rel_d, x)))))
        for f in sorted(files):
            p = os.path.join(d, f)
            if os.path.isfile(p) and not os.path.islink(p): yield p


RUN_TEXT = ('rules', 'plan', 'state', 'tasks', 'mail', 'ledger.md', 'escalations.txt')


def run_text_files(root):
    """the copied run files the path check (and the cutover's rewrite) reads: everything but logs/, archive/,
    gate-wt/, tools/, each task's scratch folder tasks/<id>/tmp/ and build folders (pathmap.BUILD_DIRS)"""
    for top in RUN_TEXT:
        p = os.path.join(root, top)
        if os.path.isfile(p): yield p
        elif os.path.isdir(p):
            yield from walk(p, lambda rel: (top == 'tasks' and bool(re.fullmatch(r'[^/]+/tmp', rel)))
                            or os.path.basename(rel) in pathmap.BUILD_DIRS)


def repo_files(repo):
    for top in ('scripts/run', '.claude/agents', '.grok/agents'):
        p = os.path.join(repo, top)
        if os.path.isdir(p): yield from walk(p, lambda rel: rel == '__pycache__' or rel.endswith('/__pycache__'))


def path_check(repo=None, run=None, extra=()):
    """problems: file:line for each old-folder path (and, in scripts/run, each Claude session temp path)"""
    problems = []
    if repo:
        for p in repo_files(repo):
            rel = runlib.posix_rel(p, repo)
            if any(rel == a or (a.endswith('/') and rel.startswith(a)) for a in PATH_ALLOWED): continue
            problems += [f'{rel}:{n}: {l}' for n, l in scan(p, [pathmap.OLD_PATH_RX, SESSION_TEMP_RX])]
    if run:
        for p in run_text_files(run):
            problems += [f'{runlib.posix_rel(p, run)}:{n}: {l}' for n, l in scan(p, [pathmap.OLD_PATH_RX])]
    for p in extra:
        problems += [f'{p}:{n}: {l}' for n, l in scan(p, [pathmap.OLD_PATH_RX])]
    return problems
