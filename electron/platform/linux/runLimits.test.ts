import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { useTempDirs } from '../../../src/test/tempDirs'
import { linuxRunWatch, runLimitExceeded } from './runLimits'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-run-limits-')

/** A `/proc` of processes: [pid, parent, resident kB, swapped kB]. */
async function fakeProc(processes: ReadonlyArray<readonly [number, number, number, number]>) {
  const root = temp.make()
  for (const [pid, parent, resident, swapped] of processes) {
    await mkdir(join(root, String(pid)))
    await writeFile(join(root, String(pid), 'stat'), `${pid} (a name) S ${parent} 1`)
    await writeFile(join(root, String(pid), 'status'), `VmRSS:\t${resident} kB\nVmSwap:\t${swapped} kB\n`)
  }
  return root
}

async function stoppedBy(root: string, limits: { memoryMb: number; maxProcesses: number }) {
  const exceeded = vi.fn()
  const stop = linuxRunWatch(limits, root)(10, exceeded)
  try {
    await vi.waitFor(() => expect(exceeded).toHaveBeenCalled(), { timeout: 2000, interval: 20 })
  } finally {
    stop()
  }
  return exceeded.mock.calls[0]![0] as { code: number; message: string }
}

describe('Linux sandbox run limits', () => {
  it('adds up the run’s own tree, swap included, and no other process', async () => {
    // 11 and 12 are below the launched process 10; 99 is not.
    const root = await fakeProc([[10, 1, 0, 0], [11, 10, 600, 400], [12, 11, 100, 0], [99, 1, 999_999, 0]])
    expect(await stoppedBy(root, { memoryMb: 1, maxProcesses: 8 })).toEqual({ code: 121, message: 'The agent exceeded the memory limit.' })
    expect(runLimitExceeded({ processes: 2, residentKb: 1100 }, { memoryMb: 2, maxProcesses: 8 })).toBeUndefined()
  })

  it('allows the limit plus bubblewrap’s own process, and no more', () => {
    const limits = { memoryMb: 100, maxProcesses: 2 }
    expect(runLimitExceeded({ processes: 3, residentKb: 0 }, limits)).toBeUndefined()
    expect(runLimitExceeded({ processes: 4, residentKb: 0 }, limits)?.message).toBe('The agent started more processes than its limit allows.')
  })

  it('stops the run when the limits cannot be read', async () => {
    expect((await stoppedBy('/nonexistent-proc', { memoryMb: 1, maxProcesses: 1 })).code).toBe(125)
  })
})
