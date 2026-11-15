import { describe, expect, it } from 'vitest'
import { createMlxServerPool, freeLocalPort, mlxIdleTimeoutMs, probeMlxLm, type MlxRuntimeResolver } from './mlxServerPool'
import { at } from '../src/test/at';

const resolver = (installed: string[] = ['model-a', 'model-b', 'model-c']): MlxRuntimeResolver => ({
  runner: (model) => (installed.includes(model) ? { python: '/owned/python3', env: {} } : null),
  runtimeInstalled: () => true,
  installedModels: () => installed,
})

/** A pool over fake server processes: records each spawn and kill, and lets a test finish or fail readiness. */
function fakePool(options: { maxServers?: number; leaseTimeoutMs?: number; ready?: (model: string) => boolean; squatted?: boolean } = {}) {
  const spawned: Array<{ model: string; port: number; killed: boolean; exit: () => void }> = []
  const activity: string[] = []
  let nextPort = 40_000
  const aliveAtProbe: boolean[] = []
  const pool = createMlxServerPool({
    onBusy: (model) => activity.push(`busy ${model}`),
    onIdle: (model) => activity.push(`idle ${model}`),
    maxServers: options.maxServers,
    leaseTimeoutMs: options.leaseTimeoutMs,
    freePort: async () => nextPort++,
    waitForServer: async (baseUrl, _timeoutMs, alive) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      // A squatter on the port answers every probe; only `alive()` tells our child failed to bind.
      if (options.squatted) {
        aliveAtProbe.push(alive())
        return true
      }
      const server = spawned.find((item) => baseUrl.endsWith(`:${item.port}`))
      return Boolean(server && !server.killed && (options.ready?.(server.model) ?? true))
    },
    spawnServer: (_runner, model, port) => {
      const listeners: Array<() => void> = []
      const server = { model, port, killed: false, exit: () => listeners.forEach((listener) => listener()) }
      spawned.push(server)
      if (options.squatted) setTimeout(() => server.exit(), 1)
      return {
        stop: () => { server.killed = true; server.exit() },
        onExit: (listener) => { listeners.push(listener) },
      }
    },
  })
  return { pool, spawned, aliveAtProbe, activity }
}

