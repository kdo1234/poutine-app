import { randomBytes } from 'node:crypto'
import { createErrorRefSequence, errorRefLabel } from '../src/domain/errorRef'
import type { MainProcessError } from '../src/platform/mainProcessErrorTypes'

/**
 * Crashes leave a trace and a way back (OB1, the minimal slice). Helpers the app spawned
 * (electron/processSupervisor.ts) report a crash or a hang and, when the child asked,
 * restart; an MLX server idles out. The one
 * `new BrowserWindow` site attaches these handlers (concern `window-crash-handlers`): a renderer
 * that dies is logged and reloaded once; a second death shows a recovery screen with Reload and
 * the error's reference id. A hung window and a crashed child process are logged. Every event
 * carries a ref (OB3) and is sent to the other windows for their diagnostics tail. No
 * crashReporter: nothing is uploaded, and macOS keeps native crash reports as `.ips` files.
 */

const bootTag = randomBytes(3).readUIntBE(0, 3).toString(36).padStart(4, '0').slice(-4)
/** This launch's main-process reference ids (`<boot tag>-<seq>`, OB3). */
export const nextMainErrorRef = createErrorRefSequence(bootTag)

export type CrashHandlerDeps = {
  log: (event: string, details: Record<string, unknown>) => void
  /** Tells every window but the one that crashed, for its diagnostics tail. */
  report: (error: MainProcessError) => void
  /** The app's entry URL the recovery screen's Reload goes back to. */
  entryUrl: () => string
  nextRef?: () => string
}

/** The webContents events the handlers need (an Electron BrowserWindow's, or a test double). */
export type CrashWindow = {
  isDestroyed(): boolean
  on(event: 'unresponsive' | 'responsive', listener: () => void): unknown
  webContents: {
    on(event: 'render-process-gone', listener: (event: unknown, details: { reason: string; exitCode: number }) => void): unknown
    reload(): void
    loadURL(url: string): Promise<void>
  }
}

/** The recovery screen after a window's renderer died twice: what happened, Reload, and the ref. */
export function crashRecoveryPageUrl(ref: string, entryUrl: string): string {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Poutine</title><style>
body{font:15px -apple-system,system-ui,sans-serif;background:#14110d;color:#f2ede6;display:grid;place-items:center;height:100vh;margin:0}
main{max-width:28rem;text-align:center}button{font:inherit;padding:.5rem 1.25rem;border-radius:7px;border:1px solid #6b6258;background:#2a241d;color:inherit;cursor:pointer}
small{display:block;margin-top:1rem;opacity:.7}</style></head><body><main>
<h1>This window stopped working</h1><p>Poutine reloaded it once, and it stopped again. Your saved notes are safe. Reload to try again.</p>
<button type="button" onclick="location.href=${JSON.stringify(entryUrl).replace(/"/gu, '&quot;')}">Reload</button>
<small>${errorRefLabel(ref)}</small></main></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

export function attachWindowCrashHandlers(win: CrashWindow, deps: CrashHandlerDeps) {
  const nextRef = deps.nextRef ?? nextMainErrorRef
  let crashes = 0
  win.webContents.on('render-process-gone', (_event, details) => {
    if (win.isDestroyed() || details.reason === 'clean-exit') return
    crashes += 1
    const ref = nextRef()
    deps.log('app.window_render_process_gone', { ref, reasonCode: details.reason, exitCode: details.exitCode, count: crashes })
    deps.report({ event: 'render_process_gone', ref, reasonCode: details.reason, exitCode: details.exitCode })
    if (crashes === 1) win.webContents.reload()
    else void win.webContents.loadURL(crashRecoveryPageUrl(ref, deps.entryUrl())).catch((error: unknown) => deps.log('app.window_recovery_load_failed', { ref, error }))
  })
  win.on('unresponsive', () => {
    const ref = nextRef()
    deps.log('app.window_unresponsive', { ref })
    deps.report({ event: 'unresponsive', ref })
  })
  win.on('responsive', () => deps.log('app.window_responsive', {}))
}

/** A crashed child process (GPU, utility, ...): logged with a ref and reported. */
export function childProcessGoneHandler(deps: Pick<CrashHandlerDeps, 'log' | 'report' | 'nextRef'>) {
  const nextRef = deps.nextRef ?? nextMainErrorRef
  return (_event: unknown, details: { type: string; reason: string; exitCode: number }) => {
    if (details.reason === 'clean-exit') return
    const ref = nextRef()
    deps.log('app.child_process_gone', { ref, processType: details.type, reasonCode: details.reason, exitCode: details.exitCode })
    deps.report({ event: 'child_process_gone', ref, processType: details.type, reasonCode: details.reason, exitCode: details.exitCode })
  }
}
