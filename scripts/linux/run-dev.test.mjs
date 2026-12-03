// The commit gate runs vitest, so this starts the Python test for the Linux run script.
import { execFile, spawnSync } from 'node:child_process'
import { hostPlatform } from '../../electron/platform/host.ts'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = resolve(dirname(fileURLToPath(import.meta.url)))
const python = hostPlatform() === 'win32'
  ? spawnSync('python', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim()
  : 'python3'
if (hostPlatform() === 'win32' && !python) throw new Error('python was not found')

describe('Linux dev run', () => {
  it('starts the dev server and skips Mac helpers and Learn', async () => {
    const result = await new Promise((done) => {
      execFile(python, ['-m', 'unittest', 'test_run_dev'], {
        cwd: here,
        encoding: 'utf8',
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
        timeout: 60_000,
      }, (error, stdout, stderr) => done({ status: error ? (error.code ?? 1) : 0, out: `${stdout}${stderr}` }))
    })
    expect(result.status, result.out.slice(-2000)).toBe(0)
    expect(result.out).toMatch(/OK/)
  })
})
