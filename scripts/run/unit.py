#!/usr/bin/env python3
"""unit.py - one place for what a unit of plan/units.tsv is (a plan item, a part of one, or a side batch).

  brief <id>
      prints "slice: <plan item>" (or "slice: -" for a side batch) and then the brief's unit section:
      for a plan item, its title; for a part, "your part is X; the other parts are Y" with each part's scope
      (title and description), over the parent item's plan text; for a side batch, its spec tasks/<id>/item.md.
      claude-brief.py and plan-slice.py use it, so any declared unit id gets a brief.
  add <id> --item <item> --depends <ids> --title <text> --description <text> [--done-trailer <t>] [--shape wide|narrow]
      appends a row to plan/units.tsv (done trailer default: the id) after running the units checks on the file
      with the row added; a bad row (an undeclared parent, a duplicate id, an unknown dependency, an empty field)
      is refused and the file is left untouched.
Exit 2 when units.tsv (with the new row, for add) has a declaration problem (the same checks as plan-status.py),
the id is not declared, or a side batch has no item.md. Run state: POUTINE_RUN_DIR (runlib)."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402


class Refused(Exception):
    pass


def load(run):
    units, problems = runlib.parse_units(run.units)
    if problems: raise Refused('\n'.join(problems))
    return units


def plan_items(run):
    return {l.split('\t')[0].strip() for l in runlib.read_lines(run.plan_items) if l.strip() and not l.startswith('#')}


def scope(u): return f'{u.id}: {u.title}. {u.description}'


def resolve(run, uid, units=None):
    """(kind, plan item to slice or None, unit, other parts of its item) for a declared unit id"""
    units = units or load(run)
    if uid not in units: raise Refused(f'{uid} is not declared in {run.units}')
    u = units[uid]
    items = plan_items(run)
    others = [p for p in units.values() if p.item == u.item and p.id not in (uid, u.item)]
    if uid in items: return 'item', uid, u, others
    if u.item in items: return 'part', u.item, u, others
    return 'side batch', None, u, others


WIDE_NOTE = 'This is a WIDE unit: mechanical repetition goes in a script (rules/task-rules.md), land in short steps, and list your file set first.'


def brief(run, uid):
    item, lines = _brief(run, uid)
    wide = load(run)[uid].wide
    return item, lines + ([WIDE_NOTE] if wide else [])


def _brief(run, uid):
    kind, item, u, others = resolve(run, uid)
    if kind == 'item':
        return item, [f'YOUR UNIT: plan item {uid}: {u.title}. {u.description}']
    rest = '; '.join(scope(p) for p in others) or 'none'
    if kind == 'part':
        return item, [f'YOUR UNIT: {uid}, a part of plan item {item}. The plan text below is the whole of item {item}; do only your part.',
                      f'Your part is {scope(u)}', f'The other parts of {item} are: {rest}. Do not do their scope.']
    spec = run.task(uid, 'item.md')
    if not os.path.isfile(spec): raise Refused(f'{uid} is a side batch and has no spec at {spec}')
    lines = [f'YOUR UNIT: side batch {scope(u)}', f'Your spec is {spec} (verbatim below); there is no plan slice for it.']
    if u.item != uid: lines.append(f'It is a part of {u.item}; the other parts are: {rest}. Do not do their scope.')
    with open(spec, encoding='utf-8') as f: lines += ['', f.read().rstrip('\n')]
    return None, lines


def add(run, uid, item, depends, title, description, done='', shape='narrow'):
    row = [uid, done or uid, item, ','.join(d.strip() for d in depends.split(',') if d.strip()), title, description, shape]
    if any('\t' in f or '\n' in f for f in row): raise Refused('a field holds a tab or newline')
    line = '\t'.join(row)
    old = '\n'.join(runlib.read_lines(run.units))
    new = (old.rstrip('\n') + '\n' if old.strip() else '') + line + '\n'
    _, problems = runlib.parse_units(run.units, runlib.split_lines(new))
    if problems: raise Refused('refused, plan/units.tsv is unchanged:\n' + '\n'.join(problems))
    runlib.write_atomic(run.units, new)
    runlib.rebuild_status_page(run)
    return line


def main(argv=None):
    ap = runlib.parser('unit.py', __doc__)
    sub = ap.add_subparsers(dest='step', required=True)
    b = sub.add_parser('brief'); b.add_argument('id')
    d = sub.add_parser('add'); d.add_argument('id')
    for k in ('item', 'depends', 'title', 'description'): d.add_argument('--' + k, required=True)
    d.add_argument('--done-trailer', default='')
    d.add_argument('--shape', default='narrow', choices=runlib.SHAPES)
    a = ap.parse_args(argv)
    run = runlib.start(tools=False)
    try:
        if a.step == 'add':
            print(f'unit: added to {run.units}: {add(run, a.id, a.item, a.depends, a.title, a.description, a.done_trailer, a.shape)}'); return 0
        item, lines = brief(run, a.id)
    except Refused as e:
        print(f'unit: {e}', file=sys.stderr); return 2
    print(f'slice: {item or "-"}'); print('\n'.join(lines))
    return 0


if __name__ == '__main__':
    sys.exit(main())
