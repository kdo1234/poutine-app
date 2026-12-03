"""runlib.py - what every run script in scripts/run/ shares: where the run state lives, the layout and lock
checks, the agent registry, and one reader for Claude Code transcripts, Grok session logs and OpenCode
`run --format json` logs.

Run state lives in POUTINE_RUN_DIR, default DEFAULT_RUN_DIR below (hooks do not
load the shell profile, so the default is derived from this file's location: the folder named like the main checkout plus
-run, beside it). The repo is POUTINE_REPO, default the main checkout.
Python 3.9 compatible: under `env -i` the shebang finds /usr/bin/python3."""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys

def split_lines(text):
    """The one line split for scripts/run. JS scripts call scripts/lib/splitLines.mjs."""
    return text.split('\n')

# The run scripts print dashes, middle dots and arrows (--help text, the status page). Windows starts
# Python with a cp1252 stdout that cannot encode them, so every script that imports runlib writes UTF-8.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, 'reconfigure'):
        _stream.reconfigure(encoding='utf-8', errors='replace')


_D3_OURS = '<<<<<<< '
_D3_BASE = '||||||| '
_D3_EQ = '=======\n'
_D3_THEIRS = '>>>>>>> '


def _diff3_hunk(text, start):
    """(end, ours, base, theirs) or None. Nearest markers only, so a late marker is not re-scanned."""
    if not text.startswith(_D3_OURS, start):
        return None
    nl1 = text.find('\n', start)
    if nl1 < 0:
        return None
    mid = text.find(_D3_BASE, nl1 + 1)
    if mid < 0:
        return None
    nl2 = text.find('\n', mid)
    if nl2 < 0:
        return None
    eq = text.find(_D3_EQ, nl2 + 1)
    if eq < 0:
        return None
    end = text.find(_D3_THEIRS, eq + len(_D3_EQ))
    if end < 0:
        return None
    nl3 = text.find('\n', end)
    if nl3 < 0:
        return None
    return nl3 + 1, text[nl1 + 1:mid], text[nl2 + 1:eq], text[eq + len(_D3_EQ):end]


def sub_diff3(text, repl):
    """Replace each diff3 hunk. repl(whole, ours, base, theirs) returns the replacement.

    One forward pass over '<<<<<<< ', '||||||| ', '=======' and '>>>>>>> '. The old
    DOTALL regex re-scanned the same characters whenever a marker sat late.
    """
    out = []
    i = 0
    n = len(text)
    step = len(_D3_OURS)
    while i < n:
        start = text.find(_D3_OURS, i)
        if start < 0:
            out.append(text[i:])
            break
        hit = _diff3_hunk(text, start)
        if hit is None:
            out.append(text[i:start + step])
            i = start + step
            continue
        end, ours, base, theirs = hit
        out.append(text[i:start])
        out.append(repl(text[start:end], ours, base, theirs))
        i = end
    return ''.join(out)

def _main_checkout(here):
    """The main checkout, found from this file's location (no home path, no subprocess, so it works under env -i).
    From the repo, or from a slot worktree whose .git file points into the main checkout's .git, that checkout; from
    the run folder's copy at <run dir>/tools/scripts/run, the sibling named like the run dir without its -run suffix."""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(here))))
    if os.path.basename(root) == 'tools':
        run = os.path.dirname(root)
        name = os.path.basename(run)
        return os.path.join(os.path.dirname(run), name[:-len('-run')] if name.endswith('-run') else name)
    git = os.path.join(root, '.git')
    if os.path.isfile(git):
        try:
            with open(git, encoding='utf-8') as f:
                line = f.read().strip()
            if line.startswith('gitdir:'):
                gitdir = os.path.normpath(os.path.join(root, line[len('gitdir:'):].strip()))
                marker = os.sep + '.git' + os.sep + 'worktrees' + os.sep
                if marker in gitdir + os.sep:
                    return gitdir.split(marker)[0]
        except OSError:
            return root  # an unreadable .git file: treat this folder as the checkout
    return root


