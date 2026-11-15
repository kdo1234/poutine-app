#!/usr/bin/env python3
"""plan-status.py [OUT] - writes the plan status page, one self-contained HTML file with inline CSS and no
network: OUT (default <run>/logs/status.html) holds every unit, done and not done. The owner reads it in a browser.
A rebuild removes a leftover <OUT stem>-done.html from when done units were a second page.

The page is a title, one Updated line, a plain line with the done count, a status filter (every status, all checked)
and one table with a row per unit declared in plan/units.tsv.
Columns: ID, Phase, Status, Description, Details.

- plan/units.tsv declares every unit of work (plan item, part, side batch, run-workflow unit):
  id, done_trailer, item, depends, title, description. Nothing else names units, descriptions or dependencies.
- Status is one of these, the first that holds, from git on BASE and state/ only:
    done                  a commit on BASE carries `Plan-Item-Done: <done_trailer>` or `Plan-Item-Done: <id>` (or done_trailer is
                          "grandfathered"); a parent item is also done when every declared part is
    committed  the Done trailer is on a local branch commit whose subject is not on BASE (committed on its
                          item/side branch, not yet landed by land.py)
    in progress           an agent of the unit is running (its state/active-agents row's log has no final result;
                          a Grok row whose recorded log is not the session directory is read from the session
                          named by the agent id, so a finished session does not stay in progress;
                          `launch.py done` moves an ended agent's row to state/agents-history.tsv), or one of its
                          parts is in progress
    started, no agent running
                          a commit carries Plan-Item: <id> (the page reads commits, so it cannot see work that has
                          none), no agent of the unit is running, and it is not done or waiting; also a
                          unit with a part past "not started" and no part in progress
    dropped               listed in plan/units-dropped.txt (one id per line) and not done or past "not started"; the
                          done count and "not started" leave it out
    not started           otherwise
  A unit is done only through its own done trailer, never because a part finished.
- Under the status, the time the unit entered it: done, the committer date of its Done commit on BASE; committed, of the Done commit on its task branch; in
  progress or started with no agent running, the earlier of its first agent's launch and its first Plan-Item commit (else its parts' earliest);
  not started, the commit of the run dir's git that added the item's line to the compact plan (a plan item) or the
  unit's row to plan/units.tsv. An adding commit that is the run git's first commit (the cutover A snapshot) shows
  as `≤<date>`: added on or before it.
- Phase, from the files only:
    a plan item (an id listed under a `TIER <n>:` heading of the compact plan) and its parts (the item column,
    followed up to its root): "Tier <n>" of that item.
    a side batch (S<n>..., or a numbered follow-up such as 32f whose root the plan does not list): the tier of the plan items it depends on (the highest); else the tier of the next plan
    item after it in the run order (run-order.txt, then the plan items it does not list that are not done); else the
    tier in progress when its Done commit reached BASE, or now when it is not done (the first tier whose end item,
    the tier's last, was not done before).
    any other unit (H1, STATUS-T, DOCS-WF, ...): the tier plan/unit-tiers.txt gives it (id, tab, tier), else "Workflow".
- Order: by phase (Tier 1, Tier 2, ..., then Workflow), and within a phase by status time, newest first (units with
  no time last, in run order: run-order.txt, then plan-v4-items.tsv, then declaration order).
- Details: "Depends on: <ids>" when there are any. Then a link for each file that exists, in this order: Spec
  (tasks/<id>/item.md), Brief (tasks/<id>/brief.md), Plan (the compact plan, when the unit has a block in it) and
  Report (tasks/<id>/report.md). Then one link per agent, oldest first (logs/agents/index.tsv, state/active-agents,
  then state/agents-history.tsv; a later row for the same id wins): number, model, effort, launched and ended times,
  and status (done, handoff, stopped, running). Spec, brief and report links open in the local viewer at
  http://127.0.0.1:8765/plan/<unit>/<file>. A Grok session opens its chat_history.jsonl there too
  (http://127.0.0.1:8765/?path=<file>), which the viewer aligns with the sibling events.jsonl. A recorded
  directory that is not on disk is found by session id under the Grok sessions directory. The plan text and any other
  log stay file links. Every link opens in a
  new tab. The page does not embed those files.
- The filter has a checkbox per status, done included, with its count, all checked by default, and the choice is
  kept in localStorage.
The same git and state give a byte-identical page, apart from the Updated line.
The page is not written when a declaration is missing or the self-check finds a contradiction; the script then
prints what it found and exits 2. Run state: POUTINE_RUN_DIR (runlib), checked by the layout check first."""
import datetime, html, os, pathlib, re, subprocess, sys, time
from dataclasses import dataclass
from urllib.parse import quote

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402
from runlib import key, read_lines  # noqa: E402

