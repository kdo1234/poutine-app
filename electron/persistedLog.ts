/**
 * The one writer for JSON-lines logs main persists to disk (SEC-7): the
 * vault's `.poutine/logs/<day>.log` (index and renderer log entries) and
 * userData's `power-events.log`. Every entry passes the shared redaction
 * (`redactLogDetails`, the PV1 allow-list in src/services/logRedaction.ts) before it
 * is written, like the main-process and renderer logger wrappers.
 * `src/tests/loggingPolicy.test.ts` keeps raw `appendFile` log writes out of
 * Electron runtime code.
 *
 * It also owns how a size-bounded log is kept (V6): main.log and power-events.log rotate at
 * 5 MB into `<name>.1<ext>` and `<name>.2<ext>`, so 3 files are kept. A day log is kept by the
 * day-log pruner instead (src/domain/vaultLogRetention.ts, PV7). Every append names one.
 */
import { lstat, mkdir, stat } from 'node:fs/promises'
import { dirname, join, parse, resolve } from 'node:path'
import { runtimeDebugLogMaxBytes } from '../src/domain/vaultLogRetention'
import { redactLogDetails } from '../src/services/logRedaction'
import { appendBytesSync, renamePathSync } from './atomicWrite'
import { nowDate } from '../src/domain/dateKeys'

/** A log rotated by size: at `maxBytes` it becomes `<name>.1<ext>`, keeping `keep` files in all. */
export type SizeRotation = { maxBytes: number; keep: number }
/** How an appended log is bounded: by size here, or by `.poutine/logs` day pruning (PV7). */
export type LogRetention = SizeRotation | 'day-log-pruner'

/** The runtime debug log's 5 MB rotation size (one size for every rotated log), 3 files kept. */
export const sizeRotatedLogRetention: SizeRotation = { maxBytes: runtimeDebugLogMaxBytes, keep: 3 }

/** `path` and its rotated files, newest first: `main.log`, `main.1.log`, `main.2.log` for 3. */
export function rotatedLogPaths(path: string, keep: number): string[] {
  const { dir, name, ext } = parse(path)
  return Array.from({ length: keep }, (_, index) => (index === 0 ? path : join(dir, `${name}.${index}${ext}`)))
}

function errorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined
}

/** Shifts `path` into its rotated files; the oldest is replaced. A missing file is skipped. */
export function rotateLogFileSync(path: string, keep: number): void {
  const paths = rotatedLogPaths(path, keep)
  for (let index = paths.length - 1; index > 0; index -= 1) {
    try {
      renamePathSync(paths[index - 1] ?? '', paths[index] ?? '')
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
    }
  }
}

async function rotateWhenDue(path: string, retention: LogRetention): Promise<void> {
  if (retention === 'day-log-pruner') return
  let size: number
  try {
    size = (await stat(path)).size
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
    size = 0
  }
  if (size >= retention.maxBytes) rotateLogFileSync(path, retention.keep)
}

/** mkdir and appendFile follow a symlink. A link in `filePath` or an ancestor must not be written through (SEC-1). */
async function assertLogPathNotThroughSymlink(filePath: string): Promise<void> {
  const absolute = resolve(filePath)
  const { root } = parse(absolute)
  let current = root
  for (const part of absolute.slice(root.length).split(/[\\/]/u)) {
    if (!part) continue
    current = join(current, part)
    const stats = await lstat(current).catch((error: unknown) => {
      if (errorCode(error) === 'ENOENT') return null
      throw error
    })
    if (!stats) return
    if (stats.isSymbolicLink()) throw new Error('Refusing to write a log through a symbolic link.')
  }
}

/** One redacted JSON line per entry, each stamped with `timestamp` unless it carries one. */
export function redactedLogLines(entries: readonly Record<string, unknown>[], now: () => Date = () => nowDate()): string {
  return entries
    .map((entry) => JSON.stringify(redactLogDetails({ timestamp: now().toISOString(), ...entry })))
    .join('\n')
}

/**
 * Appends `entries` to the log at `path` (creating its folder), redacted, first rotating a
 * size-bounded log that reached its limit. No-op for no entries.
 */
export async function appendRedactedLogEntries(path: string, entries: readonly Record<string, unknown>[], retention: LogRetention): Promise<void> {
  if (entries.length === 0) return
  await assertLogPathNotThroughSymlink(path)
  await mkdir(dirname(path), { recursive: true })
  await rotateWhenDue(path, retention)
  appendBytesSync(path, `${redactedLogLines(entries)}\n`)
}
