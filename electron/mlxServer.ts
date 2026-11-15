/**
 * macOS MLX runtime: spawns mlx-lm's OpenAI-compatible server as a child
 * process on first use of a model and reuses it for that model's later chat
 * requests (one server per model, electron/mlxServerPool.ts). The server speaks
 * /v1/chat/completions with SSE streaming, so we can route MLX models through
 * the same streaming path as any OpenAI-compatible endpoint — no proxy hacks,
 * no model substitution.
 *
 * Runs only on what the component owner installed (item 9.2): the mlx-lm
 * runtime (electron/components/pythonComponents.ts) and the model's weights at
 * their pinned revision, read offline (HF_HUB_OFFLINE=1 on that copy). A missing
 * runtime or weight set is a clear "not installed" error with the Install action
 * in Settings → Components, never a fallback to the user's python3 or to Ollama.
 */
import { withTelemetryOff } from './telemetryOffEnv'
import { app, powerMonitor } from 'electron'
import { readOnBattery } from './powerState'
import { processSupervisor, spawnSupervised } from './processSupervisor'
import { poutineElectronLogger } from './logger'
import { createMlxServerPool, mlxIdleTimeoutMs, type MlxRuntimeResolver, type MlxServerLease } from './mlxServerPool'
import { fetchWithTimeout } from '../src/domain/fetchTimeout'
import { nowMs } from '../src/domain/dateKeys'

async function waitForServer(baseUrl: string, timeoutMs: number, alive: () => boolean): Promise<boolean> {
  const deadline = nowMs() + timeoutMs
  while (nowMs() < deadline && alive()) {
    try {
      // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- MLX serves only a local development HTTP endpoint.
      const res = await fetchWithTimeout(fetch, `${baseUrl}/v1/models`, { method: 'GET' }, 2_000)
      if (res.ok) return alive()
    } catch {
      // best-effort: not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return false
}

/** No power reading yet (the powerState owner is #72): a missing answer counts as battery, the shorter idle. */
function mlxOnBattery(): boolean {
  return readOnBattery(powerMonitor, true)
}

/** model → the supervised pid, so a lease can arm and clear that child's idle timer. */
const pidsByModel = new Map<string, number>()

const servers = createMlxServerPool({
  waitForServer,
  onBusy: (model) => processSupervisor.markBusy(pidsByModel.get(model)),
  onIdle: (model) => processSupervisor.markIdle(pidsByModel.get(model)),
  spawnServer: (runner, model, port) => {
    const child = spawnSupervised('mlx-server', runner.python, ['-m', 'mlx_lm.server', '--host', '127.0.0.1', '--port', String(port), '--model', model], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: withTelemetryOff({ PATH: '/usr/bin:/bin', HOME: app.getPath('home'), LANG: 'en_US.UTF-8', ...runner.env }),
      // Re-read at each arm: 10 min on AC, 5 min on battery, after the last completed request.
      idleTimeoutMs: () => mlxIdleTimeoutMs(mlxOnBattery()),
      onFault: (fault) => poutineElectronLogger.warn('mlx_server.fault', { model, reasonCode: fault.reason, exitCode: fault.exitCode, restarts: fault.restarts }),
    })
    if (child.pid) pidsByModel.set(model, child.pid)
    // The request that started the server is in flight before the pool can see the pid.
    processSupervisor.markBusy(child.pid)
    child.stdout?.on('data', (data) => poutineElectronLogger.debug('mlx_server.stdout', { model, output: String(data) }))
    child.stderr?.on('data', (data) => poutineElectronLogger.warn('mlx_server.stderr', { model, output: String(data) }))
    child.on('exit', (code) => {
      pidsByModel.delete(model)
      if (code === 0 || code == null) poutineElectronLogger.debug('mlx_server.exited', { model, code })
      else poutineElectronLogger.warn('mlx_server.exited', { model, code })
    })
    return {
      stop: () => { processSupervisor.stop(child.pid) },
      onExit: (listener) => { child.on('exit', listener) },
    }
  },
})

/**
 * The server for `model`, started on that model's pinned weights when it is not running, held
 * for `holder`'s request until `releaseMlxServer(leaseId)` (or `releaseMlxServerHolder`).
 */
export function ensureMlxServer(resolver: MlxRuntimeResolver, model: string, holder: string): Promise<MlxServerLease> {
  return servers.ensure(resolver, model, holder)
}

/** The request holding `leaseId` finished: its server may be stopped for another model again. */
export function releaseMlxServer(leaseId: string): void {
  servers.release(leaseId)
}

/** The base URLs of the servers a request currently holds (the local model relay's MLX targets). */
export function leasedMlxBaseUrls(): Promise<string[]> {
  return servers.leasedBaseUrls()
}

/** `holder` (a renderer) went away: every request it still held is over. */
export function releaseMlxServerHolder(holder: string): void {
  servers.releaseHolder(holder)
}

/** The servers' state: MLX's part of the component status model (src/domain/componentStatus.ts `mlxRunningState`). */
export function mlxServerState(): { state: 'starting' | 'running' | 'stopped'; model: string | null } {
  const states = servers.states()
  const running = states.filter((entry) => entry.state === 'running').map((entry) => entry.model)
  if (running.length) return { state: 'running', model: running.join(', ') }
  const starting = states.map((entry) => entry.model)
  return starting.length ? { state: 'starting', model: starting.join(', ') } : { state: 'stopped', model: null }
}

/** Stops the server of one model (before its weights are removed or replaced). */
export function stopMlxServerFor(model: string): void {
  servers.stop(model)
}

/** Stops every MLX server (before quit, or before the mlx-lm runtime is removed). */
export function stopMlxServer(): void {
  servers.stopAll()
}

app.on('before-quit', stopMlxServer)
