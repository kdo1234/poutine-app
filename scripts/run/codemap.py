#!/usr/bin/env python3
"""codemap.py ITEM SLICE REPO OUT [CAP]  -- read-only code map for one plan item.
Reads the item's slice text (for a side batch, SLICE is its tasks/<id>/item.md, read whole), finds mentioned files and identifiers, resolves them with
git ls-files / git grep at HEAD's worktree (no writes, --no-optional-locks), and writes a
<=CAP-byte markdown map (files, concern owners/pins, likely tests) to OUT. The full plans come from the run dir
(POUTINE_RUN_DIR, runlib)."""
import sys, re, subprocess, json, collections, os
env = dict(os.environ, GIT_OPTIONAL_LOCKS='0')
def git(*a, ok=(0, 1)):
    p = subprocess.run(['git', '--no-optional-locks', '-C', repo] + list(a), capture_output=True, text=True, env=env, timeout=30)
    return p.stdout if p.returncode in ok else ''

from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402
ap = runlib.parser('codemap.py', __doc__)
ap.add_argument('item'); ap.add_argument('slice', type=runlib.path_arg); ap.add_argument('repo', type=runlib.path_arg)
ap.add_argument('out', type=runlib.path_arg); ap.add_argument('cap', nargs='?', type=int, default=4096)
_a = ap.parse_args()
item, slicef, repo, out, cap = _a.item, _a.slice, _a.repo, _a.out, _a.cap
RUN = runlib.start()
PLANS = [RUN.plan_compact, RUN.plan_reference]
NOHIST = bool(os.environ.get('CODEMAP_NO_HISTORY'))
# files that standing rules make every item mention; kept only when the item or its definitions name them
BOILER = {'package.json', 'scripts/gate.mjs', 'config/principle-ratchets.json', 'config/duplication-baseline.json',
          'config/concern-owner-allowlist.json', 'scripts/check-concern-owners.mjs', 'docs/technical-guide.md'}
def is_boiler(f): return f in BOILER or bool(re.match(r'tsconfig[\w.]*\.json$', f.rsplit('/', 1)[-1]))
def rd(p):
    try: return open(p, encoding='utf-8', errors='replace').read()
    except OSError: return ''
text = rd(slicef)
# 1. the item's own ORDER line (full text, from the "SEGMENT ITEMS" section of the slice, else any line "  ITEM. ")
m = (re.search(r'(?m)^  ' + re.escape(item) + r'\. \[model: \w+\] .*$', text)
     or re.search(r'(?m)^\s*' + re.escape(item) + r'\. .*(?:\n(?!\s*\d+(?:\.\d+)?\. ).*)*', text))
own = m.group(0) if m else (text if os.path.basename(slicef) == 'item.md' else '')   # a side batch: its whole spec
def expand(s):
    out = []
    for mm in re.finditer(r'(?<![\w/.`-])([A-Z][A-Z0-9]{0,5}(?:-[A-Z0-9]{1,4})?-?\d+(?:-\d+)?)([a-z])(?:[-–]([a-z])\b)?', s):
        base, a, b = mm.groups()
        if b and b > a and ord(b) - ord(a) < 8: out += [base + chr(c) for c in range(ord(a), ord(b) + 1)]
        else: out.append(base + a)
    for mm in re.finditer(r'(?<![\w/.`-])([A-Z][A-Z0-9]{0,5}(?:-[A-Z0-9]{1,4})?-?\d+(?:-\d+)?)(?![\w-])', s): out.append(mm.group(1))
    # "A2a/A2b" and "J4-1" style are covered above; keep plan-ish tokens only
    return [c for c in dict.fromkeys(out) if not re.fullmatch(r'(?:UTF|SHA|MD|SQL|ISO|SHA256|HTTP|HTTPS|TLS|ES|TS|CI|OS|IOS)-?\d+[a-z]?|[A-Z]\d{3,}', c)]
body = re.sub(r'^\s*[\d.]+\.\s*\[model: \w+\]\s*', '', own)
# the "head" = text before the first " + CODE (" extra segment; extra segments are definitions inside the item line
segsplit = re.split(r' \+ (?=[A-Z][A-Za-z0-9-]*\d[a-z]? )', body)
headtxt = segsplit[0]
defined_inline = set()
for sg in segsplit[1:]:
    mm = re.match(r'([A-Z][A-Za-z0-9-]*\d[a-z]?)', sg)
    if mm: defined_inline.add(mm.group(1))
