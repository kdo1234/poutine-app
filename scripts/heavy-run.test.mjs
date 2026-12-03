import { splitLines } from './lib/splitLines.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { shBin } from './lib/systemBins.mjs'
import { gitBin } from './lib/gitBin.mjs'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'

import { delimiter, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hardenedGitEnv } from '../electron/gitCommand.ts'
import { expectGroupEndsWithKilledParent, expectNoLeftoverGroups, firstPrintedNumber, groupTracker, stubbornScript } from './lib/fixtures/gateTestHelpers.mjs'
import { groupAlive } from './lib/runWithTimeout.mjs'
import { useTempDirs } from '../src/test/tempDirs.ts'
import { pinnedNodeVersion } from './lib/nodePin.mjs'
import { hostPlatform } from '../electron/platform/host.ts'

const win = hostPlatform() === 'win32'
const python = 'python'
const heavyPy = resolve(import.meta.dirname, 'heavy_run.py')

const temp = useTempDirs('poutine-', { until: 'all' })

const script = resolve(import.meta.dirname, 'heavy-run.sh')
const roots = []

// A throwaway git repo (the lock lives in its .git, not in the real repo's) and a fake
// ioclasscount on PATH printing the given count.
function prepare(surfaces, setup = () => {}) {
  const root = temp.make('heavy-run-')
  roots.push(root)
  spawnSync(gitBin, ['init', '-q'], { cwd: root, env: hardenedGitEnv(process.env) })
  setup(root)
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'ioclasscount'), win
    ? `import sys\nif sys.argv[1:2] == ['IOSurface']:\n    print('IOSurface = ${surfaces}')\n`
    : `#!/bin/sh\necho "IOSurface = ${surfaces}"\n`)
  chmodSync(join(bin, 'ioclasscount'), 0o755)
  return { root, env: hardenedGitEnv(process.env, { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` }) }
}

// A `date` on PATH whose `+%s` is one second later on every call, so the script's report interval is counted in
// its own polls, not in wall time that a loaded machine stretches. Only the script's `date +%s` reads it.
function installTickingClock(root) {
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  const ticks = join(root, 'ticks')
  writeFileSync(join(bin, 'date'), `#!/bin/sh\nn=$(cat ${JSON.stringify(ticks)} 2>/dev/null || echo 1000)\necho $((n + 1)) > ${JSON.stringify(ticks)}\necho $n\n`)
  chmodSync(join(bin, 'date'), 0o755)
}

/** The lock `name` of the throwaway repo, held by `pid`. */
function holdLock(root, name, pid) {
  const lock = join(root, '.git', name)
  try {
    symlinkSync(String(pid), lock)
  } catch (error) {
    // Windows without the symlink privilege: the runner reads a file naming the pid the same way.
    if (!win || error?.code === 'EEXIST') throw error
    writeFileSync(lock, String(pid))
  }
  return lock
}

/** The pid a lock names, whether the runner made it a symlink or a file. */
function lockOwner(lock) {
  try {
    return readlinkSync(lock)
  } catch {
    return readFileSync(lock, 'utf8').trim()
  }
}

/** A window lock this process holds, and a window-heavy run of `command` waiting behind it. */
/** A shell body the Mac runner executes, as a Python program the Windows runner executes. */
function toPython(body) {
  const order = /^echo (\S+) >> (.+); sleep ([0-9.]+); echo (\S+) >> \2$/u.exec(body)
  if (order) {
    const log = JSON.stringify(order[2])
    return `import pathlib, time\np = pathlib.Path(${log})\nwith p.open('a', encoding='utf-8') as f:\n    f.write(${JSON.stringify(order[1] + '\n')})\ntime.sleep(${order[3]})\nwith p.open('a', encoding='utf-8') as f:\n    f.write(${JSON.stringify(order[4] + '\n')})\n`
  }
  if (body === 'true') return 'pass'
  if (body === 'ls .git') return "import os\nprint('\\n'.join(sorted(os.listdir('.git'))))"
  const exitCode = /^exit (\d+)$/u.exec(body)
  if (exitCode) return `import sys\nsys.exit(${exitCode[1]})`
  const touch = /^touch (\S+)$/u.exec(body)
  if (touch) return `import pathlib\npathlib.Path(${JSON.stringify(touch[1])}).write_text('')`
  const link = /^readlink (\S+)$/u.exec(body)
  if (link) return `import os\nprint(pathlib.Path(${JSON.stringify(link[1])}).read_text().strip() if not os.path.islink(${JSON.stringify(link[1])}) else os.readlink(${JSON.stringify(link[1])}))`
  const echoed = /^echo (.*)$/u.exec(body)
  if (echoed && !body.includes(';') && !body.includes('>>')) return `print(${JSON.stringify(echoed[1])})`
  throw new Error(`no python for shell body: ${body}`)
}

/** Windows runs scripts/heavy_run.py. A `sh -c` body becomes Python; its words stay so classification still sees them. */
function adapt(args) {
  if (!win) return args
  const out = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === 'sh' && args[index + 1] === '-c' && typeof args[index + 2] === 'string') {
      const body = args[index + 2]
      const source = `import sys\nsys.stdout.reconfigure(newline='\\n')\n${toPython(body)}`
      out.push(python, '-c', source, ...body.split(/\s+/u).filter(Boolean))
      index += 2
      continue
    }
    out.push(args[index])
  }
  return out
}

