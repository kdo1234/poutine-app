#!/usr/bin/env python3
"""Install scripts/git-hooks/commit_msg.py as the shared commit-msg hook of this repo (all worktrees),
on macOS, Linux and Windows. Shows the diff against the installed hook, keeps the old one as
commit-msg.pre-<date>, then renames the new copy over it, so a running hook keeps reading the old file.
The repo owner runs this; agents never do. Usage: python3 scripts/dev/install_commit_hook.py [--yes]
"""
import difflib
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path


def git(args, cwd):
    return subprocess.run(['git', *args], cwd=cwd, capture_output=True, text=True, encoding='utf-8')


def publish(temporary, destination):
    """Put `temporary` at `destination`. An open reader keeps the old bytes."""
    try:
        os.replace(temporary, destination)
    except PermissionError:
        if os.name != 'nt':
            raise
        # os.replace will not replace a file this process, or another, still has open.
        # FileRenameInfoEx with POSIX semantics does, and the open handle stays on the old bytes.
        replace_open_file(temporary, destination)


def replace_open_file(source, destination):
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.SetFileInformationByHandle.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.SetFileInformationByHandle.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    share = 1 | 2 | 4
    handle = kernel.CreateFileW(os.fspath(source), 0x00010000 | 0x80, share, None, 3, 0x80, None)
    if int(handle) in (-1, 0xFFFFFFFF, 0xFFFFFFFFFFFFFFFF):
        raise ctypes.WinError(ctypes.get_last_error())
    name = os.path.abspath(destination)
    chars = len(name)

    class RenameInfo(ctypes.Structure):
        _fields_ = [
            ('Flags', wintypes.DWORD),
            ('RootDirectory', wintypes.HANDLE),
            ('FileNameLength', wintypes.DWORD),
            ('FileName', wintypes.WCHAR * (chars + 1)),
        ]

    info = RenameInfo()
    info.Flags = 0x1 | 0x2
    info.RootDirectory = None
    info.FileName = name
    info.FileNameLength = chars * 2
    try:
        ok = kernel.SetFileInformationByHandle(handle, 22, ctypes.byref(info), ctypes.sizeof(info))
        error = ctypes.get_last_error()
    finally:
        kernel.CloseHandle(handle)
    if not ok:
        raise ctypes.WinError(error)


def hook_bytes(source):
    """The file to install: LF line endings (a `\r` after the interpreter name stops the hook on macOS
    and Linux). Windows installs of Python provide `python`, not always `python3`."""
    data = source.read_bytes().replace(b'\r\n', b'\n')
    if os.name == 'nt':
        data = data.replace(b'#!/usr/bin/env python3\n', b'#!/usr/bin/env python\n', 1)
    return data


def main(argv):
    top_result = git(['rev-parse', '--show-toplevel'], os.getcwd())
    if top_result.returncode != 0:
        print(top_result.stderr, file=sys.stderr)
        return 1
    top = Path(top_result.stdout.strip())
    common_result = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], top)
    if common_result.returncode != 0:
        return 1
    common = Path(common_result.stdout.strip())
    src = top / 'scripts' / 'git-hooks' / 'commit_msg.py'
    if not src.is_file():
        print(f'missing {src}', file=sys.stderr)
        return 1
    new = hook_bytes(src)
    hooks = common / 'hooks'
    dst = hooks / 'commit-msg'
    if dst.is_file():
        old = dst.read_bytes()
        if old == new and (os.name == 'nt' or os.access(dst, os.X_OK)):
            print('already installed')
            return 0
        sys.stdout.writelines(difflib.unified_diff(
            old.decode('utf-8', 'replace').splitlines(True), new.decode('utf-8', 'replace').splitlines(True),
            str(dst), str(src)))
    if argv[1:] != ['--yes']:
        print('Install this hook? [y/N] ', end='', flush=True)
        answer = sys.stdin.readline().strip()
        if answer not in ('y', 'Y'):
            print('not installed')
            return 1
    hooks.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile(prefix='.commit-msg.', dir=hooks, delete=False)
    temporary = Path(handle.name)
    handle.close()
    try:
        temporary.write_bytes(new)
        try:
            os.chmod(temporary, 0o755)
        except OSError:
            pass  # best-effort: a mode that cannot be set leaves the copy as written
        if dst.is_file():
            shutil.copy2(dst, hooks / f'commit-msg.pre-{date.today().isoformat()}')
        publish(temporary, dst)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    print(f'installed {dst}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv))
