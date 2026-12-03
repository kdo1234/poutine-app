#!/usr/bin/env python3
"""agent-efficiency.py - one line per running agent in the registry (state/active-agents, written by launch.py):
steps, commands, context, last-10-minute activity, and best-practice adoption over the whole run:
tsrefs/swiftrefs use vs whole-repo rg symbol searches, gate-why vs raw gate-log reads, Swift outside heavy-run,
fixture check before commits, temp files in the shared scratchpad, batching. Each slip prints a NUDGE line the
parent sends to that agent as a method tip (never a push to finish). Logs of each harness are read through
runlib.read_agent_log; an agent whose log has a final result is skipped. Finished agents come from
state/agents-history.tsv (moved there by `launch.py done`): the last line names the five newest. Run state:
POUTINE_RUN_DIR (runlib)."""
import json, os, re, sys, datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402
runlib.parser('agent-efficiency.py', __doc__).parse_args()
RUN = runlib.start()
now = datetime.datetime.now(datetime.timezone.utc); out = []; nudges = []; nudge_keys = []
SYM = re.compile(r"\b(?:rg|grep)\s+(?:-[\w-]+\s+)*['\"]?\\?b?([A-Za-z_$][\w$]{3,})\\?b?['\"]?\s+((?:src|electron)\S*)")
BIG, BIG_NUDGE, CTX_BACKSTOP = 8000, 3, 200000   # a tool result over 8 KB; results over it that get a NUDGE; the context size that gets a NUDGE
SWIFT_SYM = re.compile(r"\b(?:rg|grep)\s+(?:-[\w-]+\s+)*['\"]?\\?b?([A-Z][\w]{3,})\\?b?['\"]?\s+((?:swift|mac)/\S*)")
for row in runlib.read_registry(RUN.active_agents):
    item, aid = row['unit'], row['id']
    log_path = runlib.resolved_agent_log(row['harness'], row['id'], row['log'])
    log = runlib.read_agent_log(row['harness'], log_path)
    if log is None or log.final: continue
    calls = len(log.calls); ctx = max([x['ctx'] for x in log.calls] or [0]); recent = []
    last = max([x['ts'] for x in log.calls] or [0]) or None
    steps = len({x['ts'] for x in log.calls})
    c = dict(tsrefs=0, rgsym=0, swiftrefs=0, rgswift=0, gatewhy=0, rawgate=0, swiftdirect=0, commits=0, scratch=0, batched=0, cmds=0, badwait=0, big=0)
    bigcmds = []
    for x in log.calls:
        s = x['command']
        if x.get('size', 0) > BIG:
            c['big'] += 1; bigcmds.append((x['tool'] + ': ' + s.strip().replace('\n', ' ')[:80]) if s else x['tool'])
        if (now.timestamp() - x['ts']) < 600: recent.append(s)
        if not s: continue
        c['cmds'] += 1
        c['tsrefs'] += 'tsrefs' in s; c['swiftrefs'] += 'swiftrefs' in s; c['gatewhy'] += 'gate-why' in s
        c['rawgate'] += ('poutine-gate/' in s and 'gate-why' not in s and 'vitest.json' not in s)
        c['swiftdirect'] += bool(re.search(r'(^|[;&|(]\s*)swift (test|build)', s)) and 'heavy-run' not in s
        c['commits'] += 'git commit' in s
        c['scratch'] += '/scratchpad/' in s
        # a hand-written wait: until/while loop that sleeps (wait-for is the only allowed wait), or any pgrep -f wait
        c['badwait'] += 'wait-for' not in s and bool(re.search(r'\b(until|while)\b[^;]*;\s*do\b.*\bsleep\b', s, re.S) or re.search(r'(until|while)[^;]*pgrep -f', s))
        c['batched'] += ('echo ---' in s) or s.count('\n') > 3
        c['rgsym'] += sum(1 for mm in SYM.finditer(s) if re.search(r'[a-z][A-Z]|^[A-Z][a-z]+[A-Z]', mm.group(1)))
        c['rgswift'] += sum(1 for mm in SWIFT_SYM.finditer(s) if not mm.group(2).startswith('ios'))
    def lone_search(d):
        # the command's main action is one search: rg/grep first (after an optional cd), nothing else run;
        # a grep that only filters another command's output (python, vitest, git, tail ... | grep) is not one
        body = re.sub(r'^\s*cd \S+\s*(;|&&)\s*', '', d.strip())
        if '\n' in body or 'echo ---' in body: return False
        if not re.match(r'(rg|grep|git grep)\b', body): return False
        return len(re.findall(r'(?:^|[;&]\s*)(rg|grep|git grep|sed|cat|python3|npx|node)\b', body)) == 1
    single = sum(1 for d in recent if lone_search(d))
    tests = sum(1 for d in recent if 'vitest' in d or 'swift test' in d)
    bigrecent = sum(1 for x in log.calls if x.get('size', 0) > BIG and (now.timestamp() - x['ts']) < 600)
    idle = int((now.timestamp() - last) // 60) if last else -1
    out.append(f"{item}: running {steps} steps, {calls} cmds, ctx {ctx//1000}K | last 10m: {len(recent)} cmds, {single} single searches, {tests} test runs, {bigrecent} results over 8 KB (total {c['big']}) | idle {idle}m"
               f" | tsrefs {c['tsrefs']}/rg-sym {c['rgsym']}, swiftrefs {c['swiftrefs']}/rg-swift {c['rgswift']}, gate-why {c['gatewhy']}/raw {c['rawgate']}, swift-direct {c['swiftdirect']}, bad waits {c['badwait']}, batched {c['batched']}/{c['cmds']}")
    tips = []
    if c['rgsym'] >= 3 and c['rgsym'] > 2 * c['tsrefs']: tips.append(f"use node scripts/dev/tsrefs.mjs (several names, --find) for who-uses-this lookups ({c['rgsym']} rg symbol searches vs {c['tsrefs']} tsrefs; it answers in ~0.1 s now)")
    if c['rgswift'] >= 3 and c['rgswift'] > 2 * c['swiftrefs']: tips.append(f"use node scripts/dev/swiftrefs.mjs <Symbol> --package <dir> for Swift references in swift/* and mac/* ({c['rgswift']} rg searches)")
    if c['rawgate'] >= 2 and c['rawgate'] > c['gatewhy']: tips.append(f"read gate failures with node scripts/dev/gate-why.mjs . ({c['rawgate']} raw gate-log reads)")
    if c['swiftdirect']: tips.append(f"run Swift tests/builds through scripts/heavy-run.sh ({c['swiftdirect']} direct runs)")
    if c['badwait']: tips.append(f"wait with scripts/dev/wait-for.sh --pid <pid> --max <s> or --line <regex> --file <log> --max <s>, never an until/while loop or pgrep -f, which matches its own shell and never ends ({c['badwait']} hand-written waits)")
    if c['scratch']: tips.append(f"keep temp files in {RUN.task(item, 'tmp')}/, not the shared scratchpad")
    if c['big'] >= BIG_NUDGE: tips.append(f"cap output at ~6 KB: head -c 6000, cut, --stat or a line range ({c['big']} results over 8 KB, last: {bigcmds[-1]})")
    c['ctx200'] = int(ctx > CTX_BACKSTOP)
    if c['ctx200']: tips.append(f"context is {ctx//1000}K, past the 200K backstop: commit the green work, write the handoff and the report, and stop")
    if single >= 8: tips.append(f"combine related searches into one command ({single} single searches in 10 min)")
    if tips: nudges.append(f"NUDGE {item} {aid}: " + '; '.join(tips)); nudge_keys.append((aid, {k: c[k] for k in ('rgsym', 'rgswift', 'rawgate', 'swiftdirect', 'scratch', 'badwait', 'big', 'ctx200')}))
# Nudge only on new slips since the last nudge for that agent (state in state/nudge-state.json).
state_path = RUN.nudge_state
try: state = json.load(open(state_path, encoding='utf-8'))
except Exception: state = {}
fresh = []
for n, key in zip(nudges, nudge_keys):
    aid, counts = key
    old = state.get(aid, {})
    if any(counts[k] > old.get(k, 0) for k in counts if k in ('rgsym', 'rgswift', 'rawgate', 'swiftdirect', 'scratch', 'badwait', 'big', 'ctx200')) or 'single searches in 10 min' in n:
        fresh.append(n); state[aid] = counts
os.makedirs(os.path.dirname(state_path), exist_ok=True)
with open(state_path, 'w', encoding='utf-8') as fh: json.dump(state, fh)
print(' || '.join(out) if out else 'no active agents')
ended = runlib.read_registry(RUN.agents_history, runlib.HISTORY_COLUMNS)[-5:]
if ended: print('finished: ' + ', '.join(f"{r['unit']} {r['id']} {r['status']} {r['ended']}" for r in reversed(ended)))
for n in fresh: print(n)
