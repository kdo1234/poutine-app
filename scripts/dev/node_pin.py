"""Install the pinned Node on Windows.

The Mac installer remains scripts/dev/node-pin.sh. This script downloads the official
win-x64 or win-arm64 zip, checks it against nodejs.org SHASUMS256.txt, and unpacks it
under ${POUTINE_NODE_HOME:-~/.local/share/poutine-node}/<version>/node.exe.
Nothing from the download runs before the checksum matches.
"""
import hashlib
import os
import re
import shutil
import sys
import tempfile
import urllib.request
import zipfile

_VERSION = re.compile(r'[0-9]+\.[0-9]+\.[0-9]+')
_ARCH = {'AMD64': 'x64', 'ARM64': 'arm64'}


def die(message):
    print(message, file=sys.stderr)
    raise SystemExit(69)


def repo_of(script_path):
    return os.path.abspath(os.path.join(os.path.dirname(script_path), '..', '..'))


def read_version(checkout):
    path = os.path.join(checkout, '.node-version')
    try:
        with open(path, encoding='utf-8') as handle:
            version = handle.read()
    except OSError:
        die(f'node-pin: no .node-version in {checkout}')
    version = version.strip(' \t\r\n')
    if not _VERSION.fullmatch(version):
        die(f'node-pin: .node-version holds "{version}", not an exact version like 24.22.0')
    return version


def node_home(env):
    return env.get('POUTINE_NODE_HOME') or os.path.join(os.path.expanduser('~'), '.local', 'share', 'poutine-node')


def archive_folder(version, machine):
    arch = _ARCH.get(machine)
    if not arch:
        die(f'node-pin: no Windows node build for machine {machine}')
    return f'node-v{version}-win-{arch}'


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def listed_sha(sums_text, filename):
    for line in sums_text.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[1] == filename:
            return parts[0]
    return None


def node_version(node):
    """What `node -v` prints, or None when `node` is missing or will not run.

    A Windows test stand-in is a Python file CreateProcess will not run. This
    retries it with the current interpreter. A real node.exe is never retried.
    """
    if not os.path.isfile(node):
        return None
    try:
        result = subprocess_run([node, '-v'])
    except OSError:
        result = None
    if result is not None and result.returncode == 0:
        return (result.stdout or '').strip() or None
    if os.name != 'nt' or result is not None:
        return None
    try:
        result = subprocess_run([sys.executable, node, '-v'])
    except OSError:
        return None
    if result.returncode != 0:
        return None
    return (result.stdout or '').strip() or None


def subprocess_run(args):
    import subprocess
    return subprocess.run(args, capture_output=True, text=True)


def fetch(url, dest):
    with urllib.request.urlopen(url) as response, open(dest, 'wb') as out:
        shutil.copyfileobj(response, out)


def extract_node_zip(zip_path, dest, folder):
    prefix = folder + '/'
    with zipfile.ZipFile(zip_path) as archive:
        names = [name for name in archive.namelist() if name.startswith(prefix) and not name.endswith('/')]
        if prefix + 'node.exe' not in names:
            die(f'node-pin: the zip holds no {folder}/node.exe')
        os.makedirs(dest)
        for name in names:
            rel = name[len(prefix):]
            parts = rel.split('/')
            if not rel or rel.startswith('/') or '..' in parts:
                die('node-pin: the zip holds a path outside its node folder')
            target = os.path.join(dest, *parts)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with archive.open(name) as src, open(target, 'wb') as out:
                shutil.copyfileobj(src, out)


