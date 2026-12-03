import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { describeOnOs } from '../src/test/skipPolicy.ts'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-heavy-batch-')

describeOnOs(['win32'], 'batch files exist on Windows only')('heavy_run.py on a Windows batch file', () => {
  const run = (args) => {
    const bin = temp.make()
    writeFileSync(join(bin, 'poutine-batch-probe.cmd'), '@echo off\r\necho probe %1\r\nexit /b 5\r\n')
    // Windows spells the variable `Path`; one spelling must reach the child.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'))
    const path = Object.entries(process.env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? ''
    return spawnSync('python3', [resolve('scripts/heavy_run.py'), 'poutine-batch-probe', ...args], { env: { ...env, PATH: `${bin}${delimiter}${path}` }, encoding: 'utf8' })
  }

  it('finds it on PATH by its bare name and passes its exit code on', () => {
    const result = run(['word'])
    expect(result.stdout, result.stderr).toContain('probe word')
    expect(result.status).toBe(5)
  })

  it('refuses an argument cmd.exe would run', () => {
    const result = run(['a&echo injected'])
    expect(result.status).toBe(64)
    expect(result.stdout).not.toContain('injected')
  })
})
