import { spawn } from 'node:child_process'
import { commandNeedsWindowsShell } from './groupLeader.mjs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeOnOs } from '../../src/test/skipPolicy.ts'
import { run } from '../gate.mjs'
import { expectGroupEndsWithKilledParent, expectNoLeftoverGroups, firstPrintedNumber, groupTracker, stubbornScript as stubborn } from './fixtures/gateTestHelpers.mjs'
import { groupAlive } from './runWithTimeout.mjs'

describe('commandNeedsWindowsShell', () => {
  it('starts a Windows cmd script through the shell', () => {
    expect(commandNeedsWindowsShell('npm.cmd', 'win32')).toBe(true)
    expect(commandNeedsWindowsShell('C:\\Tools\\tool.bat', 'win32')).toBe(true)
    expect(commandNeedsWindowsShell('npm', 'win32')).toBe(false)
    expect(commandNeedsWindowsShell('/usr/bin/npm', 'linux')).toBe(false)
    expect(commandNeedsWindowsShell('npm.cmd', 'linux')).toBe(false)
  })
})

const gate = new URL('../gate.mjs', import.meta.url).href
const groupLeader = new URL('./groupLeader.mjs', import.meta.url).pathname
const logDir = process.env.TMPDIR ?? '/tmp'

const groups = groupTracker()
afterEach(() => expectNoLeftoverGroups(groups, 'a step process'))

describeOnOs(['darwin', 'linux'], 'process groups are POSIX')('gate step process groups', () => {
  it('kills what is left of a stalled step\'s group once the step ends: a grandchild that ignores SIGTERM', async () => {
    const result = await run(process.execPath, ['-e', stubborn], join(logDir, `group-stall-${process.pid}.log`), {}, undefined, false, undefined, { stallMs: 500, pollMs: 100 })
    expect(result.stalled).not.toBeNull()
  }, 30_000)

  it('kills the group when the leader itself is SIGKILLed and the rest of the group is not', async () => {
    const leader = spawn(process.execPath, [groupLeader, process.execPath, '-e', stubborn], { detached: true, stdio: ['pipe', 'pipe', 'inherit'] })
    const pgid = await firstPrintedNumber(leader)
    groups.add(pgid)
    expect(pgid).toBe(leader.pid)
    expect(groupAlive(pgid)).toBe(true)
    leader.kill('SIGKILL')
    await vi.waitFor(() => expect(groupAlive(pgid)).toBe(false), { timeout: 5_000, interval: 100 })
  }, 20_000)

  it('kills a step\'s group when the gate that started it dies without stopping it', async () => {
    const script = `import { run } from ${JSON.stringify(gate)}\nconst pending = run(process.execPath, ['-e', ${JSON.stringify(stubborn)}], ${JSON.stringify(join(logDir, `group-orphan-${process.pid}.log`))}, {}, undefined, false, undefined, { stallMs: 600_000 })\nconst { startedGroups } = await import(${JSON.stringify(gate)})\nconsole.log([...startedGroups][0])\nawait pending`
    const pgid = await expectGroupEndsWithKilledParent(process.execPath, ['--input-type=module', '-e', script], { groups })
    expect(groupAlive(pgid)).toBe(false)
  }, 30_000)
})
