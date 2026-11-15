/**
 * The mlx_lm.server children, one per MLX model, each on its own local port (electron/mlxServer.ts
 * wires it to Electron). A server serves only the model it was started on, so one shared server
 * had to restart whenever a request named another model, and concurrent evals on two MLX models
 * restarted it on every alternating request. Here each model keeps its own server: requests for
 * different models run side by side and never stop each other's server. At most `maxServers`
 * idle servers stay up (each holds its model's weights in memory): a request for one more model
 * stops the idle server whose model was requested least recently. A server is never stopped
 * while a request holds it (`ensure`'s lease, until `release`), so a request in flight never
 * breaks; while every server is busy one more model runs beside them, and the pool trims back
 * to `maxServers` as soon as a request finishes.
 */
import { createServer, type AddressInfo } from 'node:net'

const mlxNotInstalledMessage = 'MLX chat is not installed on this Mac. Install it in Settings → Components.'

/** Two models side by side: an eval comparing two MLX models never restarts either server. */
const defaultMaxMlxServers = 2
const readinessTimeoutMs = 60_000
/** A lease not released by then is released for its request: a hung request must not hold its server for good. */
const defaultMlxLeaseTimeoutMs = 15 * 60_000

/** MB-4: how long an MLX server stays up after its last completed request. */
const mlxIdleTimeoutOnAcMs = 10 * 60_000
const mlxIdleTimeoutOnBatteryMs = 5 * 60_000

/** 10 minutes on AC, 5 on battery. The powerState owner (#72) supplies `onBattery`. */
export function mlxIdleTimeoutMs(onBattery: boolean): number {
  return onBattery ? mlxIdleTimeoutOnBatteryMs : mlxIdleTimeoutOnAcMs
}

/** The owner's runtime for a model: its Python and the offline hub environment, or null when either is missing. */
export type MlxRuntimeResolver = {
  runner: (model: string) => { python: string; env: Record<string, string> } | null
  runtimeInstalled: () => boolean
  installedModels: () => string[]
}

/** Whether the owner installed mlx-lm and which catalog models have their weights. Does not start a server. */
export function probeMlxLm(resolver: MlxRuntimeResolver): { installed: boolean; detail?: string; models: string[] } {
  const installed = resolver.runtimeInstalled()
  return installed ? { installed, models: resolver.installedModels() } : { installed, detail: mlxNotInstalledMessage, models: [] }
}

export type MlxRunner = NonNullable<ReturnType<MlxRuntimeResolver['runner']>>

/** A started server as the pool sees it: stop it, and hear when it exits (electron/mlxServer.ts owns the process). */
type MlxServerChild = {
  stop: () => void
  onExit: (listener: () => void) => void
}

export type MlxServerPoolDeps = {
  spawnServer: (runner: MlxRunner, model: string, port: number) => MlxServerChild
  /** Polls `baseUrl` until it answers, `timeoutMs` passes, or `alive()` says our child exited (then false). */
  waitForServer: (baseUrl: string, timeoutMs: number, alive: () => boolean) => Promise<boolean>
  freePort?: () => Promise<number>
  maxServers?: number
  leaseTimeoutMs?: number
  /** The model's lease count went from 0 to 1 (a request now holds it). */
  onBusy?: (model: string) => void
  /** The model's last lease was released (idle until the next request or the supervisor's idle stop). */
  onIdle?: (model: string) => void
}

type MlxServerEntry = {
  child: MlxServerChild | null
  /** It answered /v1/models (Settings -> Components shows it as running). */
  started: boolean
  ready: Promise<{ baseUrl: string }>
  lastRequested: number
  /** Requests holding this server (leases not yet released): it is not stopped for another model. */
  leases: number
}

/** A request's hold on its model's server: `release(leaseId)` once the request finished. */
export type MlxServerLease = { baseUrl: string; leaseId: string }

/** A free port on 127.0.0.1, picked by the OS. */
export function freeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })
}

