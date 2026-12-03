import { spawn, spawnSync } from 'node:child_process'
import { gitBin } from './lib/gitBin.mjs'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hardenedGitEnv } from '../electron/gitCommand.ts'
import { hostPlatform } from '../electron/platform/host.ts'
import { judgeRun, parseArgs, runMutationCheck, testCommand } from './lib/mutation-check.mjs'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const script = resolve(import.meta.dirname, 'mutation-check.mjs')
const roots = []
// Node's child.kill('SIGINT') is TerminateProcess on Windows. Python starts the check in a new
// process group that still shares this console, then a stdin line sends Ctrl+Break, which Node reports as SIGBREAK.
const windowsBreakHelper = `
import ctypes, subprocess, sys, threading
node, cwd = sys.argv[1], sys.argv[2]
proc = subprocess.Popen([node, *sys.argv[3:]], cwd=cwd, creationflags=subprocess.CREATE_NEW_PROCESS_GROUP, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
def pump():
    while True:
        chunk = proc.stdout.read(4096)
        if not chunk:
            break
        sys.stdout.buffer.write(chunk)
        sys.stdout.buffer.flush()
threading.Thread(target=pump, daemon=True).start()
sys.stdin.readline()
ctypes.WinDLL('kernel32').GenerateConsoleCtrlEvent(1, proc.pid)
try:
    code = proc.wait(timeout=10)
except subprocess.TimeoutExpired:
    proc.kill()
    code = proc.wait()
sys.exit(code if code is not None else 1)
`

