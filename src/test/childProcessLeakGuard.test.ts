import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { hostPlatform } from '../../electron/platform/host.ts'
import { allowLongLivedChild, beginTest, checkAfterFile, checkAfterTest } from './childProcessLeakGuard'

/** A process that stays up. Windows has no `/bin/sleep`; the args still contain `sleep <seconds>`. */
function sleeper(seconds: string) {
  if (hostPlatform() === 'win32') return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'sleep', seconds], { stdio: 'ignore' })
  return spawn('/bin/sleep', [seconds], { stdio: 'ignore' })
}

describe('child process leak guard', () => {
  it('fails a test that leaves a child running, naming the command, and kills it', async () => {
    beginTest()
    const child = sleeper('302')
    await expect(checkAfterTest()).rejects.toThrow(/sleep 302/u)
    await new Promise((resolve) => child.once('exit', resolve))
    expect(child.signalCode).toBe('SIGKILL')
  })

  it('passes a child that exited and one killed by the test', async () => {
    beginTest()
    const done = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    await new Promise((resolve) => done.once('exit', resolve))
    const killed = sleeper('303')
    killed.kill()
    await expect(checkAfterTest()).resolves.toBeUndefined()
  })

  it('waits for a child that ends by itself shortly after the test, instead of reporting it as a leak', async () => {
    beginTest()
    const ending = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 800)'], { stdio: 'ignore' })
    await expect(checkAfterTest()).resolves.toBeUndefined()
    expect(ending.exitCode).toBe(0)
  })

  it('passes a child killed by pid, without waiting for its exit event (a loaded machine delays that past any wait)', async () => {
    beginTest()
    const killed = sleeper('305')
    process.kill(killed.pid as number, 'SIGKILL')
    await expect(checkAfterTest()).resolves.toBeUndefined()
    expect(killed.signalCode, 'the guard waited for the exit event').toBeNull()
  })

  it('lets an opted-in helper run, and forgets the allowance at file end', async () => {
    beginTest()
    allowLongLivedChild('sleep 304')
    const helper = sleeper('304')
    await expect(checkAfterTest()).resolves.toBeUndefined()
    await expect(checkAfterFile()).resolves.toBeUndefined()
    helper.kill('SIGKILL')
  })
})
