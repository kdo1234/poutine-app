import { describe, expect, it } from 'vitest'
import tailCasesFile from '../../shared/contracts/runtime-debug-log/tail-cases.json' with { type: 'json' }
import {
  agentRunLogFullRuns,
  agentRunLogMaxRuns,
  expiredVaultDayLogs,
  type FileTail,
  concatenatedRotatedLogTail,
  fileTailRange,
  fileTailText,
  readRuntimeDebugLogTail,
  runtimeDebugLogExportMaxBytes,
  runtimeDebugLogMaxBytes,
  runtimeDebugLogNeedsRotation,
  runtimeDebugLogPreviousRelativePath,
  runtimeDebugLogRelativePath,
  trimmedAgentRunLog,
  vaultDayLogMaxAgeDays,
} from './vaultLogRetention'
import { at } from '../test/at';

describe('vault log retention policy (PV7)', () => {
  it('pins the numbers docs/technical-guide.md lists', () => {
    expect([vaultDayLogMaxAgeDays, runtimeDebugLogMaxBytes, agentRunLogMaxRuns, agentRunLogFullRuns]).toEqual([30, 5 * 1024 * 1024, 2000, 200])
  })

  it('expires day logs older than 30 local days and nothing else', () => {
    const now = new Date(2026, 9, 24, 9, 0)
    expect(expiredVaultDayLogs(['2026-09-23.log', '2026-09-24.log', '2026-10-24.log', '2025-01-01.log', 'notes.txt', '2026-09-01.log.bak'], now))
      .toEqual(['2026-09-23.log', '2025-01-01.log'])
  })

  it('rotates the runtime debug log at 5 MB', () => {
    expect(runtimeDebugLogNeedsRotation(runtimeDebugLogMaxBytes - 1)).toBe(false)
    expect(runtimeDebugLogNeedsRotation(runtimeDebugLogMaxBytes)).toBe(true)
  })

  it('keeps the newest 2,000 runs and rewrites nothing within the cap', () => {
    const runs = (count: number) => Array.from({ length: count }, (_, index) => `{"runId":"run_${index}"}`).join('\n') + '\n'
    expect(trimmedAgentRunLog(runs(agentRunLogMaxRuns))).toBeNull()
    const trimmed = trimmedAgentRunLog(runs(agentRunLogMaxRuns + 3))?.split('\n').filter(Boolean)
    expect(trimmed).toHaveLength(agentRunLogMaxRuns)
    expect(trimmed?.[0]).toBe('{"runId":"run_3"}')
    expect(trimmed?.at(-1)).toBe(`{"runId":"run_${agentRunLogMaxRuns + 2}"}`)
  })

  it('compacts every run but the newest 200 to what revert and the history need, and rewrites nothing once compact', () => {
    const run = (index: number) => JSON.stringify({
      runId: `run_${index}`, agentName: 'Helper', trigger: 'chat', prompt: `tidy ${index}`, startedAt: 's', finishedAt: 'f', durationMs: 1, status: 'ok',
      result: 'done', models: ['anthropic/claude'], toolCalls: [{ name: 'patch_object', input: '{}' }], files: [{ status: 'M', path: 'task/t.toml' }],
      commit: { revision: `rev${index}`, shortRevision: 'rev' },
    })
    const text = `${Array.from({ length: agentRunLogFullRuns + 2 }, (_, index) => run(index)).join('\n')}\n{torn\n`
    const trimmed = trimmedAgentRunLog(text)?.split('\n').filter(Boolean) ?? []
    expect(trimmed).toHaveLength(agentRunLogFullRuns + 3)
    expect(JSON.parse(at(trimmed, 0))).toEqual({
      runId: 'run_0', agentName: 'Helper', trigger: 'chat', prompt: '', startedAt: 's', finishedAt: 'f', durationMs: 1, status: 'ok',
      models: ['anthropic/claude'], toolCalls: [], files: [{ status: 'M', path: 'task/t.toml' }], commit: { revision: 'rev0', shortRevision: 'rev' },
    })
    expect(JSON.parse(at(trimmed, 3))).toMatchObject({ runId: 'run_3', prompt: 'tidy 3', result: 'done' })
    expect(trimmed.at(-1)).toBe('{torn')
    expect(trimmedAgentRunLog(`${trimmed.join('\n')}\n`)).toBeNull()
  })
})

