import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { threadId } from 'node:worker_threads'
import electronLog from 'electron-log'
import { rotateLogFileSync, sizeRotatedLogRetention } from './persistedLog'
import { currentIpcOp } from './trustedIpc'
import { createPoutineLoggerAdapter } from '../src/services/poutineLoggerAdapter'
import { redactLogDetails } from '../src/services/logRedaction'
import type { PoutineLogDetails, PoutineLogLevel } from '../src/services/poutineLoggerTypes'
import type { MainProcessError } from '../src/platform/mainProcessErrorTypes'
import { nowDate } from '../src/domain/dateKeys'

const log = electronLog.scope('poutine')
const defaultResolvePath = electronLog.transports.file.resolvePathFn

electronLog.transports.file.level = 'info'
// V6: main.log rotates at 5 MB into main.1.log and main.2.log (electron-log alone keeps one 1 MB main.old.log).
electronLog.transports.file.maxSize = sizeRotatedLogRetention.maxBytes
electronLog.transports.file.archiveLogFn = (file) => {
  try {
    rotateLogFileSync(file.path, sizeRotatedLogRetention.keep)
  } catch {
    // A file that cannot rotate starts again empty, so it stays bounded.
    file.clear()
  }
}
electronLog.transports.console.level = process.env.NODE_ENV === 'production' ? 'warn' : 'debug'

let profileDirectory: string | undefined
let isolatedTestLogDirectory: string | undefined

function vitestLogDirectory(): string {
  const pool = process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? '0'
  // pid plus thread id: worker threads share one pid, and they share process.env, so the pool id alone can collide.
  return join(tmpdir(), 'poutine-test-logs', String(process.pid), `${pool}-${threadId}`)
}

function testLogFile(): string | undefined {
  if (!process.env.VITEST) return undefined
  return join(isolatedTestLogDirectory ?? vitestLogDirectory(), 'main.log')
}

function resolveLogFile(variables: Parameters<typeof defaultResolvePath>[0], message?: Parameters<typeof defaultResolvePath>[1]): string {
  const isolated = testLogFile()
  if (isolated) return isolated
  if (profileDirectory) return join(profileDirectory, 'main.log')
  return defaultResolvePath(variables, message)
}

electronLog.transports.file.resolvePathFn = (variables, message) => resolveLogFile(variables, message)

/** This launch's id, minted once when the logger loads. Main entries carry it. */
const bootSessionId = randomBytes(16).toString('hex')

function write(level: PoutineLogLevel, event: string, details?: PoutineLogDetails) {
  const op = currentIpcOp()
  log[level]({
    at: nowDate().toISOString(),
    event,
    details: redactLogDetails({
      ...(details ?? {}),
      bootSessionId,
      ...(op === undefined ? {} : { op }),
    }),
  })
}

export const poutineElectronLogger = createPoutineLoggerAdapter(write)

const rendererLogLevels = new Set<PoutineLogLevel>(['debug', 'info', 'warn', 'error'])

function rendererLogLevel(value: unknown): PoutineLogLevel {
  return typeof value === 'string' && rendererLogLevels.has(value as PoutineLogLevel) ? value as PoutineLogLevel : 'info'
}

/**
 * A renderer diagnostic on this handler turn. `write` reads `currentIpcOp()` and stamps `bootSessionId`.
 * The file transport drops debug, so a debug event is stored at info and its level stays in details.
 */
export function logRendererDiagnostic(entry: { category: string; event: string; details?: Record<string, unknown> }): void {
  const details = entry.details ?? {}
  const requested = rendererLogLevel(details.level)
  const level = requested === 'debug' ? 'info' : requested
  // sanitizeDiagnosticEntry already caps the name.
  const event = entry.event.length > 0 ? entry.event : 'event'
  const category = entry.category.length > 0 ? entry.category : 'app'
  poutineElectronLogger[level](event, { ...details, category })
}

export function logElectronError(event: string, error: unknown, details?: PoutineLogDetails) {
  poutineElectronLogger.exception(event, error, details)
}

/** The file transport, for a test of its rotation (only this module imports electron-log). */
export function electronLogFileTransportForTests() {
  return electronLog.transports.file
}

/** The file the Electron logger will write on the next line. */
export function electronLogFilePath(): string {
  const isolated = testLogFile()
  if (isolated) return isolated
  if (profileDirectory) return join(profileDirectory, 'main.log')
  throw new Error('electronLogFilePath needs a vitest worker or a profile log directory')
}

/** The file the main-process logger will append, including its production path outside a profile directory. */
export function mainLogFilePath(): string {
  return electronLog.transports.file.getFile().path
}

// Temporary profiles (POUTINE_PROFILE_DIR) keep their logs out of ~/Library/Logs/Poutine.
export function setElectronLogDirectory(directory: string) {
  profileDirectory = directory.length > 0 ? directory : undefined
}

/**
 * Points vitest file logs at a per-worker directory under the temp dir.
 * Ignored unless `VITEST` is set, so a test setup cannot move production logs.
 */
export function enableElectronTestLogIsolation(): void {
  if (!process.env.VITEST) return
  isolatedTestLogDirectory = vitestLogDirectory()
}

/**
 * Production handlers for errors nothing caught in the main process (OB1): each is logged to
 * main.log with a ref and its error class (never its message: messages quote paths and note
 * text) and reported to the windows' diagnostics tail. Having a handler also means Electron never
 * shows its default error modal.
 */
export function installMainProcessErrorLogging(
  target: Pick<NodeJS.Process, 'on'>,
  deps: { nextRef: () => string; report: (error: MainProcessError) => void },
) {
  const handle = (event: 'uncaught_exception' | 'unhandled_rejection') => (error: unknown) => {
    const ref = deps.nextRef()
    logElectronError(`app.${event}`, error, { ref })
    deps.report({ event, ref, errorClass: error instanceof Error ? error.name : typeof error })
  }
  target.on('uncaughtException', handle('uncaught_exception'))
  target.on('unhandledRejection', handle('unhandled_rejection'))
}
