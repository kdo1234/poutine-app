#!/usr/bin/env python3
"""Turns platform conditions written as "missing requirement" skips, and silent early returns,
into itOnOs / describeOnOs (src/test/skipPolicy.ts). `--dry-run` lists the files it would change."""
import re, subprocess, sys

ALL = ['darwin', 'linux', 'win32']
P = r"(?:process\.platform|hostPlatform\(\))"

def systems_for(condition):
    """The systems a skip condition (made only of platform comparisons) leaves running."""
    equal = re.findall(P + r" === '(\w+)'", condition)
    unequal = re.findall(P + r" !== '(\w+)'", condition)
    if equal and not unequal:
        return [s for s in ALL if s not in equal]
    return [s for s in ALL if s in unequal]

def literal(systems):
    return '[' + ', '.join(f"'{s}'" for s in systems) + ']'

COMPARE = P + r" [!=]== '\w+'"
CHAIN = rf"({COMPARE}(?: (?:&&|\|\|) {COMPARE})*)"
AND_REASON = re.compile(rf"\b(it|describe)UnlessMissing\({CHAIN} && ('(?:[^'\\]|\\.)*')\)")
TERNARY = re.compile(rf"\b(it|describe)UnlessMissing\({CHAIN} \? ('(?:[^'\\]|\\.)*') : null\)")
EARLY = re.compile(rf"^( +)it\(('(?:[^'\\\n]|\\.)*')(.*\{{\r?\n)((?:.*\r?\n)?)? *if \({P} !== '(\w+)'\) return\r?\n", re.M)

def convert(text):
    swap = lambda m: f"{m[1]}OnOs({literal(systems_for(m[2]))}, {m[3]})"
    text = TERNARY.sub(swap, AND_REASON.sub(swap, text))
    names = {'win32': 'Windows only', 'darwin': 'macOS only', 'linux': 'Linux only'}
    def early(m):
        return f"{m[1]}itOnOs(['{m[5]}'], '{names[m[5]]}')({m[2]}{m[3]}{m[4] or ''}"
    return EARLY.sub(early, text)

def imports(path, text):
    needed = [n for n in ('itUnlessMissing', 'describeUnlessMissing', 'itOnOs', 'describeOnOs')]
    pattern = re.compile(r"import \{([^}]*)\} from ('[^']*skipPolicy(?:\.ts)?')")
    found = pattern.search(text)
    body = pattern.sub('', text)
    used = [n for n in needed if re.search(rf'\b{n}\(', body)]
    if found:
        kept = [x.strip() for x in found[1].split(',') if x.strip() and x.strip() not in needed]
        return text[:found.start()] + f"import {{ {', '.join(kept + used)} }} from {found[2]}" + text[found.end():]
    depth = path.count('/') - 1
    relative = ('../' * depth if depth else './') + ('test/skipPolicy' if path.startswith('src/') else 'src/test/skipPolicy')
    if not path.startswith('src/'):
        relative = '../' * path.count('/') + 'src/test/skipPolicy'
    newline = '\r\n' if '\r\n' in text else '\n'
    return f"import {{ {', '.join(used)} }} from '{relative}'{newline}" + text

files = subprocess.check_output(['git', 'ls-files', '*.test.ts', '*.test.tsx', '*.test.mjs']).decode().split()
for path in files:
    if path.startswith('src/test/skipPolicy'):
        continue
    before = open(path, encoding='utf-8', newline='').read()
    after = convert(before)
    if after != before:
        print(path)
        if '--dry-run' not in sys.argv:
            open(path, 'w', encoding='utf-8', newline='').write(imports(path, after))