describe('MLX server pool', () => {
  it('idles an MLX server after 10 minutes on AC and 5 on battery', () => {
    expect(mlxIdleTimeoutMs(false)).toBe(10 * 60_000)
    expect(mlxIdleTimeoutMs(true)).toBe(5 * 60_000)
  })

  it('tells the supervisor when a request holds a server and when the last one finishes', async () => {
    const { pool, activity } = fakePool()
    const first = await pool.ensure(resolver(), 'model-a')
    const second = await pool.ensure(resolver(), 'model-a')
    expect(activity).toEqual(['busy model-a'])
    pool.release(first.leaseId)
    expect(activity).toEqual(['busy model-a'])
    pool.release(second.leaseId)
    expect(activity).toEqual(['busy model-a', 'idle model-a'])
    await pool.ensure(resolver(), 'model-a')
    expect(activity.at(-1)).toBe('busy model-a')
  })

  it('serves two models side by side under concurrent alternating requests, starting each server once and stopping none', async () => {
    const { pool, spawned } = fakePool()
    const requests = Array.from({ length: 40 }, (_, index) => pool.ensure(resolver(), index % 2 ? 'model-b' : 'model-a'))
    const urls = await Promise.all(requests)
    // Requests that keep arriving after both servers are up reuse them too.
    await Promise.all(Array.from({ length: 20 }, (_, index) => pool.ensure(resolver(), index % 2 ? 'model-a' : 'model-b')))

    expect(spawned.map((server) => server.model)).toEqual(['model-a', 'model-b'])
    expect(spawned.some((server) => server.killed)).toBe(false)
    expect(new Set(urls.map((url) => url.baseUrl)).size).toBe(2)
    expect(pool.runningModels().sort()).toEqual(['model-a', 'model-b'])
  })

  it('IN6: a port that answers while our child has exited is not ready, and the next request starts again on a new port', async () => {
    const { pool, spawned, aliveAtProbe } = fakePool({ squatted: true })
    await expect(pool.ensure(resolver(), 'model-a')).rejects.toThrow(/exited before it became ready/)
    await expect(pool.ensure(resolver(), 'model-a')).rejects.toThrow(/exited before it became ready/)

    expect(aliveAtProbe).toEqual([false, false])
    expect(spawned.map((server) => server.port)).toEqual([40_000, 40_001])
    expect(pool.runningModels()).toEqual([])
  })

  it('stops the least recently requested idle server when one more model is asked for', async () => {
    const { pool, spawned } = fakePool({ maxServers: 2 })
    for (const model of ['model-a', 'model-b', 'model-a', 'model-c']) pool.release((await pool.ensure(resolver(), model)).leaseId)

    expect(spawned.filter((server) => server.killed).map((server) => server.model)).toEqual(['model-b'])
    expect(pool.runningModels().sort()).toEqual(['model-a', 'model-c'])
  })

  it('never stops a server a request still holds: a third model runs beside two busy ones, and the pool trims back once one finishes', async () => {
    const { pool, spawned } = fakePool({ maxServers: 2 })
    const a = await pool.ensure(resolver(), 'model-a')
    const b = await pool.ensure(resolver(), 'model-b')
    const c = await pool.ensure(resolver(), 'model-c')
    expect(spawned.some((server) => server.killed)).toBe(false)
    expect(pool.runningModels()).toEqual(['model-a', 'model-b', 'model-c'])

    pool.release(b.leaseId)
    pool.release(b.leaseId)
    expect(spawned.filter((server) => server.killed).map((server) => server.model)).toEqual(['model-b'])
    pool.release(a.leaseId)
    pool.release(c.leaseId)
    expect(pool.runningModels()).toEqual(['model-a', 'model-c'])
  })

  it('releases every lease of a holder that went away, so its servers can be stopped again', async () => {
    const { pool, spawned } = fakePool({ maxServers: 1 })
    await pool.ensure(resolver(), 'model-a', 'window-1')
    await pool.ensure(resolver(), 'model-a', 'window-1')
    await pool.ensure(resolver(), 'model-b', 'window-2')
    expect(spawned.some((server) => server.killed)).toBe(false)
    pool.releaseHolder('window-1')
    expect(spawned.filter((server) => server.killed).map((server) => server.model)).toEqual(['model-a'])
    expect(pool.runningModels()).toEqual(['model-b'])
  })

  it('releases a lease that its request never released after the lease timeout, so a hung request stops holding its server', async () => {
    const { pool, spawned } = fakePool({ maxServers: 1, leaseTimeoutMs: 40 })
    const hung = await pool.ensure(resolver(), 'model-a')
    await pool.ensure(resolver(), 'model-b')
    expect(spawned.some((server) => server.killed)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(spawned.filter((server) => server.killed).map((server) => server.model)).toEqual(['model-a'])
    expect(pool.runningModels()).toEqual(['model-b'])
    // The late release of the timed-out lease is a no-op.
    pool.release(hung.leaseId)
    expect(pool.runningModels()).toEqual(['model-b'])
  })

  it('forgets a server that failed to become ready or exited, so the next request starts it again', async () => {
    let readyOnce = false
    const { pool, spawned } = fakePool({ ready: () => readyOnce })
    await expect(pool.ensure(resolver(), 'model-a')).rejects.toThrow(/did not become ready/u)
    readyOnce = true
    await pool.ensure(resolver(), 'model-a')
    at(spawned, 1).exit()
    await pool.ensure(resolver(), 'model-a')

    expect(spawned).toHaveLength(3)
    expect(at(spawned, 0).killed).toBe(true)
  })

  it('names what is missing instead of starting a server, and stops every server on stopAll', async () => {
    const { pool, spawned } = fakePool()
    await expect(pool.ensure(resolver([]), 'model-a')).rejects.toThrow('The weights of model-a are not installed.')
    await expect(pool.ensure({ ...resolver([]), runtimeInstalled: () => false }, 'model-a')).rejects.toThrow(/MLX chat is not installed/u)
    expect(probeMlxLm({ ...resolver(), runtimeInstalled: () => false })).toEqual(expect.objectContaining({ installed: false, models: [] }))

    await Promise.all([pool.ensure(resolver(), 'model-a'), pool.ensure(resolver(), 'model-b')])
    pool.stopAll()
    expect(spawned.every((server) => server.killed)).toBe(true)
    expect(pool.runningModels()).toEqual([])
  })

  it('reports each server as starting, then running, and stops one model alone (Settings -> Components Remove of its weights)', async () => {
    const { pool, spawned } = fakePool()
    const starting = pool.ensure(resolver(), 'model-a')
    expect(pool.states()).toEqual([{ model: 'model-a', state: 'starting' }])
    await Promise.all([starting, pool.ensure(resolver(), 'model-b')])
    expect(pool.states()).toEqual([{ model: 'model-a', state: 'running' }, { model: 'model-b', state: 'running' }])
    pool.stop('model-a')
    expect(spawned.find((server) => server.model === 'model-a')?.killed).toBe(true)
    expect(spawned.find((server) => server.model === 'model-b')?.killed).toBe(false)
    expect(pool.states()).toEqual([{ model: 'model-b', state: 'running' }])
  })

  it('picks a free local port', async () => {
    const port = await freeLocalPort()
    expect(port).toBeGreaterThan(0)
  })
})
