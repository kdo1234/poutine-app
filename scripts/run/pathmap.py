"""pathmap.py - the one map from the old run layout (the Grok CLI's config folder) to the layout-2 run dir, and back.

The run's path and id checks (checks.py, run-check.py) read it; the cutover that moved the files is done and its scripts are gone.
This is the only file in scripts/run/ that names the old folder (run-check.py paths allows it by name).

forward(rel) maps a path relative to the old folder to one relative to the run dir; reverse(rel) undoes it.
A path that has no home in the new layout maps into the cutover's snapshot, archive/<snapshot>/<rel>."""
import os
import re

OLD_DIR_NAME = '.grok'
OLD_ROOT_FORMS = ('~/' + OLD_DIR_NAME, '$HOME/' + OLD_DIR_NAME, '${HOME}/' + OLD_DIR_NAME)
# The folder name ends where a name character does not follow: a slash, a quote, a space, punctuation (a sentence
# dot too) or the end of the line. ~/.grok-x and ~/.grok.d are other folders.
_ROOT_END = r'(?![\w-]|\.[\w-])'
# The path check: any of these left in a run script or copied run file is a path into the old layout.
OLD_PATH_RX = re.compile(r'(?:~|\$HOME|\$\{HOME\}|/Users/[^/\s]+)/\.grok' + _ROOT_END)
# Never copied by the snapshot: gate snapshots and old git worktrees (they break when moved). Under tmp/ no build
# folder is copied either, and the path check and the rewrite skip build folders anywhere.
NEVER_COPIED = ('gate-wt', 'worktrees')
BUILD_DIRS = ('node_modules', '.build', 'DerivedData')

# Old file -> new file. The rules files are joined into rules/task-rules.md (TASK_RULES_PARTS).
FILES = {
    'briefs/units.tsv': 'plan/units.tsv',
    'briefs/run-order.txt': 'plan/run-order.txt',
    'briefs/item-titles.tsv': 'plan/item-titles.tsv',
    'plan-v4-items.tsv': 'plan/plan-v4-items.tsv',
    'grokbot-plan-v4-compact.txt': 'plan/grokbot-plan-v4-compact.txt',
    'grokbot-plan-v4-reference.txt': 'plan/grokbot-plan-v4-reference.txt',
    'plan-done-grandfathered.txt': 'plan/plan-done-grandfathered.txt',
    'plan-skipped.txt': 'plan/plan-skipped.txt',
    'briefs/slots.tsv': 'state/slots.tsv',
    'briefs/active-agents.txt': 'state/active-agents',
    'briefs/gate-commits.txt': 'state/gate-commits.txt',
    'briefs/merge-notes.txt': 'state/merge-notes.txt',
    'briefs/merge-history.txt': 'state/merge-history.txt',
    'briefs/effort.tsv': 'state/effort.tsv',
    'tmp/parent/nudge-state.json': 'state/nudge-state.json',
    'briefs/RULES.md': 'rules/task-rules.md',
    'briefs/task-common.md': 'rules/task-rules.md',
    'briefs/schedule.md': 'rules/schedule.md',
    'briefs/merge-agent.md': 'rules/merge-agent.md',
    'briefs/effort.md': 'rules/effort.md',
    'followups.md': 'ledger.md',
    'escalate.txt': 'escalations.txt',
}
TASK_RULES_PARTS = ('briefs/RULES.md', 'briefs/task-common.md')
TASK_RULES_MARK = '<!-- part: {} -->'
# Files the cutover does not copy as they are: it writes their new form itself.
CONVERTED = {'briefs/active-agents.txt'} | set(TASK_RULES_PARTS)
REVERSE_FILES = {v: k for k, v in FILES.items() if k not in TASK_RULES_PARTS[1:]}

# Old scripts -> their replacement in the pinned tools worktree. The cutover retires each old copy (*.retired).
SCRIPTS = {
    'bin/plan-status.py': 'scripts/run/plan-status.py',
    'bin/test_plan_status.py': 'scripts/run/test_plan_status.py',
    'bin/overlap-check.py': 'scripts/run/overlap-check.py',
    'bin/agent-efficiency.py': 'scripts/run/agent-efficiency.py',
    'bin/claude-brief.sh': 'scripts/run/claude-brief.py',
    'bin/followups-collect.py': 'scripts/run/followups-collect.py',
    'bin/codemap.py': 'scripts/run/codemap.py',
    'bin/plan-deps.py': 'scripts/run/plan-deps.py',
    'plan-slice.py': 'scripts/run/plan-slice.py',
    'tmp/merge/wordmerge.py': 'scripts/run/wordmerge.py',
    'tmp/merge/insmerge.py': 'scripts/run/insmerge.py',
    # duplicates of scripts/dev: deleted, not ported
    'bin/tsrefs': 'scripts/dev/tsrefs.mjs',
    'bin/tsrefs.mjs': 'scripts/dev/tsrefs.mjs',
    'bin/swiftrefs': 'scripts/dev/swiftrefs.mjs',
    'bin/swiftrefs.mjs': 'scripts/dev/swiftrefs.mjs',
    'bin/union-conflicts.py': 'scripts/dev/union-conflicts.mjs',
    'bin/pick-gate-commits.sh': 'scripts/dev/pick-gate-commits.sh',
    'bin/wait-for': 'scripts/dev/wait-for.sh',
    'bin/gate-why.sh': 'scripts/dev/gate-why.mjs',
    'bin/wait-loop-guard.py': 'scripts/dev/wait-loop-guard.mjs',
}
REVERSE_SCRIPTS = {}
for _k, _v in SCRIPTS.items(): REVERSE_SCRIPTS.setdefault(_v, _k)
DIRS = {'slices': 'plan/slices', 'gate-wt': 'gate-wt', 'bin': 'tools/scripts/run', 'tmp': 'logs'}