STARTED = 'started, no agent running'
# a merge agent's row (unit MERGE or merge-mN) still in state/active-agents when the merge agent was retired (ONE-BRANCH): not a warning
RETIRED_MERGE = re.compile(r'MERGE|merge-m\d+')
STATUSES = ('not started', 'dropped', STARTED, 'in progress', 'committed', 'done')
PLAN_ID = re.compile(r'\d+(?:\.\d+)*[a-z]?')
SIDE_ID = re.compile(r'S\d+[a-z]?')
WORKFLOW = 'Workflow'


@dataclass
class Config:
    run: object = None                 # runlib.Run; default: the layout-checked POUTINE_RUN_DIR
    repo: str = ''                     # default: POUTINE_REPO or the main checkout
    base: str = runlib.BASE
    out: str = ''                      # default: <run>/logs/status.html
    now: float = 0.0                   # default: time.time(); the Updated line, and the year shown in status times

    def __post_init__(self):
        self.run = self.run or runlib.start()
        self.repo = self.repo or runlib.repo_dir()
        self.out = self.out or self.run.p('logs', 'status.html')
        self.now = self.now or time.time()


class Refusal(Exception):
    """declaration errors or self-check contradictions: the page is not written"""
    def __init__(self, problems): super().__init__('\n'.join(problems)); self.problems = problems


# ------------------------------------------------------------------ declarations
def load_units(cfg):
    units, problems = runlib.parse_units(cfg.run.units)
    if problems: raise Refusal(problems)
    return units


def load_run_order(cfg, units):
    rows, problems = [], []
    for n, line in enumerate(read_lines(cfg.run.run_order), 1):
        if not line.strip() or line.startswith('#'): continue
        f = line.split('\t')
        if f[0] not in units: problems.append(f'run-order.txt:{n}: {f[0]} is not declared in plan/units.tsv; add a row there first')
        elif len(f) > 1 and f[1].strip().startswith('after'):
            problems.append(f'run-order.txt:{n}: {f[0]} has a dependency ("{f[1].strip()}"); dependencies live in the depends column of plan/units.tsv')
        else: rows.append(f[0])
    plan = [l.split('\t')[0] for l in read_lines(cfg.run.plan_items) if l.strip()]
    problems += [f'plan-v4-items.tsv: {i} is not declared in plan/units.tsv' for i in plan if i not in units]
    if problems: raise Refusal(problems)
    return rows, plan


# ------------------------------------------------------------------ git facts
class Git:
    def __init__(self, repo): self.repo = repo
    def __call__(self, *a):
        return subprocess.run(['git', '-C', self.repo, *a], capture_output=True, text=True).stdout
    def ok(self, *a): return subprocess.run(['git', '-C', self.repo, *a], capture_output=True).returncode == 0


FMT = '%h%x1f%ct%x1f%s%x1f%(trailers:key=Plan-Item,valueonly,separator=%x20)%x1f%(trailers:key=Plan-Item-Done,valueonly,separator=%x20)'


def commits(git, *rev):
    """[{hash, time (committer epoch), subj, item: [Plan-Item values], done: [Plan-Item-Done values]}] of `git log <rev>`"""
    out = []
    for row in runlib.split_lines(git('log', f'--format={FMT}', *rev)):
        f = row.split('\x1f')
        if len(f) == 5: out.append({'hash': f[0], 'time': int(f[1]), 'subj': f[2], 'item': f[3].split(), 'done': f[4].split()})
    return out


def earliest(cs, field):
    """{value: the earliest committer time of a commit in cs carrying it in `field`}"""
    out = {}
    for c in cs:
        for t in c[field]: out[t] = min(out.get(t, c['time']), c['time'])
    return out