describe('a bounded read (shared/contracts/runtime-debug-log)', () => {
  it('takes its numbers and file names from the shared contract iOS checks too', () => {
    expect([runtimeDebugLogRelativePath, runtimeDebugLogPreviousRelativePath, runtimeDebugLogMaxBytes, runtimeDebugLogExportMaxBytes])
      .toEqual(['.poutine/diagnostics/runtime-debug.jsonl', '.poutine/diagnostics/runtime-debug.1.jsonl', 5 * 1024 * 1024, 5 * 1024 * 1024])
  })

  it.each(tailCasesFile.tailCases)('$name', ({ text, maxBytes, content, truncated }) => {
    const bytes = new TextEncoder().encode(text)
    const range = fileTailRange(bytes.byteLength, maxBytes)
    expect(fileTailText(bytes.subarray(range.start), range.truncated)).toEqual({ content, truncated })
  })
})

/** A vault of in-memory files read through the same bounded-read rule, recording each read. */
function tailReader(files: Record<string, string>) {
  const reads: Array<[string, number]> = []
  const read = async (relativePath: string, maxBytes: number): Promise<FileTail | null> => {
    reads.push([relativePath, maxBytes])
    const text = files[relativePath]
    if (text === undefined) return null
    const bytes = new TextEncoder().encode(text)
    const range = fileTailRange(bytes.byteLength, maxBytes)
    return fileTailText(bytes.subarray(range.start), range.truncated)
  }
  return { read, reads }
}

describe('an export reads the newest part of the runtime log', () => {
  const live = runtimeDebugLogRelativePath
  const previous = runtimeDebugLogPreviousRelativePath

  it('reads the live file, then the rotated one for the bytes left, oldest line first', async () => {
    const { read, reads } = tailReader({ [previous]: '{"n":1}\n{"n":2}\n', [live]: '{"n":3}\n' })
    await expect(readRuntimeDebugLogTail(read, 20)).resolves.toBe('{"n":2}\n{"n":3}\n')
    expect(reads).toEqual([[live, 20], [previous, 12]])
  })

  it('never reads more than the bound from a log larger than it, and skips the rotated file then', async () => {
    const lines = Array.from({ length: 2000 }, (_, n) => `{"n":${n}}`)
    const { read, reads } = tailReader({ [previous]: '{"old":true}\n', [live]: `${lines.join('\n')}\n` })
    const tail = await readRuntimeDebugLogTail(read, 1024)
    expect(new TextEncoder().encode(tail).byteLength).toBeLessThanOrEqual(1024)
    expect(tail.endsWith('{"n":1999}\n')).toBe(true)
    expect(tail.startsWith('{"n":')).toBe(true)
    expect(reads).toEqual([[live, 1024]])
  })

  it('reads a missing file as empty and keeps a torn rotated line off the next one', async () => {
    await expect(readRuntimeDebugLogTail(tailReader({}).read, 64)).resolves.toBe('')
    await expect(readRuntimeDebugLogTail(tailReader({ [previous]: '{"n":1}' }).read, 64)).resolves.toBe('{"n":1}\n')
    await expect(readRuntimeDebugLogTail(tailReader({ [previous]: '{"n":1}', [live]: '{"n":2}\n' }).read, 64)).resolves.toBe('{"n":1}\n{"n":2}\n')
  })
})

describe('a size-rotated log tail stays inside its byte bound', () => {
  it('reads newest first, returns oldest first, and stops when a file was cut', async () => {
    const files = { 'main.log': 'new\n', 'main.1.log': 'mid\n', 'main.2.log': 'old\n' }
    const { read, reads } = tailReader(files)
    await expect(concatenatedRotatedLogTail(['main.log', 'main.1.log', 'main.2.log'], read, 100)).resolves.toBe('old\nmid\nnew\n')
    expect(reads.map(([path]) => path)).toEqual(['main.log', 'main.1.log', 'main.2.log'])

    const current = `${'x'.repeat(30)}\nhello-line\n`
    const { read: readCut, reads: cutReads } = tailReader({ 'main.log': current, 'main.1.log': 'older\n' })
    await expect(concatenatedRotatedLogTail(['main.log', 'main.1.log'], readCut, 15)).resolves.toBe('hello-line\n')
    expect(cutReads).toEqual([['main.log', 15]])
  })
})