DEFAULT_REPO = _main_checkout(__file__)
DEFAULT_RUN_DIR = DEFAULT_REPO + '-run'
BASE = 'fix/review-findings'
LAYOUT_VERSION = '2'
HARNESSES = ('claude', 'grok', 'opencode')
# The coordinator identity is claude or grok. OpenCode runs task agents and does not hold the lock.
# A run dir holding any of these is the old layout (or a half-copied mix): the new scripts refuse it.
OLD_LAYOUT_MARKERS = ('briefs/units.tsv', 'briefs/run-order.txt', 'followups.md', 'briefs/active-agents.txt')
# The agent registry (state/active-agents, written by launch.py at launch; logs/agents/index.tsv, written by the
# cutover for the agents that ran before it). One row per agent, tab-separated, these columns:
AGENT_COLUMNS = ('id', 'unit', 'harness', 'model', 'effort', 'worktree', 'log', 'launched', 'report')
# state/agents-history.tsv: a finished agent's row, moved there by `launch.py done`, plus when and how it ended.
HISTORY_COLUMNS = AGENT_COLUMNS + ('ended', 'status')
END_STATUSES = ('done', 'stopped', 'handoff')


class CheckFailed(Exception):
    """a run check refused: the message starts with the check's name"""
    def __init__(self, check, message, code):
        super().__init__(f'{check} check: {message}')
        self.check, self.code = check, code


def run_dir():
    return os.environ.get('POUTINE_RUN_DIR') or DEFAULT_RUN_DIR


def repo_dir():
    return os.environ.get('POUTINE_REPO') or DEFAULT_REPO