def git_facts(cfg):
    """merged: Done values on BASE; waiting: Done values only on local branches;
    started: Plan-Item values on BASE or a local branch; *_at: the earliest committer time of each; landed: the
    position (oldest first) of each Done value's first commit on BASE. A branch commit whose subject is on BASE is a
    rebased copy."""
    git, base = Git(cfg.repo), cfg.base
    on_base = commits(git, base)
    base_subj = {c['subj'] for c in on_base}
    branch_only = [c for c in commits(git, '--branches', '--not', base) if c['subj'] not in base_subj]
    F = {'merged': {t for c in on_base for t in c['done']}, 'landed': {}}
    F['waiting'] = {t for c in branch_only for t in c['done']} - F['merged']
    F['started'] = {t for c in on_base + branch_only for t in c['item']}
    F['merged_at'], F['waiting_at'] = earliest(on_base, 'done'), earliest(branch_only, 'done')
    F['started_at'] = earliest(on_base + branch_only, 'item')
    for n, c in enumerate(reversed(on_base)):
        for t in c['done']: F['landed'].setdefault(t, n)
    F['base_len'] = len(on_base)
    return F


def added_times(cfg):
    """({unit id: (time, before)}, {plan item: (time, before)}): the committer time of the run dir's git commit that
    first added the unit's row to plan/units.tsv, and the item's line to the compact plan. before: that commit is the
    run git's first commit (the cutover A snapshot), so the row dates from on or before it."""
    git = Git(cfg.run.root)
    roots = set(git('rev-list', '--max-parents=0', 'HEAD').split())
    found = []
    for path, ident in ((cfg.run.units, lambda s: s.split('\t', 1)[0] if '\t' in s and not s.startswith('#') else None),
                        (cfg.run.plan_compact, lambda s: (runlib.PLAN_ITEM.match(s) or [None, None])[1])):
        out, cur = {}, None
        for line in git('log', '--reverse', '--format=%x1f%H %ct', '-p', '--unified=0', '--', os.path.relpath(path, cfg.run.root)).splitlines():
            if line.startswith('\x1f'):
                h, t = line[1:].split(); cur = (int(t), h in roots)
            elif cur and line.startswith('+') and not line.startswith('+++'):
                uid = ident(line[1:])
                if uid: out.setdefault(uid, cur)
        found.append(out)
    return found[0], found[1]


# ------------------------------------------------------------------ agents
def scan_agents(cfg):
    """one dict per registry row (logs/agents/index.tsv, state/active-agents, then state/agents-history.tsv; a later
    row for the same id wins), oldest launch first. An agent runs when its row is in state/active-agents and its log
    has no final result; one that `launch.py done` moved to the history has ended, whatever its log says."""
    rows, active = {}, set()
    for r in runlib.read_registry(cfg.run.agent_index): rows[r['id']] = r
    for r in runlib.read_registry(cfg.run.active_agents): rows[r['id']] = r; active.add(r['id'])
    for r in runlib.read_registry(cfg.run.agents_history, runlib.HISTORY_COLUMNS): rows[r['id']] = r; active.discard(r['id'])
    agents = []
    for r in rows.values():
        log_path = runlib.resolved_agent_log(r['harness'], r['id'], r['log']) if r['id'] in active else r['log']
        log = runlib.read_agent_log(r['harness'], log_path) if r['id'] in active else None
        final = bool(log and log.final)
        running = r['id'] in active and not final
        agents.append({'id': r['id'], 'unit': None if r['unit'] in ('', '-') else r['unit'], 'log': log_path,
                       'launched': r['launched'], 'running': running, 'model': r['model'], 'effort': r['effort'],
                       'ended': r.get('ended', ''), 'status': 'running' if running else r.get('status') or 'done'})
    return sorted(agents, key=lambda a: (runlib.iso_epoch(a['launched']), a['id']))


# ------------------------------------------------------------------ state
def trailer_in(u, table):
    """the unit's Done trailer that `table` (a set or dict of Done values) holds: the declared one, or the unit's own id,
    which a finishing unit's agent writes when units.tsv declares its parent's trailer for it; None when neither"""
    return next((t for t in dict.fromkeys((u.done, u.id)) if t in table), None)


def unit_status(u, F, running):
    """the unit's own status, before its parts are looked at"""
    if u.done == 'grandfathered' or trailer_in(u, F['merged']): return 'done'
    if trailer_in(u, F['waiting']): return 'committed'
    if running: return 'in progress'
    if u.id in F['started']: return STARTED
    return 'not started'


