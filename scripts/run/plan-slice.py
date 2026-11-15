#!/usr/bin/env python3
"""plan-slice.py <plan> <unit ids...>
A unit id is a plan item or any unit of plan/units.tsv: a part (35b) slices its parent item; a side batch (S18e) has
no slice (its spec is tasks/<id>/item.md) and is refused.
Writes a per-segment slice of the compact plan to $SLICEDIR (default <run>/plan/slices)/seg-<timestamp>.txt
and prints "<path> <bytes> <md5>" on stdout. stdlib only. Exit 1 on any error. Run state: POUTINE_RUN_DIR (runlib)."""
import sys, os, re, hashlib, datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402
import unit  # noqa: E402

ITEM = runlib.PLAN_ITEM
NUMREF = [re.compile(r'#(\d+(?:\.\d+)?)\b'),
          re.compile(r'(?<!report )\b(?:[Ss]lots?|[Ii]tems?|builds on|[Ss]ee|moved to|MOVED to)\s+(\d+(?:\.\d+)?)\b'),
          re.compile(r'\((\d+(?:\.\d+)?)[;),]'),
          re.compile(r'(?<![\d.])(\d+\.\d)(?![\d.])')]
IDTOK = re.compile(r'(?<![A-Za-z0-9-])([A-Z][A-Z0-9]{0,5}(?:-[A-Z0-9]{1,4})?-?\d+[a-z]?)(?![A-Za-z0-9])')

def find(lines, pred, start=0):
    for i in range(start, len(lines)):
        if pred(lines[i]): return i
    raise SystemExit('slice: marker not found')

def item_of(uid):
    """the plan item a declared unit's slice is cut from"""
    try: kind, item, _, _ = unit.resolve(RUN, uid)
    except unit.Refused as e: raise SystemExit(f'slice: {e}')
    if item is None: raise SystemExit(f'slice: {uid} is a {kind}: its spec is {RUN.task(uid, "item.md")}, it has no plan slice')
    return item