function heavyArgv(args) {
  return win ? [heavyPy, ...adapt(args)] : [script, ...args]
}

function heavyProgram() {
  return win ? python : shBin
}

function killChild(child, signal) {
  if (!child.pid) return
  if (win) {
    try { child.kill(signal) } catch { /* already exited */ }
    return
  }
  process.kill(-child.pid, signal)
}

/** Windows has no process-group id. A live process still has exit code 259. */
function winProcessAlive(pid) {
  const probe = [
    'import ctypes, sys',
    'pid = int(sys.argv[1])',
    'kernel = ctypes.WinDLL("kernel32", use_last_error=True)',
    'kernel.OpenProcess.restype = ctypes.c_void_p',
    'kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_bool, ctypes.c_uint32]',
    'kernel.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]',
    'kernel.CloseHandle.argtypes = [ctypes.c_void_p]',
    'handle = kernel.OpenProcess(0x1000, False, pid)',
    'if not handle:',
    '    raise SystemExit(1)',
    'code = ctypes.c_uint32()',
    'kernel.GetExitCodeProcess(handle, ctypes.byref(code))',
    'kernel.CloseHandle(handle)',
    'raise SystemExit(0 if code.value == 259 else 1)',
  ].join('\n')
  return spawnSync(python, ['-c', probe, String(pid)]).status === 0
}

function waitBehindLiveWindowLock(command, extraEnv = {}) {
  const { root, env } = prepare(100, (dir) => installTickingClock(dir))
  const lock = holdLock(root, 'poutine-heavy-run.lock', process.pid)
  const child = spawn(heavyProgram(), heavyArgv(['--window-heavy', 'sh', '-c', command]), { cwd: root, detached: true, env: { ...env, ...extraEnv } })
  return { root, env, lock, child }
}

function run(args, surfaces, setup = () => {}) {
  const { root, env } = prepare(surfaces, setup)
  const result = spawnSync(heavyProgram(), heavyArgv(args), { cwd: root, encoding: 'utf8', env })
  return { ...result, root }
}
const groups = groupTracker()

// Windows holds a just-ended process's files for a moment; rmSync retries EPERM and EBUSY itself.
function removeRoot(root) {
  rmSync(root, { recursive: true, force: true, maxRetries: win ? 20 : 0, retryDelay: 50 })
}

afterEach(async () => {
  while (roots.length) await removeRoot(roots.pop())
  await expectNoLeftoverGroups(groups, 'a heavy run')
})