export function createMlxServerPool(deps: MlxServerPoolDeps) {
  const servers = new Map<string, MlxServerEntry>()
  const maxServers = Math.max(1, deps.maxServers ?? defaultMaxMlxServers)
  const freePort = deps.freePort ?? freeLocalPort
  let requestCount = 0

  function stop(model: string) {
    const entry = servers.get(model)
    if (!entry) return
    servers.delete(model)
    entry.child?.stop()
  }

  /** Stops idle servers, least recently requested first, until at most `limit` run; busy ones stay. */
  function trimTo(limit: number) {
    while (servers.size > limit) {
      let oldest: [string, MlxServerEntry] | null = null
      for (const item of servers) if (item[1].leases === 0 && (!oldest || item[1].lastRequested < oldest[1].lastRequested)) oldest = item
      if (!oldest) return
      stop(oldest[0])
    }
  }

  /** Open leases: the server each holds and who asked (a renderer, whose leases go when it does). */
  const leases = new Map<string, { entry: MlxServerEntry; holder: string; timer: ReturnType<typeof setTimeout>; model: string }>()
  const leaseTimeoutMs = deps.leaseTimeoutMs ?? defaultMlxLeaseTimeoutMs
  let leaseCount = 0

  function release(leaseId: string) {
    const held = leases.get(leaseId)
    if (!held) return
    leases.delete(leaseId)
    clearTimeout(held.timer)
    held.entry.leases -= 1
    if (held.entry.leases === 0) deps.onIdle?.(held.model)
    trimTo(maxServers)
  }

  async function lease(entry: MlxServerEntry, holder: string, model: string): Promise<MlxServerLease> {
    const leaseId = `mlx-lease-${++leaseCount}`
    const becameBusy = entry.leases === 0
    entry.leases += 1
    const timer = setTimeout(() => release(leaseId), leaseTimeoutMs)
    timer.unref()
    leases.set(leaseId, { entry, holder, timer, model })
    if (becameBusy) deps.onBusy?.(model)
    try {
      const { baseUrl } = await entry.ready
      return { baseUrl, leaseId }
    } catch (error) {
      release(leaseId)
      throw error
    }
  }

  async function start(model: string, runner: MlxRunner, entry: MlxServerEntry): Promise<{ baseUrl: string }> {
    const port = await freePort()
    // Stopped (a newer model took its place, or stopAll) while the port was picked.
    if (servers.get(model) !== entry) throw new Error(`The MLX server for ${model} was stopped before it started.`)
    const child = deps.spawnServer(runner, model, port)
    entry.child = child
    let exited = false
    child.onExit(() => {
      exited = true
      if (servers.get(model) === entry) servers.delete(model)
    })
    const baseUrl = `http://127.0.0.1:${port}`
    // IN6: ready means the probe answers AND our child still runs; whatever else answers on the
    // port (a squatter, an orphan) while our child failed to bind is never taken for the server.
    const answered = await deps.waitForServer(baseUrl, readinessTimeoutMs, () => !exited)
    if (exited) throw new Error(`mlx_lm.server for ${model} exited before it became ready. Check logs for details.`)
    if (!answered) {
      if (servers.get(model) === entry) stop(model)
      throw new Error('mlx_lm.server did not become ready within the timeout. Check logs for details.')
    }
    entry.started = true
    return { baseUrl }
  }

  /**
   * The server for `model` (the running one, the one starting, or a new one on that model's
   * pinned weights), held for this request until the lease is released.
   */
  function ensure(resolver: MlxRuntimeResolver, model: string, holder = ''): Promise<MlxServerLease> {
    const existing = servers.get(model)
    if (existing) {
      existing.lastRequested = ++requestCount
      return lease(existing, holder, model)
    }
    const runner = resolver.runner(model)
    if (!runner) {
      return Promise.reject(new Error(resolver.runtimeInstalled() ? `The weights of ${model} are not installed. Install them in Settings → Components.` : mlxNotInstalledMessage))
    }
    trimTo(maxServers - 1)
    const entry: MlxServerEntry = { child: null, started: false, ready: Promise.resolve({ baseUrl: '' }), lastRequested: ++requestCount, leases: 0 }
    servers.set(model, entry)
    entry.ready = start(model, runner, entry)
    // A failed start forgets the entry, so the next request starts the server again.
    entry.ready.catch(() => {
      if (servers.get(model) === entry) servers.delete(model)
    })
    return lease(entry, holder, model)
  }

  /** Releases every lease `holder` still has (its renderer went away mid-request). */
  function releaseHolder(holder: string) {
    for (const [leaseId, held] of [...leases]) if (held.holder === holder) release(leaseId)
  }

  /** Stops every server (before quit, or before the runtime is removed). */
  function stopAll() {
    for (const model of [...servers.keys()]) stop(model)
  }

  return {
    ensure,
    release,
    releaseHolder,
    stop,
    stopAll,
    /** The base URLs of the servers an open lease holds. */
    leasedBaseUrls: async () => {
      const urls = await Promise.all([...leases.values()].map(async (held) => {
        try {
          return (await held.entry.ready).baseUrl
        } catch {
          // best-effort: a server that failed to start has no URL to allow
          return ''
        }
      }))
      return [...new Set(urls.filter(Boolean))]
    },
    runningModels: () => [...servers.keys()],
    /** Each server's model and whether it is up yet. */
    states: () => [...servers].map(([model, entry]) => ({ model, state: entry.started ? 'running' as const : 'starting' as const })),
  }
}