first = headtxt.split(' ', 1)[0].strip('(),;:')
codes = expand(headtxt[:1500])[:14]
codes += [c for c in sorted(defined_inline) if c not in codes][:10]
# 2. definition paragraphs elsewhere (slice first, then compact plan, then reference) for head codes not defined in the item line
srcs = [text] + [rd(p) for p in PLANS if os.path.abspath(p) != os.path.abspath(slicef)]
def_paras = {}
for c in codes:
    if c in defined_inline: continue
    rxs = [re.compile(r'(?m)^\s*(?:[-*>]\s*)?(?:\*\*)?' + re.escape(c) + r'(?:\*\*)?(?=[\s(:/,])[^\n]*'),
           re.compile(r'\+ ' + re.escape(c) + r' \([^\n]*?(?= \+ [A-Z][A-Za-z0-9-]*\d[a-z]? \(|$)', re.M)]
    for src in srcs:
        hit = None
        hm = re.search(r'(?m)^#{1,5} ' + re.escape(c) + r'(?=[\s(:\u2014-])[^\n]*\n(?:(?!#{1,5} )[^\n]*\n?)*', src)  # "### SE2 - title" spec section
        if hm: hit = hm.group(0)
        for rx in ([] if hit else rxs):
            for mm in rx.finditer(src):
                s = mm.group(0)
                if s.lstrip().startswith(own[:40].lstrip()) and own: continue  # that is the item line itself
                hit = s; break
            if hit: break
        if hit: def_paras[c] = hit[:2500]; break
defs = '\n'.join(def_paras.values())
files = runlib.split_lines(git('ls-files'))
files = [f for f in files if f and not f.startswith(('node_modules/', 'docs/vendor/'))]
byname = collections.defaultdict(list)
for f in files: byname[f.rsplit('/', 1)[-1]].append(f)
fset = set(files)
_WORD = re.compile(r'\w')
_EXTS = ('tsx', 'ts', 'mjs', 'cjs', 'js', 'json', 'swift', 'sh', 'yml', 'yaml', 'plist', 'css', 'html')


def _word(c):
    return _WORD.fullmatch(c) is not None


def _blocked(c):
    return c in '/.-' or _word(c)


def _path_char(c):
    return c in '@/.-' or _word(c)


def _boundary(text, end):
    return end >= len(text) or not _word(text[end])


def _ext_end(text, dot):
    start = dot + 1
    n = len(text)
    for ext in _EXTS:
        end = start + len(ext)
        if end <= n and text.startswith(ext, start) and _boundary(text, end):
            return end
    return -1


def _prefix_ok(prefix):
    """Segment/filename split: slashes separate parts, and @ stays in segments only."""
    if not prefix:
        return False
    parts = prefix.split('/')
    *segs, last = parts
    for seg in segs:
        if not seg or any(c not in '.@-' and not _word(c) for c in seg):
            return False
    return bool(last) and all(c in '.-' or _word(c) for c in last)


def _path_end(text, i):
    n = len(text)
    j = i
    while j < n and _path_char(text[j]):
        j += 1
    k = j - 1
    while k > i:
        if text[k] == '.':
            end = _ext_end(text, k)
            if end >= 0 and _prefix_ok(text[i:k]):
                return end
        k -= 1
    return -1


def find_paths(text):
    """Paths the old path regex found. One left-to-right pass, no nested quantifiers."""
    out = []
    i = 0
    n = len(text)
    while i < n:
        if i and _blocked(text[i - 1]):
            i += 1
            continue
        end = _path_end(text, i)
        if end < 0:
            i += 1
            continue
        out.append(text[i:end])
        i = end
    return out


def path_fullmatch(text):
    return _path_end(text, 0) == len(text) and len(text) > 0
score = collections.Counter(); why = collections.defaultdict(set)
def resolve(p):
    if p in fset: return [p]
    suf = [f for f in files if f.endswith('/' + p)]
    if suf: return suf[:3]
    return byname.get(p.rsplit('/', 1)[-1], [])[:3]
