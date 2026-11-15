import { describe, expect, it, vi } from 'vitest'
import { parseAgentRunCommitSubject } from '../src/domain/agentRunCommit'
import { createAgentRunRecorder, type AgentRunLogEntry, type AgentRunRecorderDeps } from './agentRunRecorder'
import { at } from '../src/test/at';

function toolUse(name: string, input: Record<string, unknown>) {
  return JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } })
}

function result(text: string, isError = false) {
  return JSON.stringify({ type: 'result', is_error: isError, result: text })
}

function makeRecorder(overrides: Partial<AgentRunRecorderDeps> = {}) {
  let clock = 1_000
  const commits: Array<{ root: string; paths: string[]; bases: Array<string | null>; message: string }> = []
  const logged: Array<{ root: string; entry: AgentRunLogEntry }> = []
  const notified: AgentRunLogEntry[] = []
  const flushed: string[] = []
  const deps: AgentRunRecorderDeps = {
    now: () => clock,
    flushPending: async (root) => { flushed.push(root) },
    headRevision: async () => `head${flushed.length}000`,
    commitRun: async (root, claims, message) => {
      const paths = claims.map((claim) => claim.path)
      commits.push({ root, paths, bases: claims.map((claim) => claim.base), message })
      return { ok: true, revision: 'abc1234def5678', files: paths.map((path) => ({ status: 'M', path })) }
    },
    appendLog: async (root, entry) => { logged.push({ root, entry }) },
    notifyFailure: (root, entry) => { expect(root).toBe('/vault'); notified.push(entry) },
    finishGraceMs: 60_000,
    ...overrides,
  }
  const recorder = createAgentRunRecorder(deps)
  return { recorder, commits, logged, notified, flushed, tick: (ms: number) => { clock += ms } }
}

const chatRun = { runId: 'agentrun_0001', vaultRoot: '/vault', trigger: 'chat' as const, agentName: 'Poutine Agent', prompt: 'Tidy my tasks' }

