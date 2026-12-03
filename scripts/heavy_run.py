"""Queue a heavy command. The Mac runner remains scripts/heavy-run.sh.

Windows cannot run that shell script: the pin check, the locks and the command
are this file. A lock is a symlink (a file on Windows without the symlink privilege) naming its holder's pid, the same
shape the shell creates with ln -s. A planted tool that is not a Windows
program (a Python stand-in with no extension) is run with this interpreter.
"""

import importlib.util
import os
import re
import shutil
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.abspath(__file__))
_SURFACE = re.compile(r'IOSurface.*= *([0-9]+)')
_NUMBER = re.compile(r'^[0-9]+$')
_LOCK_WAIT = re.compile(r'^[0-9]+(\.[0-9]+)?$')
_WINDOW_WORD = re.compile(r'^(playwright|.*/playwright|e2e|.*:e2e|.*:e2e:.*|ios:index:probe)$')
_SIM_WORD = re.compile(r'^(mobile:simulator:.*|xcodebuild|.*/xcodebuild)$')


def _load_node_pin():
    path = os.path.join(ROOT, 'dev', 'node_pin.py')
    spec = importlib.util.spec_from_file_location('node_pin', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _kernel():
    """kernel32 with handle widths set. A default ctypes handle is 32 bits and would close the wrong object."""
    kernel = getattr(_kernel, 'bound', None)
    if kernel is not None:
        return kernel
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    kernel.GetExitCodeProcess.restype = wintypes.BOOL
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.SetInformationJobObject.restype = wintypes.BOOL
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.AssignProcessToJobObject.restype = wintypes.BOOL
    kernel.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel.TerminateProcess.restype = wintypes.BOOL
    kernel.ResumeThread.argtypes = [wintypes.HANDLE]
    kernel.ResumeThread.restype = wintypes.DWORD
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    _kernel.bound = kernel
    return kernel


def alive(pid):
    """True when `pid` is a running process. On Windows os.kill(pid, 0) terminates it."""
    if isinstance(pid, str):
        if not _NUMBER.fullmatch(pid):
            return False
        pid = int(pid)
    if pid <= 0:
        return False
    if os.name == 'nt':
        import ctypes
        from ctypes import wintypes
        kernel = _kernel()
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        code = wintypes.DWORD()
        running = bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
        kernel.CloseHandle(handle)
        return running
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def _symlink(target, path):
    """Create the lock `path` holding `target` (a pid) or raise FileExistsError, atomically.

    A symlink where the OS allows one. Windows without the symlink privilege gets a file hard-linked
    from a finished temp file, so a reader never sees a lock whose pid is not written yet.
    """
    try:
        os.symlink(target, path)
        return
    except FileExistsError:
        raise
    except OSError:
        if os.name != 'nt':
            raise
    temporary = f'{path}.{os.getpid()}.tmp'
    with open(temporary, 'w', encoding='utf-8', newline='') as handle:
        handle.write(target)
    try:
        os.link(temporary, path)
    finally:
        _remove(temporary)


def _readlink(path):
    try:
        return os.readlink(path)
    except OSError:
        pass  # best-effort: a lock that is a file (no symlink privilege) is read as one
    try:
        with open(path, encoding='utf-8') as handle:
            return handle.read().strip()
    except OSError:
        return ''


def _remove(path):
    if not path:
        return
    # On Windows a file another process has open (a waiter reading a lock) cannot be removed
    # until it closes it a moment later, so a refused removal is retried before giving up.
    for attempt in range(100 if os.name == 'nt' else 1):
        try:
            os.remove(path)
            return
        except FileNotFoundError:
            return
        except OSError:
            if attempt == 99 or os.name != 'nt':
                return  # best-effort: a file that stays held is left for the next reclaim
            time.sleep(0.01)


def _which(name, env):
    for part in env.get('PATH', '').split(os.pathsep):
        candidate = os.path.join(part, name)
        if os.path.isfile(candidate):
            return candidate
    return None


def _program_argv(program, args):
    """A non-PE stand-in is Python. A real program is spawned as itself."""
    if os.name == 'nt' and os.path.isfile(program):
        with open(program, 'rb') as handle:
            if handle.read(2) != b'MZ':
                return [sys.executable, program, *args]
    return [program, *args]


_BATCH_UNSAFE = frozenset('&|<>^%!"\r\n')


def _windows_argv(argv, env):
    """`argv` with its program found on PATH as a Windows shell finds it (PATHEXT: npm is npm.cmd).

    CreateProcessW adds only `.exe` to a bare name. A batch file runs through cmd.exe, which reads
    some characters in an argument as commands, so an argument holding one is refused.
    """
    found = shutil.which(argv[0], path=env.get('PATH'))
    if not found:
        return argv
    if found.lower().endswith(('.cmd', '.bat')) and any(_BATCH_UNSAFE.intersection(arg) for arg in argv[1:]):
        print(f'heavy-run: {argv[0]} is a batch file, and an argument holds a character cmd.exe would run', file=sys.stderr)
        raise SystemExit(64)
    return [found, *argv[1:]]


def _env_block(env):
    """The UTF-16 environment block CreateProcessW takes. Entries are sorted, and the block ends with an empty entry."""
    import ctypes
    rows = []
    for key, value in env.items():
        if value is None:
            continue
        text = str(value)
        if '\0' in key or '\0' in text:
            continue
        rows.append(f'{key}={text}')
    rows.sort()
    return ctypes.create_unicode_buffer('\0'.join(rows) + '\0\0')


def _wait_in_job(job, argv, env):
    """Start `argv` suspended, put it in `job`, then resume it.

    A child started before the assign would already have spawned grandchildren
    outside the job. Closing the job (the parent dying) then ends the whole tree.
    """
    import ctypes
    from ctypes import wintypes
    kernel = _kernel()

    class StartupInfo(ctypes.Structure):
        _fields_ = [
            ('cb', wintypes.DWORD),
            ('lpReserved', wintypes.LPWSTR),
            ('lpDesktop', wintypes.LPWSTR),
            ('lpTitle', wintypes.LPWSTR),
            ('dwX', wintypes.DWORD),
            ('dwY', wintypes.DWORD),
            ('dwXSize', wintypes.DWORD),
            ('dwYSize', wintypes.DWORD),
            ('dwXCountChars', wintypes.DWORD),
            ('dwYCountChars', wintypes.DWORD),
            ('dwFillAttribute', wintypes.DWORD),
            ('dwFlags', wintypes.DWORD),
            ('wShowWindow', wintypes.WORD),
            ('cbReserved2', wintypes.WORD),
            ('lpReserved2', ctypes.POINTER(ctypes.c_byte)),
            ('hStdInput', wintypes.HANDLE),
            ('hStdOutput', wintypes.HANDLE),
            ('hStdError', wintypes.HANDLE),
        ]

    class ProcessInfo(ctypes.Structure):
        _fields_ = [
            ('hProcess', wintypes.HANDLE),
            ('hThread', wintypes.HANDLE),
            ('dwProcessId', wintypes.DWORD),
            ('dwThreadId', wintypes.DWORD),
        ]

    kernel.CreateProcessW.argtypes = [
        wintypes.LPCWSTR, wintypes.LPWSTR, ctypes.c_void_p, ctypes.c_void_p,
        wintypes.BOOL, wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR,
        ctypes.POINTER(StartupInfo), ctypes.POINTER(ProcessInfo),
    ]
    kernel.CreateProcessW.restype = wintypes.BOOL
    command = ctypes.create_unicode_buffer(subprocess.list2cmdline([str(part) for part in argv]))
    kernel.GetStdHandle.argtypes = [wintypes.DWORD]
    kernel.GetStdHandle.restype = wintypes.HANDLE
    startup = StartupInfo()
    startup.cb = ctypes.sizeof(startup)
    standard = [kernel.GetStdHandle(dword) for dword in (-10, -11, -12)]
    invalid = {None, 0, -1, 0xFFFFFFFF, 0xFFFFFFFFFFFFFFFF}
    if all(getattr(handle, 'value', handle) not in invalid for handle in standard):
        startup.dwFlags = 0x100  # STARTF_USESTDHANDLES
        startup.hStdInput, startup.hStdOutput, startup.hStdError = standard
    started = ProcessInfo()
    created = kernel.CreateProcessW(
        None, command, None, None, True, 0x00000404, _env_block(env), None,
        ctypes.byref(startup), ctypes.byref(started),
    )
    if not created:
        raise OSError(ctypes.get_last_error(), 'CreateProcessW failed')
    try:
        # A nested heavy run is already inside the caller's job. Assigning it to a
        # second job can fail; the ancestor job still ends the tree.
        kernel.AssignProcessToJobObject(job, started.hProcess)
        kernel.ResumeThread(started.hThread)
        kernel.WaitForSingleObject(started.hProcess, 0xFFFFFFFF)
        code = wintypes.DWORD()
        if not kernel.GetExitCodeProcess(started.hProcess, ctypes.byref(code)):
            raise OSError(ctypes.get_last_error(), 'GetExitCodeProcess failed')
        return int(code.value)
    finally:
        kernel.CloseHandle(started.hThread)
        kernel.CloseHandle(started.hProcess)


def _positive_int(value, default):
    if _NUMBER.fullmatch(value or ''):
        number = int(value)
        if number > 0:
            return number
    return default


def _slot_count(value, default):
    """An unset count keeps the default. Zero or junk falls back to 2, as the shell does."""
    if value is None or value == '':
        return default
    return _positive_int(value, 2)


def _lock_wait(value):
    if value and _LOCK_WAIT.fullmatch(value) and value.count('.') <= 1 and not value.startswith('.'):
        return float(value)
    return 5.0


def _reclaim_pause(value):
    if value and _LOCK_WAIT.fullmatch(value) and value.count('.') <= 1 and not value.startswith('.'):
        return float(value)
    return None


class Run:
    def __init__(self, argv, env):
        self.argv = list(argv)
        self.env = dict(env)
        self.window_heavy = False
        self.simulator_build = False
        self._parse_flags()
        self.slots = _slot_count(self.env.get('POUTINE_HEAVY_SLOTS'), 5)
        self.sim_slots = _slot_count(self.env.get('POUTINE_HEAVY_SIMULATOR_SLOTS'), 2)
        self.wait = _lock_wait(self.env.get('POUTINE_HEAVY_LOCK_WAIT', ''))
        self.reclaim_pause = _reclaim_pause(self.env.get('POUTINE_HEAVY_RECLAIM_PAUSE', ''))
        self.report = _positive_int(self.env.get('POUTINE_HEAVY_WAIT_REPORT', ''), 60)
        self.common = ''
        self.ticket = ''
        self.lock = ''
        self.sim_lock = ''
        self.job = None

    def _parse_flags(self):
        if self.argv and self.argv[0] == '--window-heavy':
            self.window_heavy = True
            self.argv = self.argv[1:]
        if not self.argv:
            print('usage: scripts/heavy_run.py [--window-heavy] <command...>', file=sys.stderr)
            raise SystemExit(64)
        for argument in self.argv:
            for word in argument.split():
                if _WINDOW_WORD.fullmatch(word):
                    self.window_heavy = True
                if _SIM_WORD.fullmatch(word):
                    self.simulator_build = True

    def common_dir(self):
        found = subprocess.run(
            ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'],
            capture_output=True, text=True, env=self.env,
        )
        if found.returncode != 0 or not found.stdout.strip():
            print('heavy-run: not inside the poutine git repository', file=sys.stderr)
            raise SystemExit(64)
        self.common = os.path.abspath(found.stdout.strip())

    def take_lock(self, path):
        try:
            _symlink(str(os.getpid()), path)
            return True
        except FileExistsError:
            pass  # best-effort: a held link is read next, so the holder decides
        holder = _readlink(path)
        if not holder or alive(holder):
            return False
        if self.reclaim_pause:
            time.sleep(self.reclaim_pause)
        guard = path + '.reclaim'
        try:
            _symlink(str(os.getpid()), guard)
        except FileExistsError:
            reclaimer = _readlink(guard)
            if reclaimer and not alive(reclaimer):
                _remove(guard)
            return False
        if _readlink(path) == holder:
            _remove(path)
        taken = False
        try:
            _symlink(str(os.getpid()), path)
            taken = True
        except FileExistsError:
            taken = False
        _remove(guard)
        return taken

    def take_ticket(self):
        queue = os.path.join(self.common, 'poutine-heavy-run.queue')
        os.makedirs(queue, exist_ok=True)
        while True:
            names = sorted(os.listdir(queue))
            last = names[-1].lstrip('0') if names else ''
            number = (int(last) if last else 0) + 1
            name = f'{number:09d}'
            path = os.path.join(queue, name)
            try:
                _symlink(str(os.getpid()), path)
            except FileExistsError:
                continue
            self.ticket = path
            return

    def ticket_is_first(self):
        queue = os.path.dirname(self.ticket)
        for entry in sorted(os.listdir(queue)):
            path = os.path.join(queue, entry)
            waiter = _readlink(path)
            if waiter and not alive(waiter):
                _remove(path)
                continue
            return path == self.ticket
        return False

    def reuse_parent(self):
        marker = self.env.get('POUTINE_HEAVY_RUN_HOLD', '')
        if not marker:
            return False
        parts = marker.split('|', 2)
        if len(parts) != 3:
            return False
        hold_pid, hold_kind, hold_lock = parts
        covered = (
            hold_kind == 'window'
            or (hold_kind == 'sim' and not self.window_heavy)
            or (hold_kind == 'slot' and not self.window_heavy and not self.simulator_build)
        )
        if not covered:
            return False
        if os.path.normcase(os.path.abspath(os.path.dirname(hold_lock))) != os.path.normcase(self.common):
            return False
        if _readlink(hold_lock) != hold_pid or not alive(hold_pid):
            return False
        print(f'heavy-run: reusing the {hold_kind} hold of the enclosing run (pid {hold_pid})', file=sys.stderr)
        raise SystemExit(self.run_command())

    def acquire(self):
        if self.window_heavy:
            self.take_ticket()
        waited = False
        started = 0.0
        reported = 0.0
        while not self.lock:
            if self.window_heavy:
                if self.ticket_is_first():
                    candidate = os.path.join(self.common, 'poutine-heavy-run.lock')
                    if self.take_lock(candidate):
                        self.lock = candidate
            else:
                index = 1
                while index <= self.slots and not self.lock:
                    candidate = os.path.join(self.common, f'poutine-heavy-run.slot{index}')
                    if self.take_lock(candidate):
                        self.lock = candidate
                    index += 1
                if self.lock and self.simulator_build:
                    slot = 1
                    while slot <= self.sim_slots and not self.sim_lock:
                        candidate = os.path.join(self.common, f'poutine-heavy-run.sim{slot}')
                        if self.take_lock(candidate):
                            self.sim_lock = candidate
                        slot += 1
                    if not self.sim_lock:
                        _remove(self.lock)
                        self.lock = ''
            if self.lock:
                break
            now = time.time()
            if not waited:
                waited = True
                started = now
                reported = now
                if self.window_heavy:
                    command = os.path.join(self.common, 'poutine-heavy-run.lock.command')
                    try:
                        with open(command, encoding='utf-8') as handle:
                            holder = handle.read().strip() or 'another window-heavy run'
                    except OSError:
                        holder = 'another window-heavy run'
                    print(f'heavy-run: waiting for {holder}', file=sys.stderr)
                else:
                    if self.simulator_build:
                        print(f'heavy-run: waiting for one of {self.sim_slots} simulator build slots', file=sys.stderr)
                    print(f'heavy-run: waiting for one of {self.slots} windowless slots', file=sys.stderr)
            elif now - reported >= self.report:
                reported = now
                print(f'heavy-run: still waiting for a slot after {int(now - started)} s', file=sys.stderr)
            time.sleep(self.wait)

    def surface_count(self):
        program = _which('ioclasscount', self.env)
        if not program:
            return None
        result = subprocess.run(_program_argv(program, ['IOSurface']), capture_output=True, text=True, env=self.env)
        match = _SURFACE.search(result.stdout or '')
        return int(match.group(1)) if match else None

    def _windows_job(self):
        import ctypes
        from ctypes import wintypes
        kernel = _kernel()
        job = kernel.CreateJobObjectW(None, None)
        if not job:
            return None

        class Basic(ctypes.Structure):
            _fields_ = [
                ('PerProcessUserTimeLimit', ctypes.c_int64),
                ('PerJobUserTimeLimit', ctypes.c_int64),
                ('LimitFlags', wintypes.DWORD),
                ('MinimumWorkingSetSize', ctypes.c_size_t),
                ('MaximumWorkingSetSize', ctypes.c_size_t),
                ('ActiveProcessLimit', wintypes.DWORD),
                ('Affinity', ctypes.c_size_t),
                ('PriorityClass', wintypes.DWORD),
                ('SchedulingClass', wintypes.DWORD),
            ]

        class Extended(ctypes.Structure):
            _fields_ = [
                ('Basic', Basic),
                ('IoInfo', ctypes.c_byte * 48),
                ('ProcessMemoryLimit', ctypes.c_size_t),
                ('JobMemoryLimit', ctypes.c_size_t),
                ('PeakProcessMemoryUsed', ctypes.c_size_t),
                ('PeakJobMemoryUsed', ctypes.c_size_t),
            ]

        info = Extended()
        info.Basic.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not kernel.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info)):
            kernel.CloseHandle(job)
            return None
        self.job = job
        return job

    def run_command(self):
        job = self._windows_job() if os.name == 'nt' else None
        if not job:
            argv = _windows_argv(self.argv, self.env) if os.name == 'nt' else self.argv
            return subprocess.Popen(argv, env=self.env).wait()
        try:
            return _wait_in_job(job, _windows_argv(self.argv, self.env), self.env)
        finally:
            _kernel().CloseHandle(job)
            self.job = None

    def guard_surface(self):
        if not self.window_heavy:
            return
        before = self.surface_count()
        if before is None:
            print('heavy-run: IOSurface count unavailable (ioclasscount); continuing without the pre-check', file=sys.stderr)
            return
        print(f'heavy-run: IOSurface before: {before}')
        if before > 6000:
            print(
                f'heavy-run: refusing a window-heavy run: {before} IOSurfaces held (limit 6000). '
                'WindowServer can end the login session near exhaustion; wait for it to fall or close apps, then retry.',
                file=sys.stderr,
            )
            raise SystemExit(75)

    def release(self):
        _remove(self.ticket)
        _remove(f'{self.lock}.command' if self.lock else '')
        _remove(self.lock)
        _remove(self.sim_lock)

    def main(self):
        node_pin = _load_node_pin()
        try:
            pinned = node_pin.resolve_node(node_pin.repo_of(node_pin.__file__), self.env)
        except SystemExit:
            raise
        bindir = os.path.dirname(pinned)
        self.env['PATH'] = bindir + os.pathsep + self.env.get('PATH', '')
        self.common_dir()
        if self.reuse_parent():
            return
        try:
            self.acquire()
            if self.window_heavy:
                kind = 'window'
            elif self.sim_lock:
                kind = 'sim'
            else:
                kind = 'slot'
            self.env['POUTINE_HEAVY_RUN_HOLD'] = f'{os.getpid()}|{kind}|{self.lock}'
            with open(self.lock + '.command', 'w', encoding='utf-8') as handle:
                handle.write(' '.join(self.argv))
            _remove(self.ticket)
            self.ticket = ''
            self.guard_surface()
            status = self.run_command()
            if self.window_heavy:
                after = self.surface_count()
                shown = '' if after is None else str(after)
                print(f'heavy-run: IOSurface after: {shown}')
            raise SystemExit(status)
        finally:
            self.release()


if __name__ == '__main__':
    Run(sys.argv[1:], os.environ).main()
