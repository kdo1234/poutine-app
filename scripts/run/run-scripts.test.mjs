// The run scripts in scripts/run/ are Python (stdlib only, 3.9 compatible, so an `env -i` hook finds
// /usr/bin/python3). Their tests are unittest modules next to them; this runs each module once so the
// commit gate runs them, and reports a failing module with the end of its output.
import { execFile, spawnSync } from 'node:child_process'
import { hostPlatform } from '../../electron/platform/host.ts'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const here = resolve(import.meta.dirname)
// python3 is the Mac name. Windows finds the interpreter as python and runs it by absolute path.
const python = hostPlatform() === 'win32'
  ? spawnSync('python', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim()
  : 'python3'
if (hostPlatform() === 'win32' && !python) throw new Error('python was not found')
const modules = readdirSync(here).filter((f) => /^test_.*\.py$/.test(f)).map((f) => f.slice(0, -3)).sort()

describe('scripts/run Python tests', () => {
  it('has the test modules', () => {
    // The modules are found by name pattern, so a new test_*.py needs no list edit; this only guards that some are found.
    expect(modules).toContain('test_run_scripts')
    expect(modules.length).toBeGreaterThan(1)
  })

  // A temp run dir for the modules, so a script run without its own dir never falls to the real one.
  const runDir = mkdtempSync(join(tmpdir(), 'run-scripts-'))
  afterAll(() => rmSync(runDir, { recursive: true, force: true }))

  // The modules are independent processes: they run side by side, so the file takes as long as the slowest one.
  describe.concurrent('modules', () => {
    for (const mod of modules) {
      it(mod, async () => {
        const r = await new Promise((done) => {
          execFile(python, ['-W', 'ignore::ResourceWarning', '-m', 'unittest', mod], {
            cwd: here,
            encoding: 'utf8',
            env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', POUTINE_RUN_DIR: runDir, POUTINE_COORDINATOR: '' },
            timeout: 120_000,
          }, (error, stdout, stderr) => done({ status: error ? (error.code ?? 1) : 0, out: `${stdout}${stderr}` }))
        })
        const tail = r.out.slice(-4000)
        expect(r.status, tail).toBe(0)
        expect(tail).toMatch(/^OK/m)
      }, 130_000)
    }
  })
})