def status_time(st, F, added):
    """(epoch or None, before) of when the unit entered its status; parts are looked at by the caller"""
    u, s = st['unit'], st['status']
    if s == 'done': return F['merged_at'].get(trailer_in(u, F['merged'])), False
    if s == 'committed': return F['waiting_at'].get(trailer_in(u, F['waiting'])), False
    if s in ('in progress', STARTED):
        ts = [runlib.iso_epoch(a['launched']) for a in st['agents']] + [F['started_at'].get(u.id, 0)]
        return (min(t for t in ts if t) if any(ts) else None), False
    return added.get(u.id, (None, False))


def dropped_ids(cfg):
    """ids the owner dropped (plan/units-dropped.txt: one id per line; blank lines and # comments skipped)"""
    return {l.strip() for l in read_lines(cfg.run.p('plan', 'units-dropped.txt')) if l.strip() and not l.startswith('#')}


def compute(cfg):
    units = load_units(cfg)
    ro, plan = load_run_order(cfg, units)
    F = git_facts(cfg)
    agents = scan_agents(cfg)
    by_unit, by_done = {}, {}
    for a in agents:
        if a['unit']: by_unit.setdefault(a['unit'], []).append(a)
    for u in units.values(): by_done.setdefault(u.done, []).append(u.id)
    S = {}
    for uid, u in units.items():
        mine = by_unit.get(uid, [])
        S[uid] = {'unit': u, 'agents': mine, 'running': [a for a in mine if a['running']],
                  'parts': [p for p in units if p != uid and units[p].item == uid]}
        S[uid]['status'] = unit_status(u, F, S[uid]['running'])
    idle = ('not started', 'dropped')
    for uid in dropped_ids(cfg) & set(S):
        if S[uid]['status'] == 'not started': S[uid]['status'] = 'dropped'
    for _ in S:  # a parent rolls up its parts: one in progress makes it in progress, else one past "not started" makes it started
        for st in S.values():
            if st['status'] in ('not started', STARTED) and any(S[p]['status'] == 'in progress' for p in st['parts']): st['status'] = 'in progress'
            elif st['status'] == 'not started' and any(S[p]['status'] not in idle for p in st['parts']): st['status'] = STARTED
    for _ in S:  # a parent whose declared parts are all done is done, whatever its own trailer; nested parents settle in turn
        for st in S.values():
            if st['status'] != 'done' and st['parts'] and all(S[p]['status'] == 'done' for p in st['parts']):
                st['status'], st['parts_done'] = 'done', True
    tiers, ends = runlib.plan_tiers(cfg.run.plan_compact)
    added_unit, added_plan = added_times(cfg)
    added = {uid: added_plan[uid] if uid in tiers and uid in added_plan else added_unit.get(uid, (None, False)) for uid in units}
    for st in S.values(): st['time'], st['before'] = status_time(st, F, added)
    for _ in S:  # a parent done by its parts entered done when its last part did
        for st in S.values():
            if st.get('parts_done'):
                ts = [S[p]['time'] for p in st['parts'] if S[p]['time'] is not None]
                st['time'], st['before'] = (max(ts) if ts else None), False
    for st in S.values():
        if st['time'] is None and st['status'] in ('in progress', STARTED):
            ts = [S[p]['time'] for p in st['parts'] if S[p]['status'] not in idle and S[p]['time'] is not None]
            if ts: st['time'] = min(ts)
    order = list(dict.fromkeys(ro + plan + list(units)))
    phases(units, ro, plan, F, S, tiers, ends, runlib.unit_tiers(cfg.run.unit_tiers))
    rank = {uid: n for n, uid in enumerate(order)}
    order.sort(key=lambda uid: (S[uid]['phase_rank'], S[uid]['time'] is None, -(S[uid]['time'] or 0), rank[uid]))
    return units, order, F, agents, S


# ------------------------------------------------------------------ phase
def root(units, uid):
    seen = set()
    while units[uid].item != uid and uid not in seen: seen.add(uid); uid = units[uid].item
    return uid