def install_windows(checkout, env):
    """Download and unpack the pinned Windows node. Returns the node.exe path."""
    version = read_version(checkout)
    machine = env.get('POUTINE_NODE_MACHINE') or os.environ.get('PROCESSOR_ARCHITECTURE', 'AMD64')
    folder = archive_folder(version, machine)
    home = node_home(env)
    dest = os.path.join(home, version)
    node = os.path.join(dest, 'node.exe')
    if os.path.exists(dest):
        if node_version(node) == f'v{version}':
            return node
        die(f'{dest} exists but holds no node {version}; remove that directory by hand and run this again')
    os.makedirs(home, exist_ok=True)
    filename = folder + '.zip'
    dist = (env.get('POUTINE_NODE_DIST') or 'https://nodejs.org/dist').rstrip('/')
    work = tempfile.mkdtemp(prefix=f'.download-{version}-', dir=home)
    try:
        sums_path = os.path.join(work, 'SHASUMS256.txt')
        zip_path = os.path.join(work, filename)
        try:
            fetch(f'{dist}/v{version}/SHASUMS256.txt', sums_path)
            fetch(f'{dist}/v{version}/{filename}', zip_path)
        except OSError:
            die(f'node-pin: could not fetch {dist}/v{version}/{filename}')
        with open(sums_path, encoding='utf-8') as handle:
            want = listed_sha(handle.read(), filename)
        if not want:
            die(f'node-pin: SHASUMS256.txt lists no {filename}')
        got = sha256_file(zip_path)
        if got != want:
            die(f'node-pin: {filename} has sha256 {got}, SHASUMS256.txt says {want}; nothing was unpacked')
        print(f'node-pin: {filename} sha256 {got} matches SHASUMS256.txt', file=sys.stderr)
        extract_node_zip(zip_path, dest, folder)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if node_version(node) != f'v{version}':
        shutil.rmtree(dest, ignore_errors=True)
        die(f'node-pin: {node} does not report v{version}')
    print(f'node-pin: installed node {version} at {dest}', file=sys.stderr)
    return node


def node_candidates(dest):
    """The tarball puts node at bin/node. The Windows zip puts node.exe in the directory."""
    if os.name == 'nt':
        return [
            os.path.join(dest, 'node.exe'),
            os.path.join(dest, 'bin', 'node.exe'),
            os.path.join(dest, 'bin', 'node'),
        ]
    return [os.path.join(dest, 'bin', 'node')]


def resolve_node(checkout, env):
    version = read_version(checkout)
    dest = os.path.join(node_home(env), version)
    want = f'v{version}'
    for node in node_candidates(dest):
        if node_version(node) == want:
            return node
    die(f'node-pin: node {version} is not installed at {dest}; install it with scripts/dev/node_pin.py')


def main(argv, env=None):
    env = os.environ if env is None else env
    if os.name != 'nt':
        shell = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'node-pin.sh')
        os.execv('/bin/sh', ['/bin/sh', shell, *argv[1:]])
    checkout = repo_of(os.path.abspath(__file__))
    command = argv[1] if len(argv) > 1 else ''
    if command == '--path':
        if len(argv) != 2:
            die('usage: scripts/dev/node_pin.py [--path | --run <script.mjs> [args...]]')
        print(resolve_node(checkout, env))
        return
    if command == '--run':
        if len(argv) < 3:
            die('usage: scripts/dev/node_pin.py --run <script.mjs> [args...]')
        node = resolve_node(checkout, env)
        bindir = os.path.dirname(node)
        run_env = dict(os.environ)
        run_env['PATH'] = bindir + os.pathsep + run_env.get('PATH', '')
        # A Python stand-in named node.exe is not a program. A real node.exe is unchanged.
        scripts = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        from heavy_run import _program_argv
        program = _program_argv(node, argv[2:])
        if os.name == 'nt':
            # os.exec* on Windows starts the program and returns at once, so a caller waiting on this
            # process would stop waiting before the program ran. Run it and pass its status on.
            import subprocess
            raise SystemExit(subprocess.run(program, env=run_env).returncode)
        os.execve(program[0], program, run_env)
    if command:
        die('usage: scripts/dev/node_pin.py [--path | --run <script.mjs> [args...]]')
    print(install_windows(checkout, env))


if __name__ == '__main__':
    main(sys.argv)
