import net from 'node:net'
import type { PlaywrightTestConfig } from '@playwright/test'

/**
 * NET-GUARD (Playwright half, ledger L2049): a spec's own node process may dial only a loopback
 * port its harness started. The allowed ports are read, never listed by hand: the dev or preview
 * server in the config (`use.baseURL`, `webServer.url`/`port`), every server this process listens
 * on (a spec's local test server, tracked from `Server.listen`), the DevTools port of an app the
 * harness launched (`allowSpecPort`), and a service a spec names with `allowSpecDial`. Everything
 * else (another port, another host) is refused at `net.Socket.prototype.connect` with the spec and
 * the target. The guard is installed in the worker processes (TEST_WORKER_INDEX), where specs run;
 * the browser pages' own traffic is the page's and is covered by the app's CSP.
 */

type GuardState = { ports: Set<number>; patched: boolean; enabled: boolean; anyLoopbackPort: boolean; refused: string[] }
const key = Symbol.for('poutine.playwrightSocketGuard')
const globals = globalThis as unknown as Record<symbol, GuardState | undefined>
const state: GuardState = (globals[key] ??= { ports: new Set(), patched: false, enabled: true, anyLoopbackPort: false, refused: [] })

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|::1|\[::1\]|0\.0\.0\.0|::)$/iu
const SPEC_FRAME = /(tests[\\/](?:electron|playwright)[\\/][^\s:)]*?\.(?:e2e|spec)(?:\.[a-z]+)*\.ts)/u

/** The loopback port in a URL ("http://127.0.0.1:4273"), or null. */
function loopbackPort(url: string): number | null {
  try {
    const parsed = new URL(url)
    if (!LOOPBACK.test(parsed.hostname)) return null
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
    return port > 0 ? port : null
  } catch {
    return null
  }
}

/** Lets this worker dial a loopback port a harness or spec started (an app's DevTools port, a local service). */
export function allowSpecPort(port: number): void {
  state.ports.add(port)
}

/** Lets this worker dial the loopback service at `url`; a non-loopback URL is ignored, so no outside host is ever opted in. */
export function allowSpecDial(url: string): void {
  const port = loopbackPort(url)
  if (port !== null) state.ports.add(port)
}

/**
 * Runs a Playwright `_electron.launch` the spec makes itself. Playwright dials the DevTools port of the app it just spawned,
 * and that port is known only from the app's stderr, so no dial can be named beforehand. During the launch any loopback port passes and every other host is still refused; the guard is whole again when it returns.
 */
export async function whileLaunchingOwnApp<T>(launch: () => Promise<T>): Promise<T> {
  const was = state.anyLoopbackPort
  state.anyLoopbackPort = true
  try {
    return await launch()
  } finally {
    state.anyLoopbackPort = was
  }
}

/** Whether a dial to `host:port` passes now (unix paths and ports without a host always pass). */
export function isSpecDialAllowed(host: string | undefined, port: number | undefined): boolean {
  if (host === undefined || port === undefined) return true
  return LOOPBACK.test(host) && (state.anyLoopbackPort || state.ports.has(port))
}

/** The spec file in the stack of a dial, or the harness when no spec frame is on it. */
export function specOfStack(stack: string): string {
  return SPEC_FRAME.exec(stack)?.[1] ?? '(harness, no spec frame)'
}

function dialTarget(args: unknown[]): { host?: string; port?: number } {
  let [first, second] = args
  if (Array.isArray(first)) [first, second] = first as unknown[]
  if (first && typeof first === 'object') {
    const options = first as { host?: string; port?: number | string; path?: string }
    if (options.path || options.port === undefined) return {}
    return { host: options.host ?? 'localhost', port: Number(options.port) }
  }
  if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/u.test(first))) return { host: typeof second === 'string' ? second : 'localhost', port: Number(first) }
  return {}
}

/** Reads the dev or preview server port from a Playwright config (its baseURL and webServer entries). */
export function portsOfConfig(config: Pick<PlaywrightTestConfig, 'use' | 'webServer'>): number[] {
  const servers = ([] as Array<{ url?: string; port?: number }>).concat(config.webServer ?? [])
  const found = [config.use?.baseURL, ...servers.map((server) => server.url)].flatMap((url) => (url ? [loopbackPort(url)] : []))
  return [...found, ...servers.map((server) => server.port ?? null)].filter((port): port is number => typeof port === 'number')
}

/** Passes the config through; in a worker process it also installs the guard with the config's server ports allowed. */
export function withSocketGuard<T extends PlaywrightTestConfig>(config: T): T {
  if (process.env.TEST_WORKER_INDEX === undefined) return config
  for (const port of portsOfConfig(config)) state.ports.add(port)
  installSpecSocketGuard()
  return config
}

/** The refusals since the last take, then clears them. */
export function takeRefusedSpecDials(): string[] {
  return state.refused.splice(0)
}

/** Teardown check of a test fixture: throws when a dial was refused during the test, even one the spec caught and swallowed. */
export function assertNoRefusedSpecDials(testTitle: string): void {
  const refused = takeRefusedSpecDials()
  if (refused.length > 0) throw new Error(`"${testTitle}" had ${refused.length} refused dial(s), swallowed or not:\n${refused.map((line) => `- ${line}`).join('\n')}`)
}

export function installSpecSocketGuard(): void {
  if (state.patched) return
  state.patched = true
  const realListen = net.Server.prototype.listen
  net.Server.prototype.listen = function patchedListen(this: net.Server, ...args: unknown[]) {
    this.once('listening', () => {
      const address = this.address()
      if (address && typeof address === 'object') {
        state.ports.add(address.port)
        this.once('close', () => state.ports.delete(address.port))
      }
    })
    return (realListen as (...a: unknown[]) => net.Server).apply(this, args)
  } as typeof net.Server.prototype.listen
  const realConnect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const { host, port } = dialTarget(args)
    if (state.enabled && !isSpecDialAllowed(host, port)) {
      const message = `Playwright socket guard: spec ${specOfStack(new Error().stack ?? '')} dialed ${host}:${port}, a host or port its harness did not start (allowed loopback ports: ${[...state.ports].sort((a, b) => a - b).join(', ') || 'none'}). Start the server in the spec (listen on port 0) or name it with allowSpecDial.`
      state.refused.push(message)
      throw new Error(message)
    }
    return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args)
  } as typeof net.Socket.prototype.connect
}