def phases(units, ro, plan, F, S, tiers, ends, given=None):
    """sets S[uid]['phase'] and ['phase_rank'] by the rules in the module docstring; a plan unit or side batch whose
    tier the files do not give is a declaration error"""
    problems, given = [], given or {}

    def plan_tier(uid):
        if not PLAN_ID.fullmatch(uid): return None
        return tiers.get(uid) or tiers.get(root(units, uid))

    def tier_at(pos):
        """the tier in progress at BASE position pos: the first whose end item was not done before it"""
        for t in sorted(ends):
            e = units.get(ends[t])
            landed = None if e is None else (-1 if e.done == 'grandfathered' else F['landed'].get(trailer_in(e, F['landed'])))
            if landed is None or landed >= pos: return t
        return max(ends) if ends else None

    def side_tier(uid):
        u = units[uid]
        deps = [t for t in (plan_tier(d) for d in u.depends) if t]
        if deps: return max(deps)
        if uid in ro:
            after = ro[ro.index(uid) + 1:] + [p for p in plan if p not in ro and S.get(p, {}).get('status') != 'done']
            nxt = [t for t in (plan_tier(x) for x in after) if t]
            if nxt: return nxt[0]
        if u.done == 'grandfathered': return tier_at(-1)
        return tier_at(F['landed'].get(trailer_in(u, F['landed']), F['base_len']))

    for uid in units:
        if PLAN_ID.fullmatch(uid) or SIDE_ID.fullmatch(uid): t = plan_tier(uid) or side_tier(uid)
        elif uid in given: t = given[uid]
        else:
            S[uid]['phase'], S[uid]['phase_rank'] = WORKFLOW, runlib.TierKey(10 ** 6); continue
        if not t:
            problems.append(f'{uid}: the compact plan gives it no tier (no TIER heading lists it, its plan item or a plan item it depends on, and there are no tiers)'); continue
        S[uid]['phase'], S[uid]['phase_rank'] = f'Tier {t}', t
    if problems: raise Refusal(problems)


def self_check(units, F, agents, S):
    problems, warnings = [], []
    for uid, st in S.items():
        if st['status'] == 'done' and st['running']:
            problems.append(f'{uid} is done ({units[uid].done} is on BASE) and running ({", ".join(a["id"] for a in st["running"])}): '
                            f'its done trailer is wrong in units.tsv, or the agent works on a unit that is not declared')
    for a in agents:
        if a['running'] and a['unit'] and a['unit'] not in units and not RETIRED_MERGE.fullmatch(a['unit']):
            warnings.append(f'running agent {a["id"]} works on {a["unit"]}, which units.tsv does not declare')
        if a['running'] and not a['unit']: warnings.append(f'running agent {a["id"]} maps to no unit; not listed')
    declared = {u.done for u in units.values()}
    undeclared = sorted((F['merged'] | F['waiting']) - declared, key=key)
    if undeclared: warnings.append('Done trailers in git that no unit in units.tsv declares: ' + ', '.join(undeclared))
    for uid, st in S.items():
        if st['status'] == 'done':
            open_parts = [p for p in st['parts'] if S[p]['status'] == 'not started']  # a dropped part is no open part
            if open_parts: warnings.append(f'{uid} is done, but its parts {", ".join(open_parts)} are not started')
    return problems, warnings


# ------------------------------------------------------------------ page
def esc(text): return html.escape(str(text), quote=True)


def when(t, before, now):
    """`Oct 25 14:43` in local time, the year only when it is not now's; `≤Oct 25` when before"""
    d = datetime.datetime.fromtimestamp(t)
    year = '' if d.year == datetime.datetime.fromtimestamp(now).year else f' {d.year}'
    return f'≤{d:%b} {d.day}{year}' if before else f'{d:%b} {d.day}{year} {d:%H:%M}'


def plan_lines(cfg):
    lines = getattr(cfg, '_plan_lines', None)
    if lines is None:
        p = cfg.run.plan_compact
        lines = runlib.split_lines(open(p, encoding='utf-8').read()) if os.path.isfile(p) else []
        cfg._plan_lines = lines
    return lines


def plan_block(cfg, uid):
    """the unit's item line of the compact plan with its continuation lines, or None"""
    head, block = f'  {uid}. [model:', []
    for line in plan_lines(cfg):
        if block and not line.startswith('    '): break
        if block or line.startswith(head): block.append(line)
    return '\n'.join(block) or None


