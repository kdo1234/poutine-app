#!/usr/bin/env python3
"""plan-deps.py PLAN TSV NEXT SKIPPED -> 'independent: ...' (exit 0) or 'dependent: <reason>' (exit 1).
Conservative: when unsure, treat it as dependent. Read-only.
Dependent if: either item's THE ORDER text cannot be found; the skipped item ends a tier (TIEREND);
NEXT's text names the skipped item (#X, item/step/from/in/after/of X, or a dotted id like 12.2 anywhere);
the skipped item's text names NEXT; NEXT's text says it extends/reuses/needs something "already built"
in an item that is not done yet... (covered by the id rules); or NEXT mentions a plan code
(e.g. W5, SE2, GH3) that the skipped item introduces (first item in THE ORDER that mentions it) and
that is not a ubiquitous standard (mentioned by >= 12 items)."""
import sys, re, collections
sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))
import runlib  # noqa: E402
ap = runlib.parser('plan-deps.py', __doc__)
ap.add_argument('plan', type=runlib.path_arg); ap.add_argument('tsv', type=runlib.path_arg); ap.add_argument('next'); ap.add_argument('skipped')
_a = ap.parse_args()
plan, tsv, nxt, sk = _a.plan, _a.tsv, _a.next, _a.skipped
TIEREND = {'38.1', '89', '104'}
try:
    text = open(plan, encoding='utf-8', errors='replace').read()
    order = [l.split('\t')[0].strip() for l in open(tsv, encoding='utf-8') if l.strip()]
except Exception as e:
    print(f'dependent: cannot read plan/tsv ({e})'); sys.exit(1)
items = {}
for m in re.finditer(r'(?m)^\s{1,4}(\d+(?:\.\d+)?)\. \[model:[^\]]*\](.*(?:\n(?!\s{1,4}\d+(?:\.\d+)?\. \[model:)(?!\S).*)*)', text):
    items.setdefault(m.group(1), m.group(2))
if sk in TIEREND:
    print(f'dependent: skipped item {sk} ends a tier (phase-end gate)'); sys.exit(1)
if nxt not in items or sk not in items:
    print(f'dependent: item text not found for {nxt if nxt not in items else sk} in THE ORDER'); sys.exit(1)
def names(t, x):
    xe = re.escape(x)
    if '.' in x and re.search(r'(?<![\d.])' + xe + r'(?![\d])', t): return True
    return bool(re.search(r'(?:#|\b(?:items?|steps?|from|in|after|of|before|see|with|by)\s+(?:#)?)' + xe + r'(?![\d.]\d|\d)', t, re.I))
if names(items[nxt], sk): print(f'dependent: item {nxt} text names item {sk}'); sys.exit(1)
if names(items[sk], nxt): print(f'dependent: item {sk} text names item {nxt}'); sys.exit(1)
coderx = re.compile(r'\b([A-Z]{1,4}\d{1,3}[a-z]?)\b')
users = collections.defaultdict(list)
for i in order:
    for c in set(coderx.findall(items.get(i, ''))): users[c].append(i)
intro = {c for c, us in users.items() if us and us[0] == sk and len(us) < 12}
shared = sorted(intro & set(coderx.findall(items[nxt])))
if shared: print(f'dependent: item {nxt} uses code(s) {",".join(shared[:6])} introduced by item {sk}'); sys.exit(1)
print(f'independent: item {nxt} does not name item {sk} or use codes it introduces'); sys.exit(0)
