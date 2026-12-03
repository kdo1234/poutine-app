"""Start the Linux dev app.

Runs the dev-server manager only. It does not build the Mac helpers and it does
not vendor or start the Learn kernel. The pinned Node is
${POUTINE_NODE_HOME:-~/.local/share/poutine-node}/<version from .node-version>/bin/node.

The manager detaches Electron, so this script returns while the window stays up.
"""

import os
import posixpath
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def linux_path(path):
    return str(path).replace('\\', '/')


def dev_server_command(node, root):
    return [node, posixpath.join(linux_path(root), 'scripts', 'dev-server-manager.mjs'), 'start']


def pinned_node(environ=None):
    source = os.environ if environ is None else environ
    version = (ROOT / '.node-version').read_text(encoding='utf-8').strip()
    home = source.get('POUTINE_NODE_HOME') or posixpath.join(linux_path(Path.home()), '.local', 'share', 'poutine-node')
    return posixpath.join(linux_path(home), version, 'bin', 'node')


def launch(environ=None):
    node = pinned_node(environ)
    completed = subprocess.run(
        dev_server_command(node, ROOT),
        cwd=ROOT,
        env=os.environ.copy() if environ is None else environ,
    )
    return completed.returncode


def main():
    try:
        return launch()
    except OSError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
