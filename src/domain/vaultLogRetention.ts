import runtimeDebugLogPolicy from '../../shared/contracts/runtime-debug-log/policy.json' with { type: 'json' }
import { localDateKey, nowDate } from './dateKeys'
import { markdownTextLines } from './markdownLineEndings'

/**
 * How long the logs Poutine keeps inside a vault live (PV7): the one retention policy, applied
 * on the desktop by electron/vaultLogRetention.ts. They are derived logs, not user content, so
 * pruning them loses no data. Redaction is not decided here (logRedaction.ts owns it).
 *
 * - `.poutine/logs/<day>.log`: kept for 30 days.
 * - `.poutine/diagnostics/runtime-debug.jsonl`: rotated at 5 MB into `runtime-debug.1.jsonl`,
 *   which replaces the one older file kept; an export reads the newest 5 MB of the two. The
 *   numbers and file names are shared/contracts/runtime-debug-log/policy.json, which iOS mirrors.
 * - `.poutine/agent-runs.jsonl`: the newest 2,000 runs; the run history reads the same cap. The
 *   newest 200 keep everything; an older run is compacted to what revert and the history list need
 *   (its id, agent, trigger, times, status, error, models, files and commit): its prompt, final
 *   answer and tool calls go, so the log stays small however long the runs were.
 */
export const vaultDayLogDirectory = '.poutine/logs'
export const vaultDayLogMaxAgeDays = 30
export const runtimeDebugLogRelativePath = runtimeDebugLogPolicy.livePath
export const runtimeDebugLogPreviousRelativePath = runtimeDebugLogPolicy.previousPath
export const runtimeDebugLogMaxBytes = runtimeDebugLogPolicy.rotateAtBytes
export const runtimeDebugLogExportMaxBytes = runtimeDebugLogPolicy.exportMaxBytes
export const agentRunLogMaxRuns = 2_000
export const agentRunLogFullRuns = 200

const dayLogName = /^(\d{4})-(\d{2})-(\d{2})\.log$/u

/** The day logs in `.poutine/logs/` (`names`) older than the 30 days before `now` (local days). */
export function expiredVaultDayLogs(names: readonly string[], now = nowDate()): string[] {
  const oldest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - vaultDayLogMaxAgeDays)
  const cutoff = localDateKey(oldest)
  return names.filter((name) => dayLogName.test(name) && name.slice(0, 10) < cutoff)
}

/** A bounded read of a file: its newest part, and whether the file had more before it. */
export type FileTail = { content: string; truncated: boolean }

/**
 * The bytes a bounded read of a `size`-byte file takes, from `start` to the end: the whole file
 * within the bound, otherwise the newest `maxBytes` plus the one byte before them, which says
 * whether they start on a line.
 */
export function fileTailRange(size: number, maxBytes: number): { start: number; truncated: boolean } {
  return size <= maxBytes ? { start: 0, truncated: false } : { start: size - maxBytes - 1, truncated: true }
}

/** The text of the bytes {@link fileTailRange} took: a cut read starts after its first line break. */
export function fileTailText(bytes: Uint8Array, truncated: boolean): FileTail {
  const start = truncated ? bytes.indexOf(0x0a) + 1 : 0
  return { content: truncated && start === 0 ? '' : new TextDecoder().decode(bytes.subarray(start)), truncated }
}

/** One bounded read of a vault-relative file; null when the file does not exist. */
export type RuntimeDebugLogTailReader = (relativePath: string, maxBytes: number) => Promise<FileTail | null>

/**
 * The newest `maxBytes` of the runtime debug log as one JSONL text, oldest line first: the live
 * file's tail, then, when the live file was read whole, the rotated file's tail for the bytes left.
 */
export async function readRuntimeDebugLogTail(readTail: RuntimeDebugLogTailReader, maxBytes = runtimeDebugLogExportMaxBytes): Promise<string> {
  const live = await readTail(runtimeDebugLogRelativePath, maxBytes)
  const left = maxBytes - new TextEncoder().encode(live?.content ?? '').byteLength
  const previous = live?.truncated || left <= 0 ? null : await readTail(runtimeDebugLogPreviousRelativePath, left)
  return [previous?.content ?? '', live?.content ?? '']
    .filter((part) => part.length > 0)
    .map((part) => (part.endsWith('\n') ? part : `${part}\n`))
    .join('')
}

/**
 * Newest-first paths, oldest-first text, at most `maxBytes` (PV7). A file read in part ends
 * the walk: older files are outside the bound. A missing file is skipped.
 */
export async function concatenatedRotatedLogTail(
  pathsNewestFirst: readonly string[],
  readTail: (path: string, maxBytes: number) => Promise<FileTail | null>,
  maxBytes: number,
): Promise<string> {
  const parts: string[] = []
  let left = maxBytes
  for (const path of pathsNewestFirst) {
    if (left <= 0) break
    const tail = await readTail(path, left)
    if (!tail) continue
    if (!tail.content) {
      if (tail.truncated) break
      continue
    }
    parts.push(tail.content.endsWith('\n') ? tail.content : `${tail.content}\n`)
    left -= new TextEncoder().encode(tail.content).byteLength
    if (tail.truncated) break
  }
  return parts.reverse().join('')
}

/** Whether a runtime debug log of `byteSize` bytes is due for rotation before the next append. */
export function runtimeDebugLogNeedsRotation(byteSize: number): boolean {
  return byteSize >= runtimeDebugLogMaxBytes
}

/**
 * The run log kept to its newest {@link agentRunLogMaxRuns} lines, all but the newest
 * {@link agentRunLogFullRuns} compacted, or null when nothing changes (nothing to rewrite). A torn
 * or blank line counts as a line, goes with the oldest and is kept as it is.
 */
export function trimmedAgentRunLog(text: string): string | null {
  const lines = markdownTextLines(text).filter((line) => line.trim() !== '')
  const kept = lines.slice(-agentRunLogMaxRuns)
  const older = Math.max(0, kept.length - agentRunLogFullRuns)
  const next = [...kept.slice(0, older).map(compactedAgentRunLogLine), ...kept.slice(older)]
  if (next.length === lines.length && next.every((line, index) => line === lines[index])) return null
  return `${next.join('\n')}\n`
}

/** One run's line without its prompt, final answer and tool calls (the line itself when there is nothing to drop). */
function compactedAgentRunLogLine(line: string): string {
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    // best-effort: a log line that is not JSON is kept as text
    return line
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return line
  const { prompt, result, toolCalls, ...kept } = entry as Record<string, unknown>
  const empty = (prompt === undefined || prompt === '') && result === undefined && (!Array.isArray(toolCalls) || toolCalls.length === 0)
  return empty ? line : JSON.stringify({ ...kept, prompt: '', toolCalls: [] })
}
