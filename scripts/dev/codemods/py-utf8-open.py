"""Adds encoding='utf-8' to every text-mode open(), Path.read_text() and Path.write_text() in the given
Python files. Windows opens a text file as cp1252 by default, which garbles the dashes and middle dots the
run scripts write. Binary opens and calls that already name an encoding are left alone.

Usage: python scripts/dev/codemods/py-utf8-open.py [--dry-run] <file.py>...
Run once for scripts/run/*.py (the Windows plan-run port); the commit body names it.
"""
import ast
import sys


def text_call(node):
    func = node.func
    if isinstance(func, ast.Name) and func.id == 'open':
        mode = None
        if len(node.args) >= 2 and isinstance(node.args[1], ast.Constant):
            mode = node.args[1].value
        for kw in node.keywords:
            if kw.arg == 'mode' and isinstance(kw.value, ast.Constant):
                mode = kw.value.value
        return not (isinstance(mode, str) and 'b' in mode)
    if isinstance(func, ast.Attribute) and func.attr in ('read_text', 'write_text'):
        return True
    return False


def names_encoding(node):
    return any(kw.arg == 'encoding' for kw in node.keywords) or any(kw.arg is None for kw in node.keywords)


def patch(path, dry):
    source = open(path, encoding='utf-8', newline='').read()
    lines = source.splitlines(keepends=True)
    tree = ast.parse(source)
    edits = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and text_call(node) and not names_encoding(node):
            if isinstance(node.func, ast.Name) and node.func.id == 'open' and not node.args:
                continue
            edits.append((node.end_lineno - 1, node.end_col_offset - 1, bool(node.args or node.keywords)))
    for line, col, has_args in sorted(edits, reverse=True):
        text = lines[line]
        assert text[col] == ')', (path, line + 1)
        lines[line] = text[:col] + (", encoding='utf-8'" if has_args else "encoding='utf-8'") + text[col:]
    if edits and not dry:
        open(path, 'w', encoding='utf-8', newline='').write(''.join(lines))
    print(f'{path}: {len(edits)} call(s)')


if __name__ == '__main__':
    args = sys.argv[1:]
    dry = '--dry-run' in args
    for name in [a for a in args if a != '--dry-run']:
        patch(name, dry)
