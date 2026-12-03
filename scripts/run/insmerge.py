#!/usr/bin/env python3
# Resolves diff3 hunks where both sides only insert text into the base: applies every insert (ours first at a tie).
import sys,difflib
import runlib
ap=runlib.parser('insmerge.py', 'insmerge.py FILE: resolves diff3 hunks where both sides only insert text into the base: applies every insert (ours first at a tie).')
ap.add_argument('file', type=runlib.path_arg)
p=ap.parse_args().file; s=open(p, encoding='utf-8').read()
def fn(_whole, o, b, t):
    edits=[]
    for k,x in enumerate((o,t)):
        for op,i1,i2,j1,j2 in difflib.SequenceMatcher(None,b,x,autojunk=False).get_opcodes():
            if op=='equal': continue
            if op!='insert': raise SystemExit('not insert-only')
            edits.append((i1,k,x[j1:j2]))
    r=b
    for i,k,txt in sorted(edits,key=lambda e:(-e[0],-e[1])): r=r[:i]+txt+r[i:]
    return r
s=runlib.sub_diff3(s, fn); open(p,'w', encoding='utf-8').write(s); print('ok')