def main():
    global RUN
    ap = runlib.parser('plan-slice.py', __doc__)
    ap.add_argument('plan', type=runlib.path_arg); ap.add_argument('ids', nargs='+', metavar='id')
    a = ap.parse_args()
    RUN = runlib.start()
    plan, ids = a.plan, a.ids
    text = open(plan, encoding='utf-8').read()
    L = runlib.split_lines(text)
    i_rules = find(L, lambda s: s.startswith('STANDING RULES'))
    i_order = find(L, lambda s: s.startswith('THE ORDER (THE ONLY ORDERING'))
    i_tier1 = find(L, lambda s: s.startswith('TIER 1: FIX'), i_order)
    i_reorder = find(L, lambda s: s.startswith('REORDER v5'), i_tier1)
    i_s14 = find(L, lambda s: s.startswith('SWEEP 14 full report:'), i_reorder)
    i_cmp = find(L, lambda s: s.startswith('COMPONENTS SPEC'), i_s14)
    i_base = find(L, lambda s: s.startswith('BASE PLAN'), i_cmp) - 1   # the ==== line before it
    i_tail = find(L, lambda s: s.startswith('SWEEP 15 full report:'), i_base)
    items, order = {}, []
    for k in range(i_tier1 - 1, i_reorder):
        m = ITEM.match(L[k])
        if m: items[m.group(1)] = L[k]; order.append(m.group(1))
    ids = list(dict.fromkeys(x if x in items else item_of(x) for x in ids))
    bad = [x for x in ids if x not in items]
    if bad: raise SystemExit('slice: unknown item ids: ' + ' '.join(bad))
    seg = set(ids)
    # finding-ID owners: first token after the tag, and every "+ ID (" clause
    owners = {}
    for n in order:
        body = ITEM.match(items[n]).group(3)
        heads = [body.split(' ', 1)[0].strip('(),;:')] + re.findall(r'\+ ([A-Z][A-Za-z0-9-]*\d[a-z]?)[ :(]', body)
        for h in heads:
            if IDTOK.fullmatch(h) and not re.fullmatch(r'D\d+[a-z]?', h): owners.setdefault(h, set()).add(n)
    refs, why = set(), {}
    for n in ids:
        body = ITEM.match(items[n]).group(3)
        for rx in NUMREF:
            for r in rx.findall(body):
                if r in items and r not in seg: refs.add(r); why.setdefault(r, set()).add(f'#{n} cites {r}')
        for tok in set(IDTOK.findall(body)):
            for o in owners.get(tok, ()):
                if o not in seg: refs.add(o); why.setdefault(o, set()).add(f'#{n} cites {tok}')
    allt = ' '.join(items[n] for n in list(seg) + list(refs))
    want_cmp = bool(seg & {'9.1', '9.2', '9.3'} or refs & {'9.1', '9.2', '9.3'} or re.search(r'\bCMP|COMPONENTS SPEC|component owner|Artifactory', allt))
    out = []
    # 1 header, with the item-5 directive only when item 5 is in this segment
    hdr = L[:i_rules]
    if '5' not in seg:
        h2, skip = [], False
        for s in hdr:
            if s.startswith('  - ONE-OFF ITEM 5 DIRECTIVE'):
                skip = True; h2.append('  - (ONE-OFF ITEM 5 DIRECTIVE omitted from this slice: item 5 is not in this segment.)'); continue
            if skip and (s.startswith('  - ') or not s.startswith('    ')): skip = False
            if not skip: h2.append(s)
        hdr = h2
    out += hdr
    out.append('PLAN SLICE for segment items [' + ' '.join(ids) + '] (generated ' + datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S %Z').strip() + ' by scripts/run/plan-slice.py from ' + plan + ').')
    out.append('  S24 SLICE RULE: this is a SLICE. The full plan is ' + RUN.plan_compact + ' and the full sweep reports + SPEC LIBRARY are ' + RUN.plan_reference + '. For anything not in this slice (another item, a spec section, a sweep finding ID), READ THOSE FILES; never guess. The full plan wins over this slice if they ever differ.')
    out.append('')
    # 2 standing rules + rule checklist, 3 ORDER header (verbatim)
    out += L[i_rules:i_tier1 - 1]
    # 4 compact ORDER
    out.append('THE ORDER, COMPACT (titles only; ">>" = this segment, "+" = full text below as a referenced item; full text of every item is in the full plan):')
    for k in range(i_tier1 - 1, i_reorder):
        s = L[k]; m = ITEM.match(s)
        if not m: out.append(s); continue
        n, body = m.group(1), m.group(3)
        t = body if len(body) <= 150 else body[:150].rsplit(' ', 1)[0] + ' …'
        mark = '>>' if n in seg else ('+ ' if n in refs else '  ')
        out.append(f'{mark}{n}. [model: {m.group(2)}] {t}')
    out.append('')
    out.append('SEGMENT ITEMS (full text, verbatim from THE ORDER):')
    out += [items[n] for n in ids]
    out.append('')
    if refs:
        out.append('REFERENCED ITEMS (full text, verbatim; cited by the segment items, one level; context only, do NOT do them in this segment):')
        for n in order:
            if n in refs: out.append(f'  [ref: {"; ".join(sorted(why[n]))}]'); out.append(items[n])
        out.append('')
    out += L[i_reorder:i_s14]           # REORDER v5 + BORDERLINE CALLS (small, always)
    if want_cmp: out += L[i_s14:i_base]  # COMPONENTS SPEC, CMP0-2, CMP DEPENDENCIES, ARTIFACTORY FIT
    else: out += L[i_s14:i_cmp] + ['COMPONENTS SPEC: not needed for these items; it is in the full plan.', '']
    out += L[i_base:]                    # BASE PLAN requirements + sweep/spec-library pointers
    data = ('\n'.join(out) + '\n').encode('utf-8')
    d = os.environ.get('SLICEDIR') or RUN.slices
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, 'seg-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.txt')
    with open(p + '.tmp', 'wb') as f: f.write(data)
    os.replace(p + '.tmp', p)
    print(p, len(data), hashlib.md5(data, usedforsecurity=False).hexdigest(), 'refs=' + ','.join(n for n in order if n in refs), 'cmp=' + ('yes' if want_cmp else 'no'))

if __name__ == '__main__':
    try: main()
    except SystemExit as e:
        if e.code not in (0, None): print(e.code, file=sys.stderr); sys.exit(1)
    except Exception as e:
        print('slice: error: %r' % (e,), file=sys.stderr); sys.exit(1)
