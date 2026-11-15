import net from 'node:net'
import { afterEach, expect } from 'vitest'
import { workerState } from './workerState'

/**
 * NET-GUARD: the socket half of the AI10 network guard (networkGuard.ts covers `fetch`).
 * Every TCP dial in a unit test (node:http, undici, `net.connect`, a client library) ends in
 * `net.Socket.prototype.connect`, so that is where a dial the test did not earn is refused at
 * once with the address and the test name. Allowed: unix-socket paths, a loopback port some
 * server in this process is listening on right now (tracked from `Server.listen` until it closes,
 * ephemeral ports included), and an address the test opted into with `allowSocketDial` (cleared after each
 * test). A dial that is refused is also recorded, so a caller that swallows the throw still
 * fails the test in afterEach, in every file a reused worker runs.
 */

const guard = workerState('socketGuard', () => ({
  listeningPorts: new Set<number>(),
  optedIn: new Set<string>(),
  refusedDials: [] as string[],
  patched: false,
  naming: false,
}))
const { listeningPorts, optedIn, refusedDials } = guard
function currentTest(): string {
  return expect.getState().currentTestName ?? '(outside a test)'
}

/** A text that shows a refused dial to port 3000 (the full gate printed it from passing tests). */
const REFUSED_3000 = /ECONNREFUSED[^\n]*:3000\b/u

/** The file and test running now, for a line that names who printed it. */
function currentTestLocation(): string {
  const state = expect.getState()
  return `${state.testPath ?? '(no file)'} > ${state.currentTestName ?? '(outside a test)'}`
}

/**
 * Names the test behind a "connect ECONNREFUSED ...:3000" line. Prints one `[econnrefused-3000]` line
 * with the file and test when such a text reaches console, stdout/stderr, an uncaught exception, an
 * unhandled rejection or a socket 'error' of this worker, so the next full run says who dialed.
 */
export function installRefusedDialNaming(report?: (line: string) => void): void {
  if (!report) {
    if (guard.naming) return
    guard.naming = true
  }
  const say = report ?? ((line: string) => process.stderr.write(`${line}\n`))
  const name = (where: string, text: string) => {
    if (REFUSED_3000.test(text) && !text.includes('[econnrefused-3000]')) say(`[econnrefused-3000] ${where} in ${currentTestLocation()}: ${text.slice(0, 200).replace(/\s+/gu, ' ')}`)
  }
  for (const stream of [process.stdout, process.stderr]) {
    const realWrite = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (typeof chunk === 'string') name('stream', chunk)
      return realWrite(chunk, ...rest)
    }) as typeof stream.write
  }
  process.on('uncaughtException', (error) => name('uncaughtException', String(error?.stack ?? error)))
  process.on('unhandledRejection', (reason) => name('unhandledRejection', String((reason as Error | undefined)?.stack ?? reason)))
  const realEmit = net.Socket.prototype.emit
  net.Socket.prototype.emit = function namedEmit(this: net.Socket, event: string | symbol, ...args: unknown[]) {
    if (event === 'error') name('socket error', String((args[0] as Error | undefined)?.stack ?? args[0]))
    return (realEmit as (...a: unknown[]) => boolean).call(this, event, ...args)
  } as typeof net.Socket.prototype.emit
}

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|::1|\[::1\]|0\.0\.0\.0|::)$/iu

/** The refused dials since the last take, then clears them. */
export function takeRefusedSocketDials(): string[] {
  return refusedDials.splice(0)
}

/** Who dialed: the test running then and the frames below this guard. A late dial fails a later test, so this is what names it. */
function dialOrigin(): string {
  const frames = (new Error().stack ?? '').split('\n').slice(1).map((line) => line.trim().replace(/^at /u, '')).filter((line) => !line.includes('socketGuard.ts') && !line.startsWith('node:internal/'))
  return `dialed during "${currentTest()}" from ${frames.slice(0, 6).join(' < ') || 'no frame'}`
}

/** Lets the current test dial `host:port` (or every port of `host` with port `*`), e.g. `127.0.0.1:3000`. */
export function allowSocketDial(address: string): void {
  optedIn.add(address)
}

/** Whether a dial to `host:port` would pass the guard now (a test of an opt-in asks this without dialing). */
export function isSocketDialAllowed(host: string, port: number): boolean {
  return isAllowed({ host, port })
}

function dialAddress(args: unknown[]): { host?: string; port?: number; path?: string } {
  let [first, second] = args
  if (Array.isArray(first)) [first, second] = first as unknown[]
  if (first && typeof first === 'object') {
    const options = first as { host?: string; port?: number | string; path?: string }
    return { host: options.host ?? 'localhost', port: options.port === undefined ? undefined : Number(options.port), path: options.path ?? undefined }
  }
  if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/u.test(first))) {
    return { host: typeof second === 'string' ? second : 'localhost', port: Number(first) }
  }
  return { path: typeof first === 'string' ? first : undefined }
}

function isAllowed({ host, port, path }: { host?: string; port?: number; path?: string | null }): boolean {
  if (typeof path === 'string' || port === undefined || host === undefined) return true
  if (optedIn.has(`${host}:${port}`) || optedIn.has(`${host}:*`)) return true
  return LOOPBACK.test(host) && listeningPorts.has(port)
}

/** Installs the guard on node:net once per worker, and its check on the test file that calls this (the setup file runs per file). */
export function installSocketGuard(): void {
  afterEach(() => {
    optedIn.clear()
    const refused = takeRefusedSocketDials()
    if (refused.length > 0) throw new Error(`Unexpected network dial to ${refused.join(', ')} in test "${currentTest()}": the throw was swallowed.`)
  })
  if (guard.patched) return
  guard.patched = true
  installRefusedDialNaming()
  const realListen = net.Server.prototype.listen
  net.Server.prototype.listen = function patchedListen(this: net.Server, ...args: unknown[]) {
    this.once('listening', () => {
      const address = this.address()
      if (address && typeof address === 'object') {
        const { port } = address
        listeningPorts.add(port)
        this.once('close', () => listeningPorts.delete(port))
      }
    })
    return (realListen as (...a: unknown[]) => net.Server).apply(this, args)
  } as typeof net.Server.prototype.listen

  const realConnect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const target = dialAddress(args)
    if (!isAllowed(target)) {
      const address = `${target.host}:${target.port}`
      refusedDials.push(`${address} (${dialOrigin()})`)
      throw new Error(`Unexpected network dial to ${address} in test "${currentTest()}": a unit test may dial only a server it started (listen on port 0), or opt in with allowSocketDial('${address}').`)
    }
    return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args)
  } as typeof net.Socket.prototype.connect
}
