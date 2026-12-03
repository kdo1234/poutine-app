#!/usr/bin/env python3
"""Adds Linux to every desktop style rule written for mac and windows (src/**/*.css): a selector
list line for "mac" gains its "linux" twin, and `:not(mac):not(windows)` gains `:not(linux)`.
Windows-only rules stay as they are. `--dry-run` lists the files it would change."""
import re, subprocess, sys

for path in subprocess.check_output(['git', 'ls-files', 'src/*.css']).decode().split():
    before = open(path, encoding='utf-8', newline='').read()
    eol = '\r\n' if '\r\n' in before else '\n'
    out = []
    for line in before.split(eol):
        mac = '[data-device-class="mac"]'
        if ':not(' + mac + '):not([data-device-class="windows"])' in line:
            line = line.replace(':not(' + mac + '):not([data-device-class="windows"])', ':not(' + mac + '):not([data-device-class="windows"]):not([data-device-class="linux"])')
        elif mac in line and re.search(r'[,{]\s*$', line) and ':not(' not in line:
            body = re.sub(r'\s*[,{]\s*$', '', line)
            out.append(body.replace(mac, '[data-device-class="linux"]') + ',')
        out.append(line)
    after = eol.join(out)
    if after != before:
        print(path)
        if '--dry-run' not in sys.argv:
            open(path, 'w', encoding='utf-8', newline='').write(after)
