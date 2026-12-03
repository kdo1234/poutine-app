#!/usr/bin/env python3
"""Swift tests that start a program through /usr/bin start it through testProgram (PoutineSyncTestSupport),
which also finds it on Windows. Run once from the repository root; --dry-run lists what would change."""
import re
import sys
from pathlib import Path

PAIR = re.compile(
    r'^(?P<indent>[ \t]*)(?P<name>\w+)\.executableURL = URL\(fileURLWithPath: "/usr/bin/(?P<tool>env|git)"\)\n'
    r'(?P=indent)(?P=name)\.arguments = (?P<arguments>.+)\n',
    re.MULTILINE)


def convert(match):
    indent, name, tool, arguments = match['indent'], match['name'], match['tool'], match['arguments']
    program = 'git'
    if tool == 'env':
        if arguments.startswith('["git"] + '):
            arguments = arguments[len('["git"] + '):]
        elif '["git", ' in arguments:
            arguments = arguments.replace('["git", ', '[')
        else:
            return match[0]
    return (f'{indent}let {name}Program = testProgram("{program}", {arguments})\n'
            f'{indent}{name}.executableURL = {name}Program.url\n'
            f'{indent}{name}.arguments = {name}Program.arguments\n')


def main():
    dry = '--dry-run' in sys.argv
    for path in sorted(Path('swift').glob('*/Tests/**/*.swift')):
        raw = path.read_bytes().decode('utf-8')
        newline = '\r\n' if '\r\n' in raw else '\n'
        text = raw.replace('\r\n', '\n')
        changed, count = PAIR.subn(convert, text)
        if changed == text:
            continue
        if 'testProgram(' in changed and 'import PoutineSyncTestSupport' not in changed and path.parent.name != 'PoutineSyncTestSupport':
            changed = changed.replace('import Foundation\n', 'import Foundation\nimport PoutineSyncTestSupport\n', 1)
        print(f'{path}: {count}')
        if not dry:
            path.write_bytes(changed.replace('\n', newline).encode('utf-8'))


if __name__ == '__main__':
    main()