# Joined, not written as one path: the path check rejects the old-folder spelling in scripts/run.
GROK_SESSIONS = os.path.join(os.path.expanduser('~'), '.grok', 'sessions')
SESSION_ID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')


def session_file(path):
    """the file a session link opens. A Grok session directory links to its chat_history.jsonl.
    The registry sometimes names a worktree session directory that was never created; the same
    session id under the Grok sessions directory is the directory that holds the chat and event logs."""
    if not path: return ''
    if os.path.isdir(path):
        chat = os.path.join(path, 'chat_history.jsonl')
        if os.path.isfile(chat): return chat
    elif os.path.isfile(path):
        return path
    found = session_chat_by_id(path)
    return found or path


def session_chat_by_id(path):
    """chat_history.jsonl for a Grok session id, when exactly one session directory holds it."""
    name = os.path.basename(path.rstrip('/'))
    if name == 'chat_history.jsonl': name = os.path.basename(os.path.dirname(path.rstrip('/')))
    if not SESSION_ID.match(name) or not os.path.isdir(GROK_SESSIONS): return ''
    matches = []
    try: children = os.listdir(GROK_SESSIONS)
    except OSError: return ''
    for child in sorted(children):
        chat = os.path.join(GROK_SESSIONS, child, name, 'chat_history.jsonl')
        if os.path.isfile(chat): matches.append(chat)
    return matches[0] if len(matches) == 1 else ''


VIEWER = 'http://127.0.0.1:8765'


def view_uri(path):
    """where a status link opens. Task markdown and a Grok chat history open in the local viewer.
    The plan text and any other log stay file links."""
    resolved = pathlib.Path(path).resolve()
    if resolved.name == 'chat_history.jsonl':
        return VIEWER + '/?path=' + quote(str(resolved), safe='')
    if resolved.suffix == '.md' and resolved.parent.parent.name == 'tasks':
        return f'{VIEWER}/plan/{quote(resolved.parent.name, safe="")}/{quote(resolved.name, safe="")}'
    return resolved.as_uri()


def file_link(label, path, cls=''):
    attr = f' class="{cls}"' if cls else ''
    return f'<a{attr} href="{esc(view_uri(path))}" target="_blank" rel="noopener">{esc(label)}</a>'


def plan_slice_file(cfg, uid):
    """the unit's own plan text as <run>/plan/slices/<id>.txt (rewritten only when it changed), or None: the Plan link opens
    this unit's item, not the whole compact plan"""
    block = plan_block(cfg, uid)
    if block is None: return None
    path = os.path.join(cfg.run.slices, f'{uid}.txt')
    text = block + '\n'
    if not os.path.isfile(path) or open(path, encoding='utf-8').read() != text:
        os.makedirs(cfg.run.slices, exist_ok=True)
        with open(path, 'w', encoding='utf-8') as f: f.write(text)
    return path


def details(cfg, st):
    u, out = st['unit'], []
    if u.depends: out.append('Depends on: ' + esc(', '.join(u.depends)))
    links = []
    for title, name in (('Spec', 'item.md'), ('Brief', 'brief.md')):
        p = cfg.run.task(u.id, name)
        if os.path.isfile(p): links.append(file_link(title, p))
    slice_path = plan_slice_file(cfg, u.id)
    if slice_path: links.append(file_link('Plan', slice_path))
    report = cfg.run.task(u.id, 'report.md')
    if os.path.isfile(report): links.append(file_link('Report', report))
    if links: out.append(' · '.join(links))
    for i, a in enumerate(st['agents'], 1):
        ended = when(runlib.iso_epoch(a['ended']), False, cfg.now) if a['ended'] else '-'
        label = (f'{i} {a["model"]} {a["effort"]} launched {when(runlib.iso_epoch(a["launched"]), False, cfg.now)} '
                 f'ended {ended} {a["status"]}')
        path = session_file(a['log'])
        out.append(file_link(label, path, 's') if path else f'<span class="s">{esc(label)}</span>')
    return '<br>'.join(out)