describe('heavy-run.sh node', () => {
  it('runs the command with the pinned node first on PATH, and refuses with the install command when it is missing', () => {
    const { root, env } = prepare(100)
    const home = join(root, 'node-home')
    const pinned = (args) => spawnSync(heavyProgram(), heavyArgv(args), { cwd: root, encoding: 'utf8', env: { ...env, POUTINE_NODE_HOME: home } })
    const missing = pinned(['sh', '-c', 'echo ran'])
    expect([missing.status, missing.stdout]).toEqual([69, ''])
    expect(missing.stderr).toContain(win ? 'install it with scripts/dev/node_pin.py' : 'install it with scripts/dev/node-pin.sh')
    const bin = join(home, pinnedNodeVersion(), 'bin')
    mkdirSync(bin, { recursive: true })
    const version = pinnedNodeVersion()
    if (win) {
      writeFileSync(join(bin, 'node'), `import sys\nif sys.argv[1:2] == ['-v']:\n    print('v${version}')\n    raise SystemExit(0)\nraise SystemExit('the pin stand-in only answers -v')\n`)
    } else {
      writeFileSync(join(bin, 'node'), `#!/bin/sh\n[ "$1" = -v ] && { echo v${version}; exit 0; }\nexec '${process.execPath}' "$@"\n`)
    }
    chmodSync(join(bin, 'node'), 0o755)
    const ran = pinned(win
      ? [python, '-c', 'import os,sys\nprint(os.environ["PATH"].split(os.pathsep)[0])']
      : ['sh', '-c', 'command -v node'])
    const expectedNode = win ? bin : join(bin, 'node')
    expect([ran.status, ran.stdout.trim()]).toEqual([0, expectedNode])
  })
})

describe('heavy-run.sh --window-heavy', () => {
  it('uses the same ceiling as the test surface guard', () => {
    const guard = readFileSync(resolve(import.meta.dirname, '../tests/support/surfaceGuard.ts'), 'utf8')
    const ceiling = /export const absoluteCeiling = (\d+)/.exec(guard)?.[1]
    expect(readFileSync(script, 'utf8')).toContain(`surface_ceiling=${ceiling}`)
  })

  it('refuses above the ceiling and does not run the command', () => {
    const result = run(['--window-heavy', 'sh', '-c', 'touch ran'], 7000)
    expect(result.status).toBe(75)
    expect(result.stderr).toContain('refusing a window-heavy run: 7000 IOSurfaces')
    expect(existsSync(join(result.root, 'ran'))).toBe(false)
  })

  it('prints the count before and after and passes the exit status through', () => {
    const result = run(['--window-heavy', 'sh', '-c', 'exit 3'], 600)
    expect(result.status).toBe(3)
    expect(result.stdout).toContain('IOSurface before: 600')
    expect(result.stdout).toContain('IOSurface after: 600')
  })

  it('runs plainly, with no surface check, without the flag', () => {
    const result = run(['sh', '-c', 'echo hi'], 7000)
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('hi\n')
  })
})