def git(repo, *args):
    r = subprocess.run(['git', '-C', repo, *args], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def posix_rel(path, start):
    """`path` relative to `start`, with forward slashes. Messages and git paths use this on every OS."""
    return os.path.relpath(os.path.normpath(path), os.path.normpath(start)).replace('\\', '/')


def try_lock(path):
    """Exclusive non-blocking lock. Returns an open file while this process holds it, or None when another
    holder has it. Closing the file, or the process ending, releases it. Unix takes flock; Windows locks one
    byte through msvcrt. The two do not contend with each other, so every holder uses this function."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    f = os.fdopen(os.open(path, os.O_RDWR | os.O_CREAT, 0o644), 'r+b')
    try:
        _lock_open_file(f)
        return f
    except OSError:
        f.close()
        return None


def _lock_open_file(f):
    f.seek(0)
    if os.name == 'nt':
        import msvcrt
        msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)


_NODE_VERSION = re.compile(r'[0-9]+\.[0-9]+\.[0-9]+')
_NODE_PIN_INSTALL = (
    'install it with scripts/dev/node_pin.py' if os.name == 'nt'
    else 'install it with scripts/dev/node-pin.sh'
)


def _pin_failure(args, message):
    return subprocess.CompletedProcess(args, 69, '', message if message.endswith('\n') else message + '\n')


def _pinned_node_version(node):
    """What `node -v` prints, or None when `node` is missing or will not run."""
    if not os.path.isfile(node): return None
    if os.name != 'nt' and not os.access(node, os.X_OK): return None
    try: r = subprocess.run([node, '-v'], capture_output=True, text=True)
    except OSError: return None
    if r.returncode != 0: return None
    return r.stdout.strip()


def _node_candidates(dest):
    """The official tarball puts node at bin/node. The official Windows zip puts node.exe in the directory."""
    if os.name == 'nt':
        return [os.path.join(dest, 'node.exe'), os.path.join(dest, 'bin', 'node.exe'), os.path.join(dest, 'bin', 'node')]
    return [os.path.join(dest, 'bin', 'node')]


def node_pin_path(checkout, env=None):
    """The --path check of scripts/dev/node-pin.sh, without the shell script. stdout is the node path on success.
    A missing or wrong node exits 69 and names the install command. The shell script remains the Mac installer."""
    env = os.environ if env is None else env
    version_path = os.path.join(checkout, '.node-version')
    try:
        with open(version_path, encoding='utf-8') as f: version = f.read()
    except OSError: return _pin_failure(['node-pin'], f'node-pin: no .node-version in {checkout}')
    version = version.strip(' \t\r\n')
    if not _NODE_VERSION.fullmatch(version):
        return _pin_failure(['node-pin'], f'node-pin: .node-version holds "{version}", not an exact version like 24.22.0')
    home = env.get('POUTINE_NODE_HOME') or os.path.join(os.path.expanduser('~'), '.local', 'share', 'poutine-node')
    dest = os.path.join(home, version)
    want = f'v{version}'
    for node in _node_candidates(dest):
        if _pinned_node_version(node) == want:
            return subprocess.CompletedProcess([node], 0, node + '\n', '')
    return _pin_failure([dest], f'node-pin: node {version} is not installed at {dest}; {_NODE_PIN_INSTALL}')


def npm(checkout, *args):
    """runs npm in `checkout` on its pinned node (NODE-PIN), never on the node PATH happens to hold. The path is
    node_pin_path (the same place as scripts/dev/node-pin.sh --path). A missing pinned node is a failed run whose
    stderr names the install command. On Windows, npm.cmd beside node.exe is run through cmd.exe."""
    pin = node_pin_path(checkout)
    if pin.returncode: return pin
    node = pin.stdout.strip()
    bindir = os.path.dirname(node)
    env = {**os.environ, 'PATH': bindir + os.pathsep + os.environ.get('PATH', '')}
    npm_cmd = os.path.join(bindir, 'npm.cmd')
    if os.name == 'nt' and os.path.isfile(npm_cmd):
        comspec = env.get('COMSPEC') or 'cmd.exe'
        return subprocess.run([comspec, '/d', '/c', npm_cmd, *args], cwd=checkout, env=env, capture_output=True, text=True)
    return subprocess.run([os.path.join(bindir, 'npm'), *args], cwd=checkout, env=env, capture_output=True, text=True)


class Run:
    """the paths of one layout-2 run dir"""
    def __init__(self, root):
        self.root = os.path.abspath(root)

    def p(self, *rel): return os.path.join(self.root, *rel)
    def task(self, uid, name=''): return self.p('tasks', uid, name) if name else self.p('tasks', uid)

    units = property(lambda s: s.p('plan', 'units.tsv'))
    run_order = property(lambda s: s.p('plan', 'run-order.txt'))
    plan_items = property(lambda s: s.p('plan', 'plan-v4-items.tsv'))
    plan_compact = property(lambda s: s.p('plan', 'grokbot-plan-v4-compact.txt'))
    plan_reference = property(lambda s: s.p('plan', 'grokbot-plan-v4-reference.txt'))
    unit_tiers = property(lambda s: s.p('plan', 'unit-tiers.txt'))
    grandfathered = property(lambda s: s.p('plan', 'plan-done-grandfathered.txt'))
    skipped = property(lambda s: s.p('plan', 'plan-skipped.txt'))
    slices = property(lambda s: s.p('plan', 'slices'))
    slots = property(lambda s: s.p('state', 'slots.tsv'))
    active_agents = property(lambda s: s.p('state', 'active-agents'))
    agents_history = property(lambda s: s.p('state', 'agents-history.tsv'))
    gate_commits = property(lambda s: s.p('state', 'gate-commits.txt'))
    merge_notes = property(lambda s: s.p('state', 'merge-notes.txt'))
    nudge_state = property(lambda s: s.p('state', 'nudge-state.json'))
    lock = property(lambda s: s.p('state', 'coordinator.lock'))
    task_rules = property(lambda s: s.p('rules', 'task-rules.md'))
    merge_rules = property(lambda s: s.p('rules', 'merge-agent.md'))
    ledger = property(lambda s: s.p('ledger.md'))
    escalations = property(lambda s: s.p('escalations.txt'))
    agent_index = property(lambda s: s.p('logs', 'agents', 'index.tsv'))
    tools = property(lambda s: s.p('tools'))
    gate_wt = property(lambda s: s.p('gate-wt'))


# ------------------------------------------------------------------ checks
def check_layout(root, repo=None, tools=True):
    """layout check: LAYOUT holds 2, no old-layout file sits beside it, and (tools) the pinned tools worktree is
    at the tip of BASE. Raises CheckFailed; returns the Run."""
    lay = os.path.join(root, 'LAYOUT')
    try: v = open(lay, encoding='utf-8').read().strip()
    except OSError:
        raise CheckFailed('layout', f'{lay} is missing: {root} is not a layout-{LAYOUT_VERSION} run dir '
                          '(old layout? the new run scripts refuse it)', 3)
    if v != LAYOUT_VERSION:
        raise CheckFailed('layout', f'{lay} holds {v!r}, these scripts need {LAYOUT_VERSION}', 3)
    old = [m for m in OLD_LAYOUT_MARKERS if os.path.exists(os.path.join(root, m))]
    if old:
        raise CheckFailed('layout', f'{root} has LAYOUT {v} and old-layout files ({", ".join(old)}): a mix, refused', 3)
    if tools: check_tools(root, repo or repo_dir())
    return Run(root)


def check_tools(root, repo):
    """tools check: <run>/tools is a worktree whose HEAD is the tip of BASE"""
    tools = os.path.join(root, 'tools')
    head = git(tools, 'rev-parse', 'HEAD') if os.path.isdir(tools) else None
    tip = git(repo, 'rev-parse', BASE)
    if not head: raise CheckFailed('tools', f'{tools} is not a git worktree (create it with git worktree add --detach)', 3)
    if not tip: raise CheckFailed('tools', f'{repo} has no {BASE}', 3)
    if head != tip:
        raise CheckFailed('tools', f'{tools} is at {head[:12]}, {BASE} is at {tip[:12]}: '
                          f'run git -C {tools} checkout --detach {BASE} (and npm ci when the lockfile changed)', 3)


def parse_identity(text):
    m = re.fullmatch(r'(claude|grok|opencode):(\S+)', text or '')
    if not m: raise CheckFailed('coordinator.lock', f'identity {text!r} must be <claude|grok|opencode>:<session id>', 4)
    return m.group(1), m.group(2)


def read_lock(run):
    try: text = open(run.lock, encoding='utf-8').read()
    except OSError: return None
    return dict(re.findall(r'^(\w+)=(.*)$', text, re.M))


def write_lock(run, harness, session, now=None):
    started = (now or datetime.datetime.now(datetime.timezone.utc)).isoformat(timespec='seconds')
    write_atomic(run.lock, f'harness={harness}\nsession={session}\nstarted={started}\n')


def take_lock(run, identity, replacing=None):
    """coordinator.lock take: write `identity` as the holder. A lock held by another coordinator is replaced only when
    `replacing` names that holder exactly, so a handover is stated and a typo or a live session is never overwritten"""
    harness, session = parse_identity(identity)
    lock = read_lock(run)
    holder = f'{lock.get("harness")}:{lock.get("session")}' if lock else None
    if holder not in (None, identity) and replacing != holder:
        raise CheckFailed('coordinator.lock', f'{run.lock} names {holder} (since {lock.get("started")}): '
                          f'pass --replace {holder} once that session has ended', 4)
    write_lock(run, harness, session)
    return holder


def check_lock(run, identity=None):
    """coordinator.lock check: the lock names this coordinator (identity, or POUTINE_COORDINATOR)"""
    identity = identity or os.environ.get('POUTINE_COORDINATOR')
    if not identity: raise CheckFailed('coordinator.lock', 'no identity: pass --as <harness>:<session> or set POUTINE_COORDINATOR', 4)
    harness, session = parse_identity(identity)
    lock = read_lock(run)
    if lock is None: raise CheckFailed('coordinator.lock', f'{run.lock} is missing: no coordinator holds the run', 4)
    if (lock.get('harness'), lock.get('session')) != (harness, session):
        raise CheckFailed('coordinator.lock', f'{run.lock} names {lock.get("harness")}:{lock.get("session")} '
                          f'(since {lock.get("started")}), not {harness}:{session}', 4)
    return lock


def start(tools=True):
    """the entry of every run script that reads run state: the layout check, or exit 3 naming it"""
    try: return check_layout(run_dir(), tools=tools)
    except CheckFailed as e:
        print(e, file=sys.stderr); sys.exit(e.code)


class _OneLineParser(argparse.ArgumentParser):
    def __init__(self, **kw):
        super().__init__(**{**kw, 'allow_abbrev': False})

    def error(self, message):
        print(f'{self.prog}: {message} (see --help)', file=sys.stderr); sys.exit(2)

    def parse_known_args(self, args=None, namespace=None):
        args = sys.argv[1:] if args is None else list(args)
        for t in args:
            if t == '--' or (self._subparsers and not t.startswith('-')): break   # a subcommand's own options are its parser's
            if t.startswith('-') and t != '-' and t.split('=')[0] not in self._option_string_actions:
                self.error(f'unknown option {t}')
        return super().parse_known_args(args, namespace)


def parser(prog, doc):
    """the argument parser of a hand-run script: no abbreviated option, -h/--help prints the docstring and exits 0, an unknown
    option exits 2 with one line naming it; parse before reading or writing anything"""
    return _OneLineParser(prog=prog, description=doc, formatter_class=argparse.RawDescriptionHelpFormatter)


def path_arg(v):
    """a path positional never starts with '-' (it would read as an option)"""
    if v.startswith('-'): raise argparse.ArgumentTypeError(f'a path may not start with "-": {v}')
    return v


# ------------------------------------------------------------------ files
def key(s):
    """natural sort key: 9.2 < 12a < S14"""
    return [int(x) if x.isdigit() else x for x in re.split(r'(\d+)', s)]


def read_lines(path):
    try:
        with open(path, encoding='utf-8') as f: return split_lines(f.read())
    except OSError: return []


# ------------------------------------------------------------------ the plan text
PLAN_ITEM = re.compile(r'^  (\d+(?:\.\d+)?)\. \[model: (full|fast)\] (.*)$')   # an item line of THE ORDER
PLAN_TIER = re.compile(r'^TIER (\d+(?:\.[a-z])?): ')


class TierKey(tuple):
    """a tier label (`2`, `2.a`, `3`) that sorts by number, then sub-tier letter, and prints as its label. Tiers 2.a and 2.b run after tier 2, before tier 3"""
    def __new__(cls, major, minor=''): return super().__new__(cls, (major, minor))
    def __str__(self): return f'{self[0]}.{self[1]}' if self[1] else str(self[0])
    __format__ = lambda self, spec: format(str(self), spec)


def tier_key(label):
    major, _, minor = str(label).partition('.')
    return TierKey(int(major), minor)


def plan_tiers(path):
    """{item id: tier number} of the items listed under each `TIER <n>:` heading of the compact plan (up to the
    first REORDER note), and {tier: its last item}, the tier end"""
    tiers, ends, tier = {}, {}, None
    for line in read_lines(path):
        m = PLAN_TIER.match(line)
        if m: tier = tier_key(m.group(1)); continue
        if tier is not None and line.startswith('REORDER '): break
        m = PLAN_ITEM.match(line)
        if m and tier is not None: tiers[m.group(1)] = tier; ends[tier] = m.group(1)
    return tiers, ends


def unit_tiers(path):
    """{unit id: tier} of plan/unit-tiers.txt (id, tab, tier; # lines are notes): the tier recorded for a named unit"""
    out = {}
    for line in read_lines(path):
        parts = line.split('\t')
        if len(parts) >= 2 and parts[0].strip() and not line.startswith('#'): out[parts[0].strip()] = tier_key(parts[1].strip())
    return out


def write_atomic(path, text):
    """write text to path through a temp file and a rename, creating the folder"""
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    tmp = f'{path}.{os.getpid()}.tmp'          # one temp file per process: two concurrent writers never share one
    try:
        with open(tmp, 'w', encoding='utf-8') as f: f.write(text)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)


def read_registry(path, columns=AGENT_COLUMNS):
    """rows of an agent registry file as dicts (AGENT_COLUMNS, or HISTORY_COLUMNS for the history); comment and
    malformed lines are skipped"""
    rows = []
    for line in read_lines(path):
        if not line.strip() or line.startswith('#'): continue
        f = line.split('\t')
        if len(f) == len(columns): rows.append(dict(zip(columns, f)))
    return rows


def registry_line(row, columns=AGENT_COLUMNS):
    for k in columns:
        if '\t' in str(row.get(k, '')) or '\n' in str(row.get(k, '')): raise ValueError(f'{k} holds a tab or newline')
    return '\t'.join(str(row.get(k, '')) for k in columns) + '\n'


def registry_header(columns=AGENT_COLUMNS): return '# ' + '\t'.join(columns) + '\n'


def append_registry(path, row, columns=AGENT_COLUMNS):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    new = not os.path.exists(path)
    with open(path, 'a', encoding='utf-8') as f:
        if new: f.write(registry_header(columns))
        f.write(registry_line(row, columns))


def iso_epoch(text, default=0.0):
    try: return datetime.datetime.fromisoformat((text or '').replace('Z', '+00:00')).timestamp()
    except ValueError: return default


# ------------------------------------------------------------------ units
# plan/units.tsv: one row per unit of work (plan item, part or side batch), tab-separated, these columns.
UNIT_COLUMNS = ('id', 'done_trailer', 'item', 'depends', 'title', 'description')
SHAPES = ('wide', 'narrow')   # the optional 7th column, shape: empty (or no 7th column) means narrow


class Unit:
    def __init__(self, id, done, item, depends, title, description, shape='narrow'):
        self.id, self.done, self.item, self.depends, self.title, self.description = id, done, item, depends, title, description
        self.shape = shape or 'narrow'

    @property
    def wide(self): return self.shape == 'wide'


def parse_units(path, lines=None):
    """plan/units.tsv (or lines standing for it) as ({id: Unit}, problems): the units checks plan-status.py and
    unit.py share. A problem is a missing file, a short row, an empty field, a duplicate id, an undeclared parent, an
    unknown dependency or a shape that is neither wide nor narrow."""
    units, problems = {}, []
    if lines is None:
        if not os.path.exists(path): return {}, [f'{path} is missing: every unit is declared there']
        lines = read_lines(path)
    for n, line in enumerate(lines, 1):
        if not line.strip() or line.startswith('#'): continue
        f = line.split('\t')
        if len(f) not in (len(UNIT_COLUMNS), len(UNIT_COLUMNS) + 1): problems.append(f'units.tsv:{n}: needs {len(UNIT_COLUMNS)} tab-separated columns ({" ".join(UNIT_COLUMNS)}) and an optional 7th, shape (wide or narrow), has {len(f)}'); continue
        uid, done, item, deps, title, desc, shape = (x.strip() for x in f + [''] * (len(UNIT_COLUMNS) + 1 - len(f)))
        if shape not in ('',) + SHAPES: problems.append(f'units.tsv:{n}: {uid or "?"} has shape "{shape}", which is neither wide nor narrow'); continue
        if not uid or not done or not item or not title or not desc:
            problems.append(f'units.tsv:{n}: {uid or "?"} has an empty id, done_trailer, item, title or description'); continue
        if uid in units: problems.append(f'units.tsv:{n}: {uid} is declared twice'); continue
        units[uid] = Unit(uid, done, item, [d.strip() for d in deps.split(',') if d.strip()], title, desc, shape)
    for u in units.values():
        if u.item not in units: problems.append(f'units.tsv: {u.id} is a part of {u.item}, which is not declared')
        for d in u.depends:
            if re.fullmatch(r'batch/m\d+', d): problems.append(f'units.tsv: {u.id} depends on {d}: the batch/mN dependency form is gone; depend on a declared unit id')
            elif d not in units: problems.append(f'units.tsv: {u.id} depends on {d}, which is not a declared unit')
    return units, problems


# ------------------------------------------------------------------ agent logs
class AgentLog:
    """what the run reads from one agent's log, the same for each harness:
    final (it handed back and was not resumed), mtime (newest write), model, effort, and tool calls as
    {'ts': epoch, 'tool': name, 'command': shell command or '', 'ctx': context tokens, 'size': result characters
    (Claude logs only; 0 when unknown)}."""
    def __init__(self, final=False, mtime=0.0, model='', effort='', calls=None, first=None):
        self.final, self.mtime, self.model, self.effort = final, mtime, model, effort
        self.calls = calls or []
        self.first = first


def _mtime(p):
    try: return os.path.getmtime(p)
    except OSError: return 0.0


def read_claude(path):
    """a Claude Code transcript (JSON lines): final when an assistant SubagentHandback has no assistant turn after it,
    or a result record exists"""
    real = os.path.realpath(path)
    if not os.path.isfile(real): return None
    log = AgentLog(mtime=_mtime(real))
    by_id = {}
    with open(real, encoding='utf-8', errors='replace') as fh:
        for line in fh:
            try: rec = json.loads(line)
            except ValueError: continue
            if not isinstance(rec, dict): continue
            if log.first is None: log.first = rec
            if rec.get('type') == 'result': log.final = True; continue
            if rec.get('type') == 'user':
                body = (rec.get('message') or {}).get('content')
                for c in body if isinstance(body, list) else []:
                    if isinstance(c, dict) and c.get('type') == 'tool_result' and c.get('tool_use_id') in by_id:
                        by_id[c['tool_use_id']]['size'] = len(json.dumps(c.get('content') or ''))
                continue
            if rec.get('type') != 'assistant': continue
            msg = rec.get('message') or {}
            log.model = log.model or msg.get('model') or ''
            u = msg.get('usage') or {}
            ctx = (u.get('cache_read_input_tokens') or 0) + (u.get('input_tokens') or 0)
            content = msg.get('content') or []
            hb = False
            for c in content if isinstance(content, list) else []:
                if not isinstance(c, dict) or c.get('type') != 'tool_use': continue
                hb = hb or c.get('name') == 'SubagentHandback'
                call = {'ts': iso_epoch(rec.get('timestamp'), log.mtime), 'tool': c.get('name') or '',
                        'command': (c.get('input') or {}).get('command') or '', 'ctx': ctx, 'size': 0}
                log.calls.append(call)
                if c.get('id'): by_id[c['id']] = call
            log.final = hb   # a later assistant turn (an agent resumed after its handback) clears an earlier handback
    meta = re.sub(r'\.(jsonl|output)$', '.meta.json', real)
    try:
        with open(meta, encoding='utf-8') as f: log.effort = (json.load(f) or {}).get('effort') or ''
    except (OSError, ValueError): pass  # best-effort: a missing or unreadable meta file leaves the effort blank
    if not log.effort:
        with open(real, encoding='utf-8', errors='replace') as fh:
            m = re.search(r'"effort":"(\w+)"', fh.read(400000))
        log.effort = m.group(1) if m else ''
    return log


def read_grok(path):
    """a Grok session dir (sessions/<cwd>/<id>/ in the Grok CLI config folder; launch.py records its path): events.jsonl holds turn_started (with
    model_id) and turn_ended; updates.jsonl holds tool_call records. Final when the last turn event is turn_ended."""
    if not os.path.isdir(path): return None
    ev, up = os.path.join(path, 'events.jsonl'), os.path.join(path, 'updates.jsonl')
    log = AgentLog(mtime=max(_mtime(ev), _mtime(up)))
    for line in read_lines(ev):
        try: rec = json.loads(line)
        except ValueError: continue
        if rec.get('type') == 'turn_started':
            log.final = False; log.model = rec.get('model_id') or log.model
            log.effort = rec.get('reasoning_effort') or log.effort
        elif rec.get('type') == 'turn_ended': log.final = True
    for line in read_lines(up):
        if '"tool_call"' not in line: continue
        try: rec = json.loads(line)
        except ValueError: continue
        u = ((rec.get('params') or {}).get('update')) or {}
        if u.get('sessionUpdate') != 'tool_call': continue
        raw = u.get('rawInput') or {}
        log.calls.append({'ts': float(rec.get('timestamp') or 0), 'tool': u.get('title') or '',
                          'command': raw.get('command') or '' if isinstance(raw, dict) else '',
                          'ctx': int(((rec.get('params') or {}).get('_meta') or {}).get('totalTokens') or 0)})
    return log


def _num(value):
    try: return int(value or 0)
    except (TypeError, ValueError): return 0


def read_opencode(path):
    """an OpenCode `run --format json` log. scripts/dev/opencode-run.sh writes a first line
    {"type":"poutine","model","effort"} and then OpenCode's events. Final when the last step ends
    with reason stop, or the run records an error. Context is input tokens plus cache reads."""
    real = os.path.realpath(path)
    if not os.path.isfile(real): return None
    log = AgentLog(mtime=_mtime(real))
    peak = 0
    for line in read_lines(real):
        try: rec = json.loads(line)
        except ValueError: continue
        if not isinstance(rec, dict): continue
        if log.first is None: log.first = rec
        if rec.get('type') == 'poutine':
            log.model = rec.get('model') or log.model
            log.effort = rec.get('effort') or log.effort
            continue
        ts = rec.get('timestamp') or 0
        if isinstance(ts, (int, float)) and ts > 1e12: ts = ts / 1000.0
        part = rec.get('part') if isinstance(rec.get('part'), dict) else {}
        kind = rec.get('type')
        if kind == 'step_start':
            log.final = False
        elif kind == 'error':
            log.final = True
        elif kind == 'step_finish':
            tokens = part.get('tokens') if isinstance(part.get('tokens'), dict) else {}
            cache = tokens.get('cache') if isinstance(tokens.get('cache'), dict) else {}
            peak = max(peak, _num(tokens.get('input')) + _num(cache.get('read')))
            log.final = part.get('reason') == 'stop'
            if log.calls: log.calls[-1]['ctx'] = max(log.calls[-1]['ctx'], peak)
            elif peak: log.calls.append({'ts': float(ts or 0), 'tool': '', 'command': '', 'ctx': peak, 'size': 0})
        elif kind == 'tool_use':
            state = part.get('state') if isinstance(part.get('state'), dict) else {}
            raw = state.get('input') if isinstance(state.get('input'), dict) else {}
            output = state.get('output') if isinstance(state.get('output'), str) else ''
            log.calls.append({'ts': float(ts or 0), 'tool': part.get('tool') or '',
                              'command': raw.get('command') or '', 'ctx': peak, 'size': len(output)})
            log.final = False
    return log


READERS = {'claude': read_claude, 'grok': read_grok, 'opencode': read_opencode}


def read_agent_log(harness, path):
    """the AgentLog of one registry row, or None when the log is missing"""
    reader = READERS.get(harness)
    if reader is None: raise ValueError(f'unknown harness {harness!r} (one of {", ".join(HARNESSES)})')
    return reader(path) if path else None


def grok_sessions_root():
    """where Grok keeps session directories. A test sets POUTINE_GROK_SESSIONS."""
    return os.environ.get('POUTINE_GROK_SESSIONS') or os.path.join(os.path.expanduser('~'), '.grok', 'sessions')


def grok_session_dir(agent_id, recorded=''):
    """the session directory for a Grok agent. The recorded path wins when it is already that
    directory. Otherwise the directory named by the agent id under the sessions root, which is
    what launch.py is supposed to record. A notes file in the registry is not a running agent."""
    if recorded and os.path.isfile(os.path.join(recorded, 'events.jsonl')):
        return recorded
    if not agent_id or agent_id in ('.', '..') or '/' in agent_id or '\\' in agent_id:
        return ''
    root = grok_sessions_root()
    direct = os.path.join(root, agent_id)
    if os.path.isfile(os.path.join(direct, 'events.jsonl')):
        return direct
    try:
        children = os.listdir(root)
    except OSError:
        return ''
    for name in children:
        cand = os.path.join(root, name, agent_id)
        if os.path.isfile(os.path.join(cand, 'events.jsonl')):
            return cand
    return ''


def resolved_agent_log(harness, agent_id, recorded=''):
    """the log to read. A Grok row recorded as a notes file is the session directory named by the
    agent id when that directory exists. Any other harness keeps the recorded path."""
    if harness == 'grok':
        found = grok_session_dir(agent_id, recorded or '')
        if found:
            return found
    return recorded or ''


def agent_still_running(harness, agent_id, recorded=''):
    """True when this active-agents row has not ended. A missing log is a just-launched agent,
    so the monitor does not start a second one. A finished Grok session is not running, even
    when the registry still names a notes file."""
    if harness not in HARNESSES:
        return True
    log = read_agent_log(harness, resolved_agent_log(harness, agent_id, recorded))
    return log is None or not log.final


def rebuild_status_page(run=None):
    """rebuilds the plan status page (plan-status.py) in this process and quietly; never raises. A failed rebuild
    prints one line to stderr and the caller carries on. True when the page was written."""
    import contextlib
    import importlib.util
    import io
    try:
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'plan-status.py')
        spec = importlib.util.spec_from_file_location('plan_status', path)
        mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()) as err:
            rc = mod.main([], mod.Config(run=run))
        if rc == 0: return True
        why = next((l.strip(' -') for l in err.getvalue().splitlines()[1:] if l.strip()), f'exit {rc}')
    except (Exception, SystemExit) as e:
        why = f'{type(e).__name__}: {e}'
    print(split_lines(f'status page not rebuilt: {why}')[0][:300], file=sys.stderr)
    return False
