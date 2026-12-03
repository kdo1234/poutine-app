import { removePathIfPresentSync, setPathModeSync } from './atomicWrite'
import { appendEncodedText } from './commandRunner'
import { launchSeam } from './devOnlyEnv'
import { hostPlatform } from './platform/host.ts'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer, type Server } from 'node:net'
import { isMainThread } from 'node:worker_threads'
import { decodeJsonOrThrow } from '../src/domain/jsonDecode'
import { isRecord } from '../src/domain/unknownText'

/**
 * The Electron e2e harness's control channel into main (tests/electron/electronHarness.ts):
 * a Unix socket at `POUTINE_TEST_CONTROL_SOCKET`, only for a temporary profile of an unpackaged
 * build (the harness, `npm run dev:temp`), never for the real profile or a packaged app (SEC-1),
 * created owner-only (0600). Lines of JSON `{ id, command, args }` in,
 * `{ id, ok, value | reason }` out. It reaches what a renderer can't: main's own state with
 * every window closed (the index service's counters, a helper event fed through main's own
 * helper-line parser as the LAN helper would emit it).
 */

export type TestControlHandlers = Record<string, (args: Record<string, unknown>) => unknown>

type CrashableContents = {
  id: number
  isDestroyed: () => boolean
  getType: () => string
  forcefullyCrashRenderer: () => void
}

const requireElectron = createRequire(import.meta.url)

/** Crashes the app window's renderer. Electron is loaded here, not at import, so a vitest of this file never starts it. */
function crashAppRenderer(): { crashed: number } {
  const electron = requireElectron('electron') as { webContents?: { getAllWebContents?: () => CrashableContents[] } }
  const page = electron.webContents?.getAllWebContents?.().find((contents) => !contents.isDestroyed() && contents.getType() === 'window')
  if (!page) throw new Error('No renderer to crash.')
  page.forcefullyCrashRenderer()
  return { crashed: page.id }
}

const builtinTestCommands: TestControlHandlers = {
  forcefullyCrashRenderer: () => crashAppRenderer(),
}

function withOwnerUmask(run: () => void): void {
  if (!isMainThread) {
    run()
    return
  }
  const previous = process.umask(0o177)
  try {
    run()
  } finally {
    process.umask(previous)
  }
}

function absoluteControlPath(path: string): boolean {
  if (path.startsWith('/')) return true
  return hostPlatform() === 'win32' && (/^[A-Za-z]:[\\/]/u.test(path) || path.startsWith('\\\\'))
}

/** The address `listen` and `connect` use. Windows has no Unix socket, so a filesystem path becomes one named pipe. */
export function controlListenPath(socketPath: string): string {
  if (hostPlatform() !== 'win32') return socketPath
  if (socketPath.startsWith('\\\\.\\pipe\\') || socketPath.startsWith('\\\\?\\pipe\\')) return socketPath
  const name = createHash('sha256').update(socketPath).digest('hex').slice(0, 32)
  return `\\\\.\\pipe\\poutine-${name}`
}

export function testControlSocketPath(env: NodeJS.ProcessEnv, build: { isTemporaryProfile: boolean; isPackaged: boolean }): string | null {
  const path = launchSeam(env, 'POUTINE_TEST_CONTROL_SOCKET')
  return build.isTemporaryProfile && !build.isPackaged && typeof path === 'string' && absoluteControlPath(path) ? path : null
}

export function startTestControlServer(socketPath: string, handlers: TestControlHandlers): Server {
  const listenPath = controlListenPath(socketPath)
  if (listenPath === socketPath) removePathIfPresentSync(socketPath)
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (part: string) => {
      buffer = appendEncodedText(buffer, part)
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
        if (!line) continue
        let request: { id?: unknown; command?: unknown; args?: unknown }
        try {
          request = decodeJsonOrThrow(line, isRecord)
        } catch {
          socket.write(`${JSON.stringify({ id: null, ok: false, reason: 'invalid-json' })}\n`)
          continue
        }
        const command = typeof request.command === 'string' ? request.command : ''
        const handler = Object.prototype.hasOwnProperty.call(handlers, command) ? handlers[command] : builtinTestCommands[command]
        void (async () => {
          let value: unknown
          try {
            if (!handler) throw new Error(`Unknown test control command ${String(request.command)}.`)
            value = await handler(request.args && typeof request.args === 'object' ? request.args as Record<string, unknown> : {})
          } catch (_error) {
            socket.write(`${JSON.stringify({ id: request.id, ok: false, reason: 'failed' })}\n`)
            return
          }
          socket.write(`${JSON.stringify({ id: request.id, ok: true, value: value ?? null })}\n`)
        })()
      }
    })
    socket.on('error', () => undefined)
  })
  // Owner-only from its creation (the umask covers the bind), and again once it listens.
  // A worker thread rejects process.umask, and `listening` can flip true before the
  // listen callback, so the mode is set here as soon as the socket file exists.
  withOwnerUmask(() => {
    server.listen(listenPath, () => {
      if (hostPlatform() !== 'win32') setPathModeSync(socketPath, 0o600)
    })
  })
  // `listening` can already be true before that callback. Set the mode now when the file is there.
  // A Windows named pipe has no Unix mode.
  if (hostPlatform() !== 'win32' && existsSync(socketPath)) setPathModeSync(socketPath, 0o600)
  server.unref()
  return server
}