describe('heavy-run.sh locks', () => {
  // A live holder: this test process's pid, which stays alive for the whole run.
  const hold = (root, name) => holdLock(root, name, process.pid)

  it('runs a windowless command beside a live window-heavy run', () => {
    const result = run(['sh', '-c', 'echo ran'], 600, (root) => hold(root, 'poutine-heavy-run.lock'))
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('ran\n')
  })

  it('takes a free windowless slot when another is held, and frees it afterwards', () => {
    // The slot is this repo's .git. Globbing the temp directory waits on every
    // file there and times the test out while a free slot was already taken.
    const result = run(['sh', '-c', 'ls .git'], 600, (root) => hold(root, 'poutine-heavy-run.slot1'))
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('poutine-heavy-run.slot2')
    expect(readdirSync(join(result.root, '.git')).filter((name) => name.startsWith('poutine-heavy-run.'))).toEqual(['poutine-heavy-run.slot1'])
  })

  it('lets a simulator build take the second simulator slot when the first is held, and frees it afterwards', () => {
    const result = run(['sh', '-c', 'ls .git', 'mobile:simulator:build:check'], 600, (root) => hold(root, 'poutine-heavy-run.sim1'))
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('poutine-heavy-run.sim2')
    expect(readdirSync(join(result.root, '.git')).filter((name) => name.startsWith('poutine-heavy-run.'))).toEqual(['poutine-heavy-run.sim1'])
  })

  it('holds no windowless slot while both simulator slots are taken, and runs once one is free', async () => {
    const { root, env } = prepare(600)
    const sims = ['sim1', 'sim2'].map((name) => hold(root, `poutine-heavy-run.${name}`))
    const child = spawn(heavyProgram(), heavyArgv(['sh', '-c', 'echo built', 'mobile:simulator:build:check']), { cwd: root, detached: true, env: { ...env, POUTINE_HEAVY_LOCK_WAIT: '0.2' } })
    let out = ''; let err = ''
    child.stdout.on('data', (chunk) => { out += chunk }); child.stderr.on('data', (chunk) => { err += chunk })
    await vi.waitFor(() => expect(err).toContain('2 simulator build slots'), { timeout: 10000 })
    expect(readdirSync(join(root, '.git')).filter((name) => /^poutine-heavy-run\.slot\d$/u.test(name))).toEqual([])
    expect(out).toBe('')
    rmSync(sims[1])
    await new Promise((done) => child.on('close', done))
    expect(out).toBe('built\n')
  })

  it('names its holder in the lock from the moment the lock exists, so a waiter killed at any moment leaves a lock the next run can take over', () => {
    const result = run(['sh', '-c', 'readlink .git/poutine-heavy-run.slot1'], 600)
    expect(result.status).toBe(0)
    expect(result.stdout).toMatch(/^\d+\n$/)
  })

  it('treats a playwright or e2e command as window-heavy without the flag', () => {
    for (const body of ['echo e2e', 'echo npx playwright test', 'echo /opt/tools/bin/playwright test', 'echo npm run test:e2e:mobile', 'echo npm run test:e2e', 'echo npm run ios:index:probe']) {
      const result = run(['sh', '-c', body], 7000)
      expect(result.status, body).toBe(75)
      expect(result.stderr, body).toContain('refusing a window-heavy run')
    }
  })

  it('keeps a windowless command windowless when only a path names e2e or playwright (a gate\'s vitest file list)', () => {
    const result = run(['sh', '-c', 'echo ran', 'src/tests/transcript-audio.e2e.test.ts', 'tests/playwright/notes-editor.mobile.spec.ts', '--config', 'playwright.mobile.config.ts'], 7000)
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('ran\n')
  })

  it('ends its command\'s whole group when heavy-run itself is SIGKILLed: a grandchild that ignores SIGTERM', async () => {
    const { root, env } = prepare(100)
    if (!win) {
      const pgid = await expectGroupEndsWithKilledParent('sh', [script, process.execPath, '-e', stubbornScript], { cwd: root, env, groups })
      expect(groupAlive(pgid)).toBe(false)
      return
    }
    const sleeper = join(root, 'sleeper.py')
    const launcher = join(root, 'launcher.py')
    writeFileSync(sleeper, 'import time\ntime.sleep(120)\n')
    writeFileSync(launcher, [
      'import subprocess, sys',
      'child = subprocess.Popen([sys.executable, sys.argv[1]])',
      'sys.stdout.write(str(child.pid) + "\\n")',
      'sys.stdout.flush()',
      'child.wait()',
      '',
    ].join('\n'))
    const child = spawn(python, [heavyPy, python, launcher, sleeper], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] })
    const grandchild = await firstPrintedNumber(child)
    child.kill('SIGKILL')
    try {
      await vi.waitFor(() => expect(winProcessAlive(grandchild)).toBe(false), { timeout: 5_000, interval: 100 })
    } finally {
      try { process.kill(grandchild, 'SIGKILL') } catch { /* the job already ended it */ }
    }
  }, 30_000)

  it('takes over a lock whose holder died', () => {
    const result = run(['sh', '-c', 'echo ran'], 600, (root) => holdLock(root, 'poutine-heavy-run.slot1', 999999))
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('ran\n')
  })

  it('lets one of four waiters take a dead window lock, and the others wait, when all read the dead pid first', async () => {
    const { root, env } = prepare(100)
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'])
    const dead = sleeper.pid
    sleeper.kill('SIGKILL')
    await new Promise((resolve) => sleeper.once('exit', resolve))
    const lock = holdLock(root, 'poutine-heavy-run.lock', dead)
    const critical = join(root, 'critical')
    const body = [
      `pid=$(readlink ${JSON.stringify(lock)})`,
      `test "$pid" != ${JSON.stringify(String(dead))} || { echo BADPID; exit 3; }`,
      'kill -0 "$pid" || { echo BADPID; exit 3; }',
      `if ! mkdir ${JSON.stringify(critical)} 2>/dev/null; then echo OVERLAP; exit 2; fi`,
      'sleep 0.3',
      `rmdir ${JSON.stringify(critical)}`,
      'echo ok',
    ].join('; ')
    const criticalPy = [
      'import os, sys, time, ctypes',
      'lock, dead, critical = sys.argv[1:4]',
      'pid = os.readlink(lock) if os.path.islink(lock) else open(lock).read().strip()',
      'def live(holder):',
      '    kernel = ctypes.WinDLL("kernel32", use_last_error=True)',
      '    kernel.OpenProcess.restype = ctypes.c_void_p',
      '    kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_bool, ctypes.c_uint32]',
      '    kernel.CloseHandle.argtypes = [ctypes.c_void_p]',
      '    handle = kernel.OpenProcess(0x1000, False, int(holder))',
      '    if not handle:',
      '        return False',
      '    kernel.CloseHandle(handle)',
      '    return True',
      'if pid == dead or not live(pid):',
      '    print("BADPID")',
      '    raise SystemExit(3)',
      'try:',
      '    os.mkdir(critical)',
      'except FileExistsError:',
      '    print("OVERLAP")',
      '    raise SystemExit(2)',
      'time.sleep(0.3)',
      'os.rmdir(critical)',
      'print("ok")',
    ].join('\n')
    // Every waiter reads the dead pid before any reclaim. The first then pauses 0.1 s and takes
    // the lock; the others pause 0.3 s, so they reach the reclaim while it holds the lock.
    const start = (pause) => spawn(heavyProgram(), heavyArgv(win
      ? ['--window-heavy', python, '-c', criticalPy, lock, String(dead), critical]
      : ['--window-heavy', 'sh', '-c', body]), {
      cwd: root,
      env: { ...env, POUTINE_HEAVY_LOCK_WAIT: '0.2', POUTINE_HEAVY_RECLAIM_PAUSE: pause },
    })
    const waiters = [start('0.1'), start('0.3'), start('0.3'), start('0.3')]
    const settled = await Promise.all(waiters.map((child) => new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.once('exit', (status) => resolve({ status, stdout, stderr }))
    })))
    expect(settled.map((result) => result.status)).toEqual([0, 0, 0, 0])
    expect(settled.map((result) => result.stdout).join('')).toContain('ok')
    expect(settled.map((result) => result.stdout).join('')).not.toContain('OVERLAP')
    expect(settled.map((result) => result.stdout).join('')).not.toContain('BADPID')
    expect(readdirSync(join(root, '.git')).filter((name) => name.startsWith('poutine-heavy-run.lock'))).toEqual([])
    expect(existsSync(critical)).toBe(false)
    expect(readdirSync(join(root, '.git')).some((name) => name.includes('stale'))).toBe(false)
  }, 20_000)

  it('says when it starts waiting for a slot and again every report interval with the time waited', async () => {
    const { child } = waitBehindLiveWindowLock('true', { POUTINE_HEAVY_LOCK_WAIT: '0.05', POUTINE_HEAVY_WAIT_REPORT: '1' })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    await vi.waitFor(() => expect(stderr).toMatch(/still waiting for a slot after 1 s/u), { timeout: 30_000, interval: 20 })
    expect(stderr).toMatch(/^heavy-run: waiting for /u)
    killChild(child, 'SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
  }, 15_000)

  it('leaves a live window lock in place while another window run waits', async () => {
    const { root, lock, child } = waitBehindLiveWindowLock('touch ran', { POUTINE_HEAVY_LOCK_WAIT: '0.05', POUTINE_HEAVY_WAIT_REPORT: '1' })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    // The "still waiting" line is the second poll of the lock: it was retried and left alone.
    await vi.waitFor(() => expect(stderr).toContain('still waiting for a slot'), { timeout: 30_000, interval: 20 })
    expect(lockOwner(lock)).toBe(String(process.pid))
    expect(existsSync(join(root, 'ran'))).toBe(false)
    killChild(child, 'SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
    expect(lockOwner(lock)).toBe(String(process.pid))
  })

  it('serves window-heavy waiters in arrival order, even when a later waiter polls the lock sooner', async () => {
    const { root, env } = prepare(100)
    const lock = holdLock(root, 'poutine-heavy-run.lock', process.pid)
    const queue = join(root, '.git', 'poutine-heavy-run.queue')
    const log = join(root, 'order.txt')
    const orderPy = [
      'import sys, time, pathlib',
      'name, log = sys.argv[1], sys.argv[2]',
      'path = pathlib.Path(log)',
      'with path.open("a", encoding="utf-8", newline="\\n") as handle:',
      '    handle.write(name + "-start\\n")',
      'time.sleep(0.3)',
      'with path.open("a", encoding="utf-8", newline="\\n") as handle:',
      '    handle.write(name + "-end\\n")',
    ].join('\n')
    const start = (name, poll) => {
      const args = win
        ? ['--window-heavy', python, '-c', orderPy, name, log]
        : ['--window-heavy', 'sh', '-c', `echo ${name}-start >> ${log}; sleep 0.3; echo ${name}-end >> ${log}`]
      const child = spawn(heavyProgram(), heavyArgv(args), { cwd: root, detached: true, env: { ...env, POUTINE_HEAVY_LOCK_WAIT: poll } })
      return new Promise((done) => child.once('exit', done))
    }
    // A arrives first but sleeps a whole second between polls; B and C arrive later and poll every 50 ms.
    const exits = [start('A', '1')]
    await vi.waitFor(() => expect(readdirSync(queue)).toHaveLength(1), { timeout: 10_000, interval: 20 })
    exits.push(start('B', '0.05'))
    await vi.waitFor(() => expect(readdirSync(queue)).toHaveLength(2), { timeout: 10_000, interval: 20 })
    exits.push(start('C', '0.05'))
    await vi.waitFor(() => expect(readdirSync(queue)).toHaveLength(3), { timeout: 10_000, interval: 20 })
    rmSync(lock, { recursive: true })
    await Promise.all(exits)
    expect(splitLines(readFileSync(log, 'utf8')).filter(Boolean)).toEqual(['A-start', 'A-end', 'B-start', 'B-end', 'C-start', 'C-end'])
    expect(readdirSync(queue)).toEqual([])
  }, 30_000)

  it('drops the ticket of a waiter that dies, so the next waiter is not held behind it', async () => {
    const { root, env, lock, child } = waitBehindLiveWindowLock('touch ran', { POUTINE_HEAVY_LOCK_WAIT: '0.05' })
    const queue = join(root, '.git', 'poutine-heavy-run.queue')
    await vi.waitFor(() => expect(readdirSync(queue)).toHaveLength(1), { timeout: 10_000, interval: 20 })
    // The ticket names its waiter from the moment it exists, so a kill right after it appears still leaves a reapable ticket.
    expect(lockOwner(join(queue, readdirSync(queue)[0]))).toMatch(/^\d+$/)
    killChild(child, 'SIGKILL')
    await new Promise((resolve) => child.once('exit', resolve))
    rmSync(lock, { recursive: true })
    const result = spawnSync(heavyProgram(), heavyArgv(['--window-heavy', 'sh', '-c', 'echo ran']), { cwd: root, env: { ...env, POUTINE_HEAVY_LOCK_WAIT: '0.05' }, encoding: 'utf8', timeout: 20_000 })
    expect(result.stdout).toContain('ran')
    expect(readdirSync(queue)).toEqual([])
  }, 30_000)
})

