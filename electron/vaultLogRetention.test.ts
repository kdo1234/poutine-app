import { mkdir, readFile, readdir, stat, writeFile, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { agentRunLogMaxRuns, runtimeDebugLogMaxBytes } from '../src/domain/vaultLogRetention'
import { useTempDirs } from '../src/test/tempDirs'
import { appendAgentRunLog } from './agentRunServices'
import { createDailyDayLogPruner, pruneVaultDayLogs, rotateRuntimeDebugLog, trimAgentRunLog } from './vaultLogRetention'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const tempDirs = useTempDirs('poutine-')

async function vaultWith(files: Record<string, string>) {
  const root = tempDirs.make('poutine-log-retention-')
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return root
}

describe('vault log retention (PV7)', () => {
  it('deletes only day logs older than 30 days', async () => {
    const root = await vaultWith({ '.poutine/logs/2026-09-01.log': 'old\n', '.poutine/logs/2026-10-20.log': 'new\n', '.poutine/logs/keep.txt': 'x' })
    await expect(pruneVaultDayLogs(root, new Date(2026, 9, 24))).resolves.toEqual(['2026-09-01.log'])
    await expect(readdir(join(root, '.poutine/logs')).then((names) => names.sort())).resolves.toEqual(['2026-10-20.log', 'keep.txt'])
    await expect(pruneVaultDayLogs(await vaultWith({}))).resolves.toEqual([])
  })

  it('rotates the runtime debug log at 5 MB into the one older file', async () => {
    const root = await vaultWith({ '.poutine/diagnostics/runtime-debug.jsonl': '', '.poutine/diagnostics/runtime-debug.1.jsonl': 'oldest\n' })
    await expect(rotateRuntimeDebugLog(root)).resolves.toBe(false)
    await truncate(join(root, '.poutine/diagnostics/runtime-debug.jsonl'), runtimeDebugLogMaxBytes)
    await expect(rotateRuntimeDebugLog(root)).resolves.toBe(true)
    await expect(readdir(join(root, '.poutine/diagnostics'))).resolves.toEqual(['runtime-debug.1.jsonl'])
    await expect(readFile(join(root, '.poutine/diagnostics/runtime-debug.1.jsonl')).then((bytes) => bytes.length)).resolves.toBe(runtimeDebugLogMaxBytes)
  })

  it('keeps the run log to its newest 2,000 runs', async () => {
    const lines = Array.from({ length: agentRunLogMaxRuns + 1 }, (_, index) => `{"runId":"run_${index}"}`)
    const root = await vaultWith({ '.poutine/agent-runs.jsonl': `${lines.join('\n')}\n` })
    await expect(trimAgentRunLog(root)).resolves.toBe(true)
    const kept = (await readFile(join(root, '.poutine/agent-runs.jsonl'), 'utf8')).trim().split('\n')
    expect(kept).toHaveLength(agentRunLogMaxRuns)
    expect(kept[0]).toBe('{"runId":"run_1"}')
    await expect(trimAgentRunLog(root)).resolves.toBe(false)
  })

  it('trims the run log as each run is appended, and keeps it owner-only', async () => {
    const lines = Array.from({ length: agentRunLogMaxRuns }, (_, index) => `{"runId":"run_${index}"}`)
    const root = await vaultWith({ '.poutine/agent-runs.jsonl': `${lines.join('\n')}\n` })
    await appendAgentRunLog(root, { runId: 'run_new', agentName: 'a', trigger: 'chat', prompt: '', startedAt: '', finishedAt: '', durationMs: 0, status: 'ok', models: [], toolCalls: [], files: [] })
    const kept = (await readFile(join(root, '.poutine/agent-runs.jsonl'), 'utf8')).trim().split('\n')
    expect(kept).toHaveLength(agentRunLogMaxRuns)
    expect([kept[0], JSON.parse(kept.at(-1) ?? '{}').runId]).toEqual(['{"runId":"run_1"}', 'run_new'])
    // The run log quotes prompts and answers: the trimmed copy stays owner-only like every append (S8a).
    if (process.platform !== 'win32') expect((await stat(join(root, '.poutine/agent-runs.jsonl'))).mode & 0o777).toBe(0o600)
  })

  it('prunes day logs once per vault per day', async () => {
    const prune = vi.fn(async () => undefined)
    let day = 'Fri Oct 23 2026'
    const daily = createDailyDayLogPruner(prune, () => day)
    await daily('/a')
    await daily('/a')
    await daily('/b')
    day = 'Sat Oct 24 2026'
    await daily('/a')
    expect(prune.mock.calls).toEqual([['/a'], ['/b'], ['/a']])
  })
})