for src, w, tag in ((own, 6, 'named'), (defs, 4, 'named-in-def')):
    for p in set(find_paths(src)):
        for f in resolve(p):
            score[f] += w; why[f].add(tag)
idrx = re.compile(r'`([A-Za-z_][\w.:-]{3,60})`|\b([a-z]+[A-Z][A-Za-z0-9]{3,}|[A-Z][a-z]+[A-Z][A-Za-z0-9]{2,})\b')
ids = collections.Counter()
for src, w in ((own, 3), (defs, 3)):
    for a, b in idrx.findall(src):
        t = (a or b).strip('.:')
        if '/' in t or path_fullmatch(t) or len(t) < 5: continue
        ids[t] += w
generic = []
cand = [i for i, _ in ids.most_common(24)]
GREP = ['grep', '-l', '-w', '-F', '-I']
EXC = ['--', '.', ':!*.md', ':!docs/**', ':!*.lock', ':!package-lock.json']
with ThreadPoolExecutor(6) as ex:
    res = list(ex.map(lambda i: [h for h in runlib.split_lines(git(*GREP, i, *EXC)) if h], cand))
for ident, hits in zip(cand, res):
    if not hits: continue
    if len(hits) > 12: generic.append(f'{ident}({len(hits)})'); continue
    for h in hits:
        score[h] += 3.0 / len(hits); why[h].add(ident)
# 2b. kebab-case terms in the item/definitions (poutine-view -> poutineViewBlock.ts): file basenames starting with the joined term
STOPTERMS = {'read-only', 'plain-text', 'round-trip', 'catch-all', 'follow-up', 'rich-text', 'write-only', 'non-empty', 'built-in', 'in-place', 'run-time', 'real-time', 'top-level', 'one-off', 'opt-in', 'opt-out', 'end-to-end'}
lower = collections.defaultdict(list)
for f in files:
    if not re.search(r'\.(test|spec)\.', f): lower[re.sub(r'\.[^.]+$', '', f.rsplit('/', 1)[-1]).lower()].append(f)
for term in set(re.findall(r'(?<![\w-])([a-z][a-z0-9]+(?:-[a-z0-9]+)+)(?![\w-])', own + '\n' + defs)):
    j = term.replace('-', '')
    if len(j) < 8 or term in STOPTERMS: continue
    hits = sorted({f for n, fs in lower.items() if n.startswith(j) for f in fs})
    if 0 < len(hits) <= 5:
        for h in hits: score[h] += 2.0; why[h].add('term:' + term)
# 3. git history evidence: commits whose message mentions one of the item's codes
hist_codes = []
if not NOHIST:
    hist_codes = [c for c in codes if len(c) >= 3 or c[0] in 'RNXZ'][:10]
    def hlog(c):
        return c, git('log', '--all', '-n', '20', '-i', '-E', '--grep', r'(^|[^A-Za-z0-9])' + re.escape(c) + r'([^A-Za-z0-9]|$)', '--name-only', '--format=%x00%H')
    with ThreadPoolExecutor(6) as ex: hres = list(ex.map(hlog, hist_codes))
    for c, outp in hres:
        blks = outp.split('\x00')[1:]
        noisy = 0.5 if len(blks) >= 20 else 1.0   # a code that matches 20+ commits is probably a generic tag
        for blk in blks:
            fl = [x for x in runlib.split_lines(blk)[1:] if x]
            if not fl or len(fl) > 60: continue
            for f in fl:
                if f in fset and not f.endswith(('.md', '.lock', '-lock.json')):
                    score[f] += 2.0 * noisy * min(1.0, 8.0 / len(fl)) * (0.3 if is_boiler(f) else 1)
                    why[f].add('history:' + c)
# 2c. siblings: files in the same directory sharing the stem of a strongly matched file (MarkdownBodyEditorModel.ts -> MarkdownBodyEditor.tsx)
for f, s in list(score.most_common(8)):
    if s < 3 or re.search(r'\.(test|spec)\.', f) or is_boiler(f): continue
    d, _, nm = f.rpartition('/'); ws = re.findall(r'[A-Z][a-z0-9]+', nm.split('.')[0])
    stem = ''.join(ws[:3]) if len(ws) >= 3 else ''
    if len(stem) < 10: continue
    for g in fset:
        if g.rpartition('/')[0] == d and g != f and g.rpartition('/')[2].startswith(stem) and not re.search(r'\.(test|spec)\.', g):
            score[g] += 0.5 * s; why[g].add('sibling:' + stem)
