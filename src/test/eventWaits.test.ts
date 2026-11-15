import { spawn } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { childExit, fileHolds, until } from './eventWaits'
import { useTempDirs } from './tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-event-waits-')

describe('event waits', () => {
  it('resolves on a child exit, also for a child that has already exited', async () => {
    const child = spawn(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' })
    await childExit(child)
    expect(child.exitCode).toBe(3)
    await childExit(child)
  })

  it('resolves once a file appears and once it holds a text', async () => {
    const dir = temp.make('files-')
    const path = join(dir, 'ready')
    const appears = fileHolds(path)
    const holds = fileHolds(path, 'term')
    let held = false
    void holds.then(() => { held = true })
    writeFileSync(path, 'ready\n')
    await appears
    expect(held).toBe(false)
    appendFileSync(path, 'term\n')
    await holds
    expect(held).toBe(true)
    await fileHolds(path, 'ready')
  })

  it('checks a condition until it holds', async () => {
    let checks = 0
    await until(() => (checks += 1) >= 3, 1)
    expect(checks).toBe(3)
  })
})