function spawnWindowsBreak(cwd, args) {
  return spawn('python', ['-u', '-c', windowsBreakHelper, process.execPath, cwd, ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
}
const source = 'export const limit = 10\nexport const name = "guarded"\n'

function repo() {
  const root = temp.make('mutation-check-')
  roots.push(root)
  const git = (...args) => spawnSync(gitBin, args, { cwd: root, encoding: 'utf8', env: hardenedGitEnv(process.env) })
  git('init', '-q')
  writeFileSync(join(root, 'src.ts'), source)
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init')
  return root
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})

const literal = { file: 'src.ts', search: 'limit = 10', replace: 'limit = 99', tests: ['x.test.ts'] }
// A fake "guard" that reads the file and fails when the planted text is there.
const guard = (root) => (readFileSync(join(root, 'src.ts'), 'utf8').includes('limit = 99') ? 1 : 0)
const blindGuard = () => 0

describe('mutation-check', () => {
  it('reports caught when the tests fail on the planted violation, and restores the file', async () => {
    const root = repo()
    const result = await runMutationCheck(literal, { cwd: root, runTests: guard, log: () => undefined })
    expect(result.outcome).toBe('caught')
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe(source)
  })

  it('reports missed when the tests still pass, and restores the file', async () => {
    const root = repo()
    const result = await runMutationCheck(literal, { cwd: root, runTests: blindGuard, log: () => undefined })
    expect(result.outcome).toBe('missed')
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe(source)
  })

  it('refuses a file with uncommitted changes and leaves it alone', async () => {
    const root = repo()
    writeFileSync(join(root, 'src.ts'), `${source}// edited\n`)
    await expect(runMutationCheck(literal, { cwd: root, runTests: guard, log: () => undefined })).rejects.toThrow(/uncommitted/)
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe(`${source}// edited\n`)
  })

  it('restores when the test run throws', async () => {
    const root = repo()
    await expect(runMutationCheck(literal, { cwd: root, runTests: () => { throw new Error('boom') }, log: () => undefined })).rejects.toThrow('boom')
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe(source)
  })

  it('rejects a search text that is missing or ambiguous', async () => {
    const root = repo()
    await expect(runMutationCheck({ ...literal, search: 'nope' }, { cwd: root, runTests: guard, log: () => undefined })).rejects.toThrow(/found 0/)
    await expect(runMutationCheck({ ...literal, search: 'export' }, { cwd: root, runTests: guard, log: () => undefined })).rejects.toThrow(/found 2/)
  })

  it('applies a JS transform (real node, through the CLI)', () => {
    const root = repo()
    writeFileSync(join(root, 'mutate.mjs'), "export default (text) => text.replace('10', '99')\n")
    const node = process.execPath.includes(' ') ? `"${process.execPath}"` : process.execPath
    const run = (command) => spawnSync(process.execPath, [script, 'src.ts', '--transform', 'mutate.mjs', '--command', command, '--', 'x'], { cwd: root, encoding: 'utf8' })
    // The fake guard fails (exit 1) when the planted 99 is present. A shell `grep` is not a Windows program.
    writeFileSync(join(root, 'guard.mjs'), "import { readFileSync } from 'node:fs'\nprocess.exit(readFileSync('src.ts', 'utf8').includes('99') ? 1 : 0)\n")
    writeFileSync(join(root, 'pass.mjs'), 'process.exit(0)\n')
    const caught = run(`${node} guard.mjs`)
    expect(caught.status).toBe(0)
    expect(caught.stdout).toContain('guard caught it')
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe(source)
    const missed = run(`${node} pass.mjs`)
    expect(missed.status).toBe(1)
    expect(missed.stdout).toContain('guard missed it')
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe(source)
  })

  it('parses arguments', () => {
    expect(parseArgs(['a.ts', '--search', 'x', '--replace', 'y', '--', 't1', 't2'])).toMatchObject({ file: 'a.ts', search: 'x', replace: 'y', tests: ['t1', 't2'] })
    expect(() => parseArgs(['a.ts', '--', 't'])).toThrow(/either/)
    expect(() => parseArgs(['a.ts', '--search', 'x', '--replace', 'y'])).toThrow(/test files/)
  })

  it('restores the file when interrupted with Ctrl-C mid-run', async () => {
    const root = repo()
    writeFileSync(join(root, 'sleep.mjs'), 'setTimeout(() => {}, 30000)\n')
    const node = process.execPath.includes(' ') ? `"${process.execPath}"` : process.execPath
    const args = [script, 'src.ts', '--search', 'limit = 10', '--replace', 'limit = 99', '--command', `${node} sleep.mjs`, '--', 'x']
    const windows = hostPlatform() === 'win32'
    const child = windows ? spawnWindowsBreak(root, args) : spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks = []
    child.stdout.on('data', (chunk) => { chunks.push(Buffer.from(chunk)) })
    const out = () => Buffer.concat(chunks).toString('utf8')
    for (let i = 0; i < 100 && !out().includes('planted'); i += 1) await new Promise((r) => setTimeout(r, 100))
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toContain('limit = 99')
    if (windows) child.stdin.write('break\n')
    else child.kill('SIGINT')
    await new Promise((resolveExit) => child.on('exit', resolveExit))
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe(source)
  })
})

const fixtureDir = 'scripts/lib/fixtures/mutation-ts'
const fixtureFile = `${fixtureDir}/limit.fixture.mjs`
const repoRoot = resolve(import.meta.dirname, '..')
const vitestArgs = ['--config', `${fixtureDir}/vitest.config.mjs`, `${fixtureDir}/guard.fixture.mjs`]

describe('mutation-check Swift command', () => {
  const options = { swift: 'swift/Pkg', filter: 'Limit', tests: [] }

  it('runs swift through the Linux toolchain wrapper, and plain where there is none', () => {
    const wrapped = testCommand(options, { platform: 'linux', wrapper: '/tools/swift-env' })
    expect(wrapped.args.slice(0, 3)).toEqual(['/tools/swift-env', 'swift', 'test'])
    expect(testCommand(options, { platform: 'linux', wrapper: '' }).args[0]).toBe('swift')
    expect(testCommand(options, { platform: 'darwin', wrapper: '/tools/swift-env' }).args[0]).toBe('swift')
  })
})

describe('mutation-check run judging', () => {
  const swiftTestingFail = '􀢄  Test limitIsTen() recorded an issue at A.swift:1:1: Expectation failed\n􀢄  Test run with 1 test in 1 suite failed after 0.001 seconds with 1 issue.'
  const swiftTestingPass = '􁁛  Test run with 2 tests in 1 suite passed after 0.001 seconds.'
  it.each([
    ['vitest', 1, ' Test Files  1 failed (1)\n      Tests  1 failed | 2 passed (3)', 'failed'],
    ['vitest', 0, ' Test Files  1 passed (1)\n      Tests  3 passed (3)', 'passed'],
    ['vitest', 1, ' FAIL  g.test.ts [ g.test.ts ]\nError: Failed to load url ./x\n Test Files  1 failed (1)\n      Tests  no tests', 'invalid'],
    ['vitest', 1, 'No test files found, exiting with code 1', 'invalid'],
    ['vitest', 1, 'npm error could not determine executable to run', 'invalid'],
    ['vitest', 0, 'nothing ran', 'invalid'],
    ['swift', 1, swiftTestingFail, 'failed'],
    ['swift', 1, "Test Suite 'All tests' failed\n\t Executed 1 test, with 1 failure (0 unexpected) in 0.1 seconds", 'failed'],
    ['swift', 0, swiftTestingPass, 'passed'],
    ['swift', 0, "\t Executed 1 test, with 0 failures (0 unexpected) in 0.1 seconds", 'passed'],
    ['swift', 1, "L.swift:3:1: error: cannot find 'x' in scope\nerror: fatalError", 'invalid'],
    ['swift', 1, 'error: Build failed', 'invalid'],
    ['swift', 0, '􁁛  Test run with 0 tests in 0 suites passed after 0.001 seconds.\n\t Executed 0 tests, with 0 failures (0 unexpected)', 'invalid'],
    ['swift', 1, 'heavy-run: refused', 'invalid'],
  ])('%s status %s is %s', (kind, status, output, verdict) => {
    expect(judgeRun(kind, status, output)).toBe(verdict)
  })

  it('reports invalid, never caught, when the run errors without a test failing', async () => {
    const root = repo()
    const result = await runMutationCheck(literal, { cwd: root, runTests: () => ({ status: 1, verdict: 'invalid' }), log: () => undefined })
    expect(result.outcome).toBe('invalid')
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe(source)
  })

  it('parses --swift and --filter', () => {
    expect(parseArgs(['a.swift', '--search', 'x', '--replace', 'y', '--swift', 'pkg', '--filter', 'T'])).toMatchObject({ swift: 'pkg', filter: 'T', tests: [] })
    expect(() => parseArgs(['a.swift', '--search', 'x', '--replace', 'y', '--swift', 'pkg'])).toThrow(/--filter/)
    expect(() => parseArgs(['a.ts', '--search', 'x', '--replace', 'y', '--filter', 'T', '--', 't'])).toThrow(/--swift/)
  })

  describe('real vitest on a fixture TS test (through the CLI)', () => {
    const run = (replace, tests = vitestArgs) => spawnSync(process.execPath, [script, fixtureFile, '--search', 'limit = 10', '--replace', replace, '--', ...tests], { cwd: repoRoot, encoding: 'utf8' })
    it('counts a failing test as caught', () => {
      const result = run('limit = 99')
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('guard caught it')
    })
    it('reports a load error before any test as invalid, not caught', () => {
      const result = run('limit = (')
      expect(result.status).toBe(2)
      expect(result.stderr).toContain('mutation run invalid')
    })
    it('reports a run with no test files as invalid, not caught', () => {
      const result = run('limit = 99', ['--config', `${fixtureDir}/vitest.config.mjs`, 'missing.fixture.mjs'])
      expect(result.status).toBe(2)
      expect(result.stderr).toContain('mutation run invalid')
    })
    it('reports missed when the mutation leaves the test green', () => {
      const result = run('limit = 10 // same')
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('guard missed it')
    })
    const fixtureClean = () => spawnSync(gitBin, ['status', '--porcelain', '--', fixtureFile], { cwd: repoRoot, encoding: 'utf8', env: hardenedGitEnv(process.env) }).stdout === ''
    it('runs two files in one call: caught when one of them fails', () => {
      const result = run('limit = 99', [...vitestArgs, `${fixtureDir}/other.fixture.mjs`])
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('guard caught it')
      expect(fixtureClean()).toBe(true)
    })
    it('runs two files in one call: missed when neither fails', () => {
      const result = run('limit = 10 // same', [...vitestArgs, `${fixtureDir}/other.fixture.mjs`])
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('guard missed it')
      expect(fixtureClean()).toBe(true)
    })
    it('reports a nonexistent file among several as invalid even when another would catch', () => {
      const result = run('limit = 99', [...vitestArgs, `${fixtureDir}/missing.fixture.mjs`])
      expect(result.status).toBe(2)
      expect(result.stderr).toContain('mutation run invalid')
      expect(fixtureClean()).toBe(true)
    })
    it('leaves the fixture file as committed', () => {
      expect(spawnSync(gitBin, ['status', '--porcelain', '--', fixtureFile], { cwd: repoRoot, encoding: 'utf8', env: hardenedGitEnv(process.env) }).stdout).toBe('')
    })
  })
})
