import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { cpuMillis } from './cpuTime'

describe('cpuMillis', () => {
  it('counts the work a function does, not the time spent waiting', () => {
    // Spin until this thread has used 20 ms of CPU, however long a loaded machine takes in wall time.
    const busy = cpuMillis(() => {
      const started = process.threadCpuUsage()
      for (;;) {
        const used = process.threadCpuUsage(started)
        if (used.user + used.system >= 20_000) break
      }
    })
    expect(busy).toBeGreaterThanOrEqual(20)
    expect(busy).toBeLessThan(5_000)
  })

  it('is near zero for a function that does nothing', () => {
    expect(cpuMillis(() => undefined)).toBeLessThan(5)
  })

  it('does not count what another thread of the process burns meanwhile', async () => {
    const signal = new Int32Array(new SharedArrayBuffer(4))
    const burner = new Worker(`
      const { workerData } = require('node:worker_threads')
      Atomics.wait(workerData, 0, 0)
      const started = process.threadCpuUsage()
      for (;;) {
        const used = process.threadCpuUsage(started)
        if (used.user + used.system > 100000) break
      }
      Atomics.store(workerData, 0, 2)
      Atomics.notify(workerData, 0)
    `, { eval: true, workerData: signal })
    const processBefore = process.cpuUsage()
    const waited = cpuMillis(() => {
      Atomics.store(signal, 0, 1)
      Atomics.notify(signal, 0)
      Atomics.wait(signal, 0, 1)
    })
    const processUsed = process.cpuUsage(processBefore)
    await burner.terminate()
    expect((processUsed.user + processUsed.system) / 1_000).toBeGreaterThanOrEqual(100)
    expect(waited).toBeLessThan(50)
  })
})
