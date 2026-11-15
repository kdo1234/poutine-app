import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { followAbort, withTimeout } from '../src/domain/errors'
import { settleBeforeStop } from '../src/domain/fetchTimeout'
import { launchSeam } from './devOnlyEnv'

/**
 * The port the browser clipper's local server listens on (127.0.0.1). The extension's default is
 * 48735 (`browser-extension/poutine-clipper/shared.js`). A non-packaged or temporary instance (dev,
 * dev:temp, e2e) may name another one in `POUTINE_CLIP_SERVER_PORT`; the packaged real profile
 * always uses the default (a stray environment variable never moves the port the extension talks to).
 */

export const defaultBrowserClipPort = 48735

const browserClipPortEnvName = 'POUTINE_CLIP_SERVER_PORT'

/**
 * The port this instance serves clips on, or null when it serves none. Only the packaged app on
 * a real (non-temporary) profile, packaged or `npm run dev`, binds the fixed default: a temporary
 * profile (dev:temp, e2e, an agent's managed instance) must never hold 48735 ahead of the user's
 * app, so it skips the clipper unless it is given its own port in `POUTINE_CLIP_SERVER_PORT`. Port 0
 * lets the OS pick one (a test launch); `boundBrowserClipPort` then reports the real port.
 */
export function browserClipPortFor(options: { env: NodeJS.ProcessEnv; isTemporaryProfile: boolean}): number | null {
  if (!options.isTemporaryProfile) return defaultBrowserClipPort
  const raw = launchSeam(options.env, browserClipPortEnvName)?.trim()
  if (!raw) return null
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`${browserClipPortEnvName} must be a port number (0–65535), not "${raw}".`)
  return port
}

/**
 * One clipper per Mac: the Safari extension talks to the one fixed port, so when another Poutine
 * already holds it (a dev worktree, an e2e app, a second install) this instance defers to that
 * one, quietly, and never takes the port from it. Any other listen error is a real failure.
 */
/** The clip server. It lives here, not in main, so main does not also open this listener (decision 8). */
export function openBrowserClipServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Server {
  return createServer(handler)
}

export function listenBrowserClipServer(
  server: { once(event: 'error', handler: (error: NodeJS.ErrnoException) => void): unknown; listen(port: number, host: string): unknown },
  port: number,
  handlers: { onDeferred: () => void; onError: (error: Error) => void },
): void {
  server.once('error', (error) => {
    if (error.code === 'EADDRINUSE') handlers.onDeferred()
    else handlers.onError(error)
  })
  server.listen(port, '127.0.0.1')
}

/** The port the clip server is really bound to (the OS's pick for port 0), or null while it is not listening. */
export function boundBrowserClipPort(server: { address(): string | { port: number } | null }): number | null {
  const address = server.address()
  return address !== null && typeof address === 'object' ? address.port : null
}

/** How long Settings waits for the pairing code before showing that secure storage is unavailable. */
const browserClipPairingCodeTimeoutMs = 10_000

/**
 * The pairing code for the Settings status, or '' when secure storage does not answer in `timeoutMs`
 * (a Keychain prompt nobody answers); a failed read rejects, and the caller blanks it too. Settings
 * then says the clipper can't be paired.
 */
export async function readBrowserClipPairingCode(read: () => Promise<string>, timeoutMs: number = browserClipPairingCodeTimeoutMs): Promise<string> {
  const timeout = withTimeout(undefined, timeoutMs)
  let follow: { stop: () => void } | undefined
  const timedOut = new Promise<void>((resolve) => { follow = followAbort(timeout, resolve) })
  try {
    return await settleBeforeStop(read(), timedOut, '')
  } finally {
    follow?.stop()
  }
}
