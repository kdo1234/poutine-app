"""Start the Windows dev app.

Runs the dev-server manager only. It does not build the Mac helpers and it does
not vendor or start the Learn kernel. The pinned Node comes from
scripts/dev/node_pin.py.

A process created in this console's job dies when the launcher returns, and
Windows denies CREATE_BREAKAWAY_FROM_JOB. WMI starts the manager outside that
job. The manager then detaches Electron, which stays up after this script
returns.
"""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENV_KEYS = {
    'ALLUSERSPROFILE', 'APPDATA', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH', 'HOME',
    'LOCALAPPDATA', 'PATH', 'PATHEXT', 'PROGRAMDATA', 'PROGRAMFILES',
    'PROGRAMFILES(X86)', 'PUBLIC', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'TMP',
    'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR',
}
ENV_PREFIXES = ('POUTINE_', 'GIT_', 'ELECTRON_', 'CODEX_')


def dev_server_command(node, root):
    return [node, str(Path(root) / 'scripts' / 'dev-server-manager.mjs'), 'start']


def pinned_node():
    pin = ROOT / 'scripts' / 'dev' / 'node_pin.py'
    return subprocess.check_output([sys.executable, str(pin), '--path'], text=True).strip()


def launch_env(source):
    """Environment the manager must see. WMI does not inherit this console's environment."""
    kept = {}
    for key, value in source.items():
        upper = key.upper()
        if upper in ENV_KEYS or upper.startswith(ENV_PREFIXES):
            kept[key] = value
    return kept


def outside_job_command(python, script, env_file, status_file):
    return [python, str(script), '--outside-job', str(env_file), str(status_file)]


def wmi_command_line(argv):
    return ' '.join(f'"{part}"' for part in argv)


def wmi_create(command_line):
    root = os.environ.get('SystemRoot', r'C:\Windows')
    wmic = str(Path(root) / 'System32' / 'wbem' / 'WMIC.exe')
    completed = subprocess.run(
        [wmic, 'process', 'call', 'create', command_line],
        text=True, errors='replace', capture_output=True,
    )
    text = f'{completed.stdout or ""}{completed.stderr or ""}'
    if 'ReturnValue = 0' not in text:
        raise RuntimeError(text.strip() or f'WMI create failed with {completed.returncode}')
    return text


def run_outside_job(env_file, status_file):
    os.environ.update(json.loads(Path(env_file).read_text(encoding='utf-8')))
    completed = subprocess.run(
        dev_server_command(pinned_node(), ROOT),
        cwd=ROOT,
        env=os.environ.copy(),
        text=True,
        errors='replace',
        capture_output=True,
    )
    body = f'{completed.stdout or ""}{completed.stderr or ""}'
    Path(status_file).write_text(f'{body}\nexit={completed.returncode}\n', encoding='utf-8', newline='\n')
    return completed.returncode


def split_status(text):
    marker = '\nexit='
    index = text.rfind(marker)
    if index < 0:
        return text, None
    code = text[index + len(marker):].strip()
    return text[:index], int(code) if code.isdigit() else 1


def wait_for_status(status_file, timeout_s=180):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if status_file.exists():
            text = status_file.read_text(encoding='utf-8', errors='replace')
            if '\nexit=' in text:
                return text
        time.sleep(0.5)
    return None


def launch(environ=None):
    run_dir = ROOT / '.codex' / 'run'
    run_dir.mkdir(parents=True, exist_ok=True)
    env_file = run_dir / 'launch-env.json'
    status_file = run_dir / 'launch-status.txt'
    if status_file.exists():
        status_file.unlink()
    env_file.write_text(
        json.dumps(launch_env(os.environ if environ is None else environ)),
        encoding='utf-8',
        newline='\n',
    )
    command = outside_job_command(sys.executable, Path(__file__).resolve(), env_file, status_file)
    wmi_create(wmi_command_line(command))
    text = wait_for_status(status_file)
    if text is None:
        print('The Windows dev app did not report startup.', file=sys.stderr)
        return 1
    body, code = split_status(text)
    sys.stdout.write(body)
    if not body.endswith('\n'):
        sys.stdout.write('\n')
    return 0 if code == 0 else (code or 1)


def main(argv=None):
    argv = list(sys.argv if argv is None else argv)
    if '--outside-job' in argv:
        index = argv.index('--outside-job')
        return run_outside_job(argv[index + 1], argv[index + 2])
    try:
        return launch()
    except (OSError, RuntimeError) as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