describe('agent run recorder (A2)', () => {
  it('holds the run\'s claimed paths and commits them as ONE commit when the run finishes', async () => {
    const { recorder, commits, flushed } = makeRecorder()
    recorder.begin(chatRun)
    expect(await recorder.claim('agentrun_0001', ['task/task_a.toml'])).toEqual({ ok: true })
    expect(await recorder.claim('agentrun_0001', ['note/note_b.md', 'assets/attachments/attachment_c'])).toEqual({ ok: true })
    expect(flushed).toEqual(['/vault', '/vault'])
    expect(recorder.holds('/vault', 'task/task_a.toml')).toBe(true)
    expect(recorder.holds('/vault', 'assets/attachments/attachment_c/chart.png')).toBe(true)
    expect(recorder.holds('/vault', 'note/other.md')).toBe(false)
    expect(recorder.holds('/other-vault', 'task/task_a.toml')).toBe(false)
    recorder.exited('agentrun_0001', { code: 0 })
    const entry = await recorder.finish('agentrun_0001')
    expect(commits).toHaveLength(1)
    expect(at(commits, 0).paths).toEqual(['assets/attachments/attachment_c', 'note/note_b.md', 'task/task_a.toml'])
    // Each path's base is HEAD right after the flush that preceded its first claim.
    expect(at(commits, 0).bases).toEqual(['head2000', 'head2000', 'head1000'])
    expect(at(commits, 0).message).toContain('Poutine-Agent-Base: head1000 task/task_a.toml')
    expect(parseAgentRunCommitSubject(at(at(commits, 0).message.split('\n'), 0))).toEqual({ agentName: 'Poutine Agent', runId: 'agentrun_0001', trigger: 'chat' })
    expect(entry?.commit).toEqual({ revision: 'abc1234def5678', shortRevision: 'abc1234' })
    expect(recorder.holds('/vault', 'task/task_a.toml')).toBe(false)
    // finish is idempotent: the fallback timer or a second call never commits twice.
    await recorder.finish('agentrun_0001')
    expect(commits).toHaveLength(1)
  })

  it('records the blob each job tagged with the run left, per file and per file of a claimed folder, and nothing untagged (FR87)', async () => {
    const { recorder, commits } = makeRecorder()
    recorder.begin({ ...chatRun, origin: 7 })
    const queued = (path: string, blob: string | null | undefined, tag: string | null = 'agentrun_0001', origin: number | null = 7) =>
      recorder.queueWrote('/vault', path, origin, tag ?? undefined, () => blob)
    queued('task/task_a.toml', 'f0f0f0f0f0f0')
    await recorder.claim('agentrun_0001', ['task/task_a.toml', 'note/note_b.md', 'assets/attachments/attachment_c'])
    // The user's edit in the run's own window lands between the claim and the agent's write.
    queued('task/task_a.toml', 'eeeeeeeeeeee', null)
    queued('task/task_a.toml', 'a1b2c3d4e5f6')
    queued('note/note_b.md', null)
    queued('assets/attachments/attachment_c/chart.png', 'c1c2c3c4c5c6')
    queued('assets/attachments/attachment_c', undefined)
    // Untagged jobs, another run's tag, another window's job and an unclaimed file are not the agent's.
    queued('assets/attachments/attachment_c/chart.png', 'eeeeeeeeeeee', null)
    queued('assets/attachments/attachment_c/table.csv', 'dddddddddddd', 'agentrun_0002')
    queued('assets/attachments/attachment_c/table.csv', 'dddddddddddd', 'agentrun_0001', 8)
    queued('assets/attachments/attachment_c/table.csv', 'dddddddddddd', 'agentrun_0001', null)
    queued('note/unclaimed.md', 'dddddddddddd')
    queued('note/note_b.md', 'eeeeeeeeeeee', null)
    // The agent's later write to the same file is its last one.
    queued('task/task_a.toml', 'a2a2a2a2a2a2')
    recorder.exited('agentrun_0001', { code: 0 })
    await recorder.finish('agentrun_0001')
    const wrote = at(commits, 0).message.split('\n').filter((line) => line.startsWith('Poutine-Agent-Wrote:'))
    expect(wrote).toEqual([
      'Poutine-Agent-Wrote: c1c2c3c4c5c6 assets/attachments/attachment_c/chart.png',
      'Poutine-Agent-Wrote: none note/note_b.md',
      'Poutine-Agent-Wrote: a2a2a2a2a2a2 task/task_a.toml',
    ])
  })

  it('refuses claims outside the vault, for unknown runs, and after the run finished', async () => {
    const { recorder } = makeRecorder()
    recorder.begin(chatRun)
    await expect(recorder.claim('agentrun_0001', ['../escape.md'])).rejects.toThrow('Invalid vault path: ../escape.md')
    await expect(recorder.claim('agentrun_0001', ['/abs/path.md'])).rejects.toThrow('Invalid vault path')
    expect(await recorder.claim('agentrun_nope', ['task/a.toml'])).toEqual({ ok: false, reason: 'run-ended' })
    recorder.begin({ ...chatRun, runId: 'agentrun_novault', vaultRoot: undefined })
    await expect(recorder.claim('agentrun_novault', ['task/a.toml'])).rejects.toThrow('The agent run has no vault.')
    recorder.exited('agentrun_0001', { code: 0 })
    await recorder.finish('agentrun_0001')
    expect(await recorder.claim('agentrun_0001', ['task/a.toml'])).toEqual({ ok: false, reason: 'run-ended' })
  })

  it('logs prompt, tool calls, files changed, duration, model and outcome', async () => {
    const { recorder, logged, tick } = makeRecorder()
    recorder.begin(chatRun)
    recorder.line('agentrun_0001', toolUse('search_vault', { query: 'overdue' }))
    recorder.line('agentrun_0001', toolUse('patch_object', { id: 'task_a', patch: { status: 'done' } }))
    recorder.model('agentrun_0001', 'ollama/qwen3:8b')
    recorder.model('agentrun_0001', 'ollama/qwen3:8b')
    await recorder.claim('agentrun_0001', ['task/task_a.toml'])
    recorder.line('agentrun_0001', result('Marked 1 task done.'))
    tick(4_250)
    recorder.exited('agentrun_0001', { code: 0 })
    await recorder.finish('agentrun_0001')
    expect(logged).toHaveLength(1)
    expect(at(logged, 0).root).toBe('/vault')
    expect(at(logged, 0).entry).toMatchObject({
      runId: 'agentrun_0001',
      agentName: 'Poutine Agent',
      trigger: 'chat',
      prompt: 'Tidy my tasks',
      status: 'ok',
      durationMs: 4_250,
      models: ['ollama/qwen3:8b'],
      toolCalls: [
        { name: 'search_vault', input: '{"query":"overdue"}' },
        { name: 'patch_object', input: '{"id":"task_a","patch":{"status":"done"}}' },
      ],
      files: [{ status: 'M', path: 'task/task_a.toml' }],
      result: 'Marked 1 task done.',
    })
  })

  it('commits partial writes of a failed run and notifies when an unattended run fails', async () => {
    const { recorder, commits, logged, notified } = makeRecorder()
    recorder.begin({ ...chatRun, runId: 'agentrun_sched', trigger: 'schedule', routineId: 'routine_daily', agentName: 'Daily cleanup' })
    await recorder.claim('agentrun_sched', ['task/task_a.toml'])
    recorder.line('agentrun_sched', result('Model provider unreachable.', true))
    recorder.exited('agentrun_sched', { code: 1, error: 'exit 1' })
    await recorder.finish('agentrun_sched')
    expect(commits).toHaveLength(1)
    expect(at(commits, 0).message).toContain('Poutine-Agent-Schedule: routine_daily')
    expect(at(logged, 0).entry).toMatchObject({ status: 'error', error: 'Model provider unreachable.', trigger: 'schedule', routineId: 'routine_daily' })
    expect(notified).toHaveLength(1)
    expect(at(notified, 0).agentName).toBe('Daily cleanup')
  })

  it('does not notify for failed interactive runs, and marks aborted runs', async () => {
    const { recorder, logged, notified } = makeRecorder()
    recorder.begin(chatRun)
    recorder.aborted('agentrun_0001')
    recorder.exited('agentrun_0001', { code: null, error: 'The sandbox agent run was aborted.' })
    await recorder.finish('agentrun_0001')
    expect(at(logged, 0).entry).toMatchObject({ status: 'aborted' })
    expect(notified).toEqual([])
  })

  it('records a failed commit in the log instead of losing the run', async () => {
    const { recorder, logged } = makeRecorder({ commitRun: async () => ({ ok: false, reason: 'commit-failed' }) })
    recorder.begin(chatRun)
    await recorder.claim('agentrun_0001', ['task/task_a.toml'])
    recorder.exited('agentrun_0001', { code: 0 })
    await recorder.finish('agentrun_0001')
    expect(at(logged, 0).entry).toMatchObject({ commitError: 'commit-failed' })
    expect(at(logged, 0).entry.commit).toBeUndefined()
  })

  it('finishes on its own after the grace period when the window never reports back', async () => {
    vi.useFakeTimers()
    try {
      const { recorder, commits } = makeRecorder({ finishGraceMs: 5_000 })
      recorder.begin(chatRun)
      await recorder.claim('agentrun_0001', ['task/task_a.toml'])
      recorder.exited('agentrun_0001', { code: 0 })
      expect(commits).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(commits).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('writes no log entry for runs without a vault', async () => {
    const { recorder, logged, commits } = makeRecorder()
    recorder.begin({ ...chatRun, vaultRoot: undefined })
    recorder.exited('agentrun_0001', { code: 0 })
    expect(await recorder.finish('agentrun_0001')).toBeNull()
    expect(logged).toEqual([])
    expect(commits).toEqual([])
  })

  it('holds sync while it has claimed files, and past the hold timeout commits the run as-is and logs it', async () => {
    vi.useFakeTimers()
    try {
      const holds: Array<{ root: string; runIds: string[]; expiresAt: string[] }> = []
      const { recorder, commits, logged } = makeRecorder({
        maxHoldMs: 10_000,
        setHold: async (root, runs) => { holds.push({ root, runIds: runs.map((run) => run.runId), expiresAt: runs.map((run) => run.expiresAt) }) },
      })
      recorder.begin(chatRun)
      await recorder.claim('agentrun_0001', ['task/task_a.toml'])
      await recorder.claim('agentrun_0001', ['task/task_b.toml'])
      expect(holds).toEqual([{ root: '/vault', runIds: ['agentrun_0001'], expiresAt: [new Date(1_000 + 10_000).toISOString()] }])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(commits).toHaveLength(1)
      expect(holds.at(-1)).toEqual({ root: '/vault', runIds: [], expiresAt: [] })
      expect(at(logged, 0).entry).toMatchObject({ status: 'error', holdTimedOut: true })
      expect(at(logged, 0).entry.error).toMatch(/committed as it was/)
      expect(await recorder.claim('agentrun_0001', ['task/task_c.toml'])).toMatchObject({ ok: false })
    } finally {
      vi.useRealTimers()
    }
  })

  it('lists the runs a quit leaves unfinished, per vault, with their reason, until each is logged', async () => {
    const { recorder } = makeRecorder({ setHold: async () => undefined })
    recorder.begin(chatRun)
    recorder.begin({ ...chatRun, runId: 'agentrun_0002' })
    recorder.begin({ ...chatRun, runId: 'agentrun_novault', vaultRoot: undefined })
    await recorder.claim('agentrun_0001', ['task/task_a.toml'])
    recorder.aborted('agentrun_0001', 'app quit')
    const entries = recorder.unfinishedHolds().get('/vault') ?? []
    expect(entries.map(({ runId, abortReason }) => ({ runId, abortReason }))).toEqual([
      { runId: 'agentrun_0001', abortReason: 'app quit' },
      { runId: 'agentrun_0002', abortReason: undefined },
    ])
    // The run holding files keeps its expiry; the one that claimed nothing is listed expired.
    expect(at(entries, 0).expiresAt).not.toBe(new Date(1_000).toISOString())
    expect(at(entries, 1).expiresAt).toBe(new Date(1_000).toISOString())
    expect(recorder.unfinishedHolds().size).toBe(1)
    recorder.exited('agentrun_0001', { code: 0 })
    await recorder.finish('agentrun_0001')
    expect(recorder.unfinishedHolds().get('/vault')?.map((entry) => entry.runId)).toEqual(['agentrun_0002'])
  })

  it('a run whose child did not stop ends aborted with that reason, over the one its abort gave', async () => {
    const { recorder, logged } = makeRecorder()
    recorder.begin(chatRun)
    recorder.aborted('agentrun_0001', 'window closed')
    recorder.didNotStop('agentrun_0001', 'did not stop')
    recorder.exited('agentrun_0001', { code: null, error: 'killed' })
    await recorder.finish('agentrun_0001')
    expect(at(logged, 0).entry).toMatchObject({ status: 'aborted', error: 'did not stop' })
  })
})