describe('heavy-run.sh nested in another heavy run', () => {
  const inner = (flag = '') => {
    if (!win) return `${shBin} ${script} ${flag} sh -c 'echo inner ran'`
    return [python, heavyPy, ...(flag ? [flag] : []), python, '-c', "print('inner ran')"]
  }
  const nestedEnv = { POUTINE_HEAVY_SLOTS: '1', POUTINE_HEAVY_LOCK_WAIT: '0.05' }
  // Async and in its own group: a nested run that wrongly waits must end by a group kill, not hang the file (a shell
  // holds SIGTERM until its foreground child ends, so spawnSync's timeout would not stop it).
  const runOuter = async (outerArgs, command) => {
    const { root, env } = prepare(100)
    const tail = Array.isArray(command) ? command : ['sh', '-c', command]
    const child = spawn(heavyProgram(), heavyArgv([...outerArgs, ...tail]), { cwd: root, detached: true, env: { ...env, ...nestedEnv } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const stop = setTimeout(() => killChild(child, 'SIGKILL'), 10_000)
    await new Promise((resolve) => child.once('close', resolve))
    clearTimeout(stop)
    return { stdout, stderr }
  }

  it('reuses the parent slot, so a run inside the only slot does not wait for a second one', async () => {
    const result = await runOuter([], inner())
    expect(result.stdout).toContain('inner ran')
    expect(result.stderr).toContain('reusing the slot hold')
  })

  it('reuses a window hold for a nested window-heavy run, which then holds no second lock', async () => {
    const result = await runOuter(['--window-heavy'], inner('--window-heavy'))
    expect(result.stdout).toContain('inner ran')
    expect(result.stderr).toContain('reusing the window hold')
  })

  it('takes its own slot when the marker names a dead run, and ignores a marker from another repository', () => {
    for (const marker of ['999999|slot|ROOT/.git/poutine-heavy-run.slot1', `${process.pid}|slot|/elsewhere/.git/poutine-heavy-run.slot1`]) {
      const { root, env } = prepare(100)
      const hold = marker.replace('ROOT', root)
      const result = spawnSync(heavyProgram(), heavyArgv(['sh', '-c', 'echo ran']), { cwd: root, encoding: 'utf8', env: { ...env, POUTINE_HEAVY_RUN_HOLD: hold } })
      expect(result.stdout).toContain('ran')
      expect(result.stderr).not.toContain('reusing')
    }
  })

  it('still queues a nested window-heavy run behind the exclusive lock when its parent holds only a slot', async () => {
    const { root, env } = prepare(100)
    holdLock(root, 'poutine-heavy-run.lock', process.pid)
    const nested = win ? inner('--window-heavy') : ['sh', '-c', inner('--window-heavy')]
    const child = spawn(heavyProgram(), heavyArgv(nested), { cwd: root, detached: true, env: { ...env, ...nestedEnv } })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    await vi.waitFor(() => expect(stderr).toContain('heavy-run: waiting for'), { timeout: 10_000, interval: 20 })
    expect(stderr).not.toContain('reusing')
    killChild(child, 'SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
  }, 15_000)
})
