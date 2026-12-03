#!/usr/bin/env python3
# Resolves diff3 conflict hunks by a word-level 3-way merge (git merge-file over one word per line).
import re,sys,subprocess,tempfile,os
import runlib
def words(t): return re.split(r'(?<= )', t)
def merge(o,b,t):
    d=tempfile.mkdtemp()
    fs=[]
    for n,x in (('o',o),('b',b),('t',t)):
        p=os.path.join(d,n); open(p,'w', encoding='utf-8').write('\n'.join(w.replace('\n','\x01') for w in words(x))+'\n'); fs.append(p)
    r=subprocess.run(['git','merge-file','-p',fs[0],fs[1],fs[2]],capture_output=True,text=True)
    if r.returncode!=0: return None
    return ''.join(runlib.split_lines(r.stdout)[:-1]).replace('\x01','\n')
ap=runlib.parser('wordmerge.py', 'wordmerge.py FILE: resolves diff3 conflict hunks by a word-level 3-way merge (git merge-file over one word per line).')
ap.add_argument('file', type=runlib.path_arg)
p=ap.parse_args().file; s=open(p, encoding='utf-8').read(); bad=0
def fn(whole, o, b, t):
    global bad
    r=merge(o, b, t)
    if r is None: bad+=1; return whole
    return r
s=runlib.sub_diff3(s, fn); open(p,'w', encoding='utf-8').write(s); print(p,'unresolved',bad)
