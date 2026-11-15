#!/usr/bin/env python3
"""followups-collect.py ITEM - copy follow-up bullets from <run>/tasks/ITEM/handoff.md into the ledger <run>/ledger.md
under '## ITEM (collected from handoff, untriaged)', skipping any bullet the ledger already holds.
Only the handoff is read (the report repeats it and adds summary lines). A bullet counts when it sits
under a heading or bold label mentioning follow-up, trap, deferred, known gap, not done, behaviour change,
left for later or open question. A bullet is already held when a line in the ledger's sections for this
item shares at least half of its words (agents write their own '## ITEM' section first). Run state: POUTINE_RUN_DIR (runlib)."""
import os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runlib  # noqa: E402
ap = runlib.parser('followups-collect.py', __doc__)
ap.add_argument('item')
item = ap.parse_args().item
RUN = runlib.start()
src = RUN.task(item, 'handoff.md'); led = RUN.ledger
if not os.path.exists(src): sys.exit(f'no handoff for {item}')
key = re.compile(r'follow-?ups?|traps?|deferred|known gaps?|not done|behaviou?r changes?|left for later|open questions?', re.I)
out, on = [], False
for line in runlib.split_lines(open(src, encoding='utf-8').read()):
    head = re.match(r'\s*(#+\s*(.+)|\*\*(.+?)\*\*:?\s*$|([A-Z][^.]{2,60}):\s*$)', line)
    if head and not line.lstrip().startswith(('-', '*  ')):
        on = bool(key.search(line)); continue
    if on and re.match(r'\s*[-*]\s+\S', line):
        out.append(re.sub(r'^\s*[-*]\s+', '', line).strip())
ledger = open(led, encoding='utf-8').read() if os.path.exists(led) else ''
words = lambda t: set(re.findall(r'[a-z0-9_.]{3,}', t.lower()))
held, cur = [], None
for line in runlib.split_lines(ledger):
    m = re.match(r'##\s+(\S+)', line)
    if m: cur = m.group(1); continue
    if cur == item and line.startswith('- '): held.append(words(line))
def is_held(t):
    w = words(t)
    return t[:80] in ledger or any(w and len(w & h) >= 0.5 * len(w) for h in held)
new = [t for t in out if not is_held(t)]
if new:
    with open(led, 'a', encoding='utf-8') as f:
        f.write(('' if ledger.endswith('\n') else '\n') + f'\n## {item} (collected from handoff, untriaged)\n' + ''.join(f'- [ ] {t} — status: UNTRIAGED\n' for t in new))
print(f'{item}: {len(out)} follow-up bullets in handoff, {len(new)} new to the ledger')