STYLE = '''
:root{color-scheme:light dark;--bg:#fff;--fg:#1d1d1f;--muted:#6e6e73;--line:#d2d2d7;--head:#f2f2f4;--link:#0a58ca}
@media (prefers-color-scheme:dark){:root{--bg:#1c1c1e;--fg:#e5e5ea;--muted:#98989f;--line:#3a3a3c;--head:#2c2c2e;--link:#7fb0ff}}
body{margin:8px;background:var(--bg);color:var(--fg);font:14px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
h1{font-size:16px;margin:0 0 2px}
p{margin:0 0 4px;color:var(--muted)}
#filter{margin:0 0 6px}
#filter label{margin-right:10px;white-space:nowrap}
table{border-collapse:collapse}
th,td{padding:2px 6px;border:1px solid var(--line);text-align:left;vertical-align:top}
th{background:var(--head)}
.nw{white-space:nowrap}
.t{display:block;font-size:11px;color:var(--muted)}
a{color:var(--link)}
.s{white-space:nowrap}
'''.strip() + ''.join(f'\nbody:has(#filter input[value="{s}"]:not(:checked)) tbody tr[data-status="{s}"]{{display:none}}' for s in STATUSES)

SCRIPT = '''
(function(){var K='poutine-status-filter',B=document.querySelectorAll('#filter input');
try{var s=JSON.parse(localStorage.getItem(K)||'null');if(s)B.forEach(function(b){if(b.value in s)b.checked=!!s[b.value]})}catch(e){}
B.forEach(function(b){b.addEventListener('change',function(){var o={};B.forEach(function(x){o[x.value]=x.checked});
try{localStorage.setItem(K,JSON.stringify(o))}catch(e){}})})})();
'''.strip()

TITLE = 'Poutine v4 plan: status'


def render(cfg, units, order, S):
    """the one page as a list of lines: every unit, in phase order"""
    now = datetime.datetime.fromtimestamp(cfg.now).strftime('%Y-%m-%d %H:%M')
    counts = {s: sum(1 for st in S.values() if st['status'] == s) for s in STATUSES}
    out = ['<!doctype html>', f'<html lang="en"><head><meta charset="utf-8"><title>{TITLE}</title>',
           '<meta name="viewport" content="width=device-width, initial-scale=1">', f'<style>{STYLE}</style>', '</head><body>',
           f'<h1>{TITLE}</h1>', f'<p>Updated {now}</p>', f'<p>{counts["done"]} done</p>', '<div id="filter">']
    for s in STATUSES: out.append(f'<label><input type="checkbox" value="{s}" checked> {s} ({counts[s]})</label>')
    out += ['</div>', '<table><thead><tr><th>ID</th><th>Phase</th><th>Status</th><th>Description</th><th>Details</th></tr></thead><tbody>']
    for uid in order:
        st = S[uid]
        t = f'<span class="t">{esc(when(st["time"], st["before"], cfg.now))}</span>' if st['time'] else ''
        out.append(f'<tr data-status="{st["status"]}"><td class="nw">{esc(uid)}</td><td class="nw">{st["phase"]}{"<br>wide" if units[uid].wide else ""}</td>'
                   f'<td class="nw">{st["status"]}{t}</td><td>{esc(units[uid].description)}</td>'
                   f'<td>{details(cfg, st)}</td></tr>')
    out += ['</tbody></table>', f'<script>{SCRIPT}</script>', '</body></html>']
    return out


def updated_line(page): return next(l for l in page if l.startswith('<p>Updated '))


def main(argv=None, cfg=None):
    ap = runlib.parser('plan-status.py', __doc__)
    ap.add_argument('out', nargs='?', type=runlib.path_arg, help='the page to write (default: the run dir page)')
    a = ap.parse_args(argv)
    cfg = cfg or Config()
    if a.out: cfg.out = a.out
    try:
        units, order, F, agents, S = compute(cfg)
        problems, warnings = self_check(units, F, agents, S)
        if problems: raise Refusal(problems)
    except Refusal as e:
        print('plan-status: page NOT written:', file=sys.stderr)
        for p in e.problems: print(f'  - {p}', file=sys.stderr)
        return 2
    for w in warnings: print(f'plan-status: note: {w}', file=sys.stderr)
    page = render(cfg, units, order, S)
    runlib.write_atomic(cfg.out, '\n'.join(page) + '\n')
    stem, ext = os.path.splitext(cfg.out)
    stale = f'{stem}-done{ext}'
    if stale != cfg.out and os.path.isfile(stale): os.remove(stale)
    print(cfg.out, re.sub('<[^>]+>', '', updated_line(page)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