for f in list(score):
    if is_boiler(f) and f not in own and f not in defs:
        named = any(p == f or p == f.rsplit('/', 1)[-1] for p in find_paths(own + '\n' + defs))
        if not named: score[f] *= 0.2
top = [f for f, _ in score.most_common(60) if not re.search(r'\.test\.|/__tests__/|\.spec\.', f)][:16]
top = [f for f in top if score[f] >= 1.0]
tests = collections.OrderedDict()
testfiles = [f for f in files if re.search(r'\.(test|spec)\.[cm]?[jt]sx?$', f) or f.endswith('Tests.swift')]
for f in top:
    stem = re.sub(r'\.[^.]+$', '', f.rsplit('/', 1)[-1])
    for t in testfiles:
        tn = t.rsplit('/', 1)[-1]
        if tn.startswith(stem + '.') or tn.startswith(stem + 'Tests'): tests.setdefault(t, f)
    if sum(1 for v in tests.values() if v == f) == 0 and len(stem) > 5:
        for t in runlib.split_lines(git('grep', '-l', '-F', stem, '--', '*.test.ts', '*.test.tsx'))[:3]:
            if t: tests.setdefault(t, f + ' (imports)')
for f, _ in score.most_common(60):
    if re.search(r'\.test\.|\.spec\.', f) and score[f] >= 2: tests.setdefault(f, 'history/named' if any(w.startswith('history') for w in why[f]) else 'named')
owners = {}; pins = collections.defaultdict(list)
try:
    mjs = git('show', 'HEAD:scripts/check-concern-owners.mjs', ok=(0,))
    for cid, ow in re.findall(r"id:\s*'([\w-]+)',[^\S\n]*\n[^\S\n]*owners:\s*new Set\(\[([^\]]*)\]\)", mjs):
        owners[cid] = re.findall(r"'([^']+)'", ow)
    al = json.loads(git('show', 'HEAD:config/concern-owner-allowlist.json', ok=(0,)) or '{}').get('checks', {})
    for cid, v in al.items():
        if isinstance(v, dict):
            for f in top:
                if isinstance(v.get(f), int): pins[f].append(f'{cid}={v[f]}')
except Exception as e:
    owners['(owner lookup failed)'] = [str(e)[:80]]
L = [f'# Code map for item {item} (generated read-only from the item line, its code definitions and git history/grep at HEAD; hints, not a spec)', '']
L.append('Codes: ' + (', '.join(codes) or '(none found in the item line)') + ('; definitions found for: ' + ', '.join(def_paras) if def_paras else '') + ('; history searched: ' + ', '.join(hist_codes) if hist_codes else ''))
L.append('')
L.append('## Likely files (score, why; concern pins from config/concern-owner-allowlist.json)')
for f in top:
    w = sorted(why[f], key=lambda s: (not s.startswith('named'), s.startswith('history'), s))[:4]
    L.append(f'- {f}  [{score[f]:.1f}; {", ".join(w)}]' + (f'  pins: {", ".join(pins[f])}' if pins[f] else ''))
if not top: L.append('- (nothing found: no file, identifier or commit evidence for the item codes; search yourself)')
L += ['', '## Likely tests']
L += [f'- {t}  (for {v})' for t, v in list(tests.items())[:14]] or ['- (none found by name; run the related tests for what you change)']
touched = {f for f in top}
rel = [f'{c} -> {", ".join(o)}' for c, o in owners.items()]
L += ['', '## Concern owners (check-concern-owners.mjs; put new code of that kind in the owner)'] + [f'- {r}' for r in rel]
if generic: L += ['', 'Too generic to map: ' + ', '.join(generic[:10])]
s = ''
for line in L:
    if len((s + line + '\n').encode()) > cap - 40: s += '- (truncated at ~4 KB)\n'; break
    s += line + '\n'
tmp = out + '.tmp'; open(tmp, 'w', encoding='utf-8').write(s); os.replace(tmp, out)
print(f'codemap item={item} files={len(top)} tests={len(tests)} bytes={len(s.encode())}')