TASK_KINDS = ('handoff', 'report', 'codemap', 'item', 'brief', 'preflight')
IN_BRIEFS = ('item', 'brief', 'preflight')
_ID = r'<[^<>/]+>|\$\{?\w+\}?|\*|[A-Za-z0-9.]+?'
TASK_FILE_RX = re.compile(rf'^(?:(briefs)/)?({"|".join(TASK_KINDS)})-({_ID})(-[\w.-]+)?\.md$')
NEW_TASK_FILE_RX = re.compile(rf'^tasks/({_ID[:-1]})/({"|".join(TASK_KINDS)})(-[\w.-]+)?\.md$')
TEMPLATE_RX = re.compile(r'^(<[^<>/]+>|\$\{?\w+\}?|\*)$')


def task_file(rel):
    """(kind, id, suffix) of an old task file path, else None"""
    m = TASK_FILE_RX.match(rel)
    if not m: return None
    briefs, kind, uid, suffix = m.groups()
    if bool(briefs) != (kind in IN_BRIEFS): return None
    return kind, uid, suffix or ''


class PathMap:
    """forward and reverse maps for one cutover: snapshot names archive/<snapshot>/, is_task(name) says which
    tmp/<name> folders belong to a task (declared units and ids of task files)"""
    def __init__(self, snapshot, is_task=lambda name: False):
        self.archive = f'archive/{snapshot}'
        self.is_task = is_task

    def forward(self, rel):
        rel = rel.strip('/')
        if not rel: return ''
        t = task_file(rel)
        if t:
            kind, uid, suffix = t
            return f'tasks/{uid}/{kind}{suffix}.md'
        if rel in SCRIPTS: return 'tools/' + SCRIPTS[rel]
        if rel in FILES: return FILES[rel]
        head, _, rest = rel.partition('/')
        if head == 'tmp' and rest:
            name, _, tail = rest.partition('/')
            if self.is_task(name) or TEMPLATE_RX.match(name):
                return f'tasks/{name}/tmp' + (f'/{tail}' if tail else '')
            return f'logs/{rest}'
        if head == 'bin' and rest: return f'{self.archive}/{rel}'
        if head in DIRS: return DIRS[head] + (f'/{rest}' if rest else '')
        return f'{self.archive}/{rel}'

    def reverse(self, rel):
        """the old path of a new one, or None when it has no old home (a file only the new layout has)"""
        rel = rel.strip('/')
        if not rel: return ''
        m = NEW_TASK_FILE_RX.match(rel)
        if m:
            uid, kind, suffix = m.groups()
            return ('briefs/' if kind in IN_BRIEFS else '') + f'{kind}-{uid}{suffix or ""}.md'
        m = re.match(r'^tasks/([^/]+)/tmp(?:/(.*))?$', rel)
        if m: return f'tmp/{m.group(1)}' + (f'/{m.group(2)}' if m.group(2) else '')
        if rel.startswith('tools/') and rel[6:] in REVERSE_SCRIPTS: return REVERSE_SCRIPTS[rel[6:]]
        if rel in REVERSE_FILES: return REVERSE_FILES[rel]
        if rel == self.archive: return ''
        if rel.startswith(self.archive + '/'): return rel[len(self.archive) + 1:]
        head, _, rest = rel.partition('/')
        if head == 'logs':
            if not rest or rest.split('/')[0] in ('agents', 'status.md', 'cutover-manifest.json'): return None
            return f'tmp/{rest}'
        for old, new in DIRS.items():
            if rel == new or rel.startswith(new + '/'): return old + rel[len(new):]
        return None


_TAIL = r'((?:/[^\s\'"`()\[\],;:|&]*)?)'


def _root_rx(roots):
    alts = sorted({r for r in roots if r}, key=len, reverse=True)
    return re.compile('(' + '|'.join(re.escape(r) for r in alts) + ')' + _ROOT_END + _TAIL)


def _split_tail(tail):
    """the path part of a matched tail and what follows it (sentence dots, a trailing slash)"""
    body = tail[1:]
    path = body.rstrip('./')
    if not path:
        return '', tail
    return path, body[len(path):]


def rewrite_forward(text, pm, new_root, old_roots):
    """every old-folder path in text, rewritten to new_root (an absolute path, or a shell expression)"""
    rx = _root_rx(old_roots)

    def sub(m):
        path, trail = _split_tail(m.group(2))
        new = pm.forward(path)
        return new_root + (f'/{new}' if new else '') + trail
    return rx.sub(sub, text)


def rewrite_reverse(text, pm, new_root, old_root=OLD_ROOT_FORMS[0]):
    """every new_root path in text that has an old home, rewritten to old_root"""
    rx = _root_rx([new_root])

    def sub(m):
        path, trail = _split_tail(m.group(2))
        old = pm.reverse(path)
        if old is None: return m.group(0)
        return old_root + (f'/{old}' if old else '') + trail
    return rx.sub(sub, text)


def old_roots(src):
    """the spellings of the old folder: ~ and $HOME forms, the expanded home path and the source dir itself"""
    return list(OLD_ROOT_FORMS) + [os.path.join(os.path.expanduser('~'), OLD_DIR_NAME), os.path.abspath(src)]
