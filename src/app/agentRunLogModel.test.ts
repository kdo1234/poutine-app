// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { AgentRunLogEntry } from '../domain/agentRunLog'
import { agentRunHistoryLabel, agentRunRevertConfirm, agentRunRevertMessage, agentRunRevertUndoLabel, agentRunRowModel } from './agentRunLogModel'

const entry: AgentRunLogEntry = {
  runId: 'agentrun_0123456789abcdef',
  agentName: 'Nightly cleanup',
  trigger: 'schedule',
  routineId: 'routine_n',
  prompt: 'Archive every done task older than a week and summarize what changed.',
  startedAt: '2026-09-26T05:00:00.000Z',
  finishedAt: '2026-09-26T05:02:05.000Z',
  durationMs: 125_000,
  status: 'ok',
  models: ['ollama/qwen3:8b'],
  toolCalls: [{ name: 'list_objects', input: '{"kind":"task"}' }, { name: 'patch_object', input: '{"id":"task_a"}' }],
  files: [{ status: 'M', path: 'task/task_a.toml' }],
  commit: { revision: 'abcdef1234567890', shortRevision: 'abcdef1' },
}

describe('agent run log model (A2)', () => {
  it('builds a row: name, status + trigger pills, meta line, details and revert availability', () => {
    const row = agentRunRowModel(entry)
    expect(row.title).toBe('Nightly cleanup')
    expect(row.pills).toEqual(['Succeeded', 'Scheduled'])
    expect(row.meta).toContain('2 min 5 sec')
    expect(row.meta).toContain('ollama/qwen3:8b')
    expect(row.meta).toContain('commit abcdef1')
    expect(row.toolCallLines).toEqual(['list_objects {"kind":"task"}', 'patch_object {"id":"task_a"}'])
    expect(row.fileLines).toEqual(['M task/task_a.toml'])
    expect(row.revision).toBe('abcdef1234567890')
    expect(agentRunRowModel({ ...entry, commit: undefined, files: [] }).revision).toBeNull()
    expect(agentRunRowModel({ ...entry, status: 'error', error: 'Model unreachable.' })).toMatchObject({ pills: ['Failed', 'Scheduled'], error: 'Model unreachable.' })
    expect(agentRunRowModel({ ...entry, trigger: 'chat', status: 'aborted' }).pills).toEqual(['Stopped', 'Chat'])
  })

  it('labels agent-run commits in History (and only those)', () => {
    expect(agentRunHistoryLabel('agent: Nightly cleanup · run agentrun_01234567 · schedule')).toBe('Agent run · Nightly cleanup · scheduled')
    expect(agentRunHistoryLabel('agent: Poutine Agent · run agentrun_01234567 · chat')).toBe('Agent run · Poutine Agent · chat')
    expect(agentRunHistoryLabel('save: macos Mac device_1 2026-09-26T05:00:00.000Z')).toBeNull()
  })

  it('explains revert outcomes, and offers to undo a revert', () => {
    expect(agentRunRevertMessage({ ok: true, revision: 'r', runId: 'agentrun_x', files: ['a', 'b'] })).toEqual({ ok: true, message: 'Reverted: 2 files restored to before the run. Undo it from History (Undo this revert).' })
    expect(agentRunRevertMessage({ ok: true, revision: 'r', runId: 'agentrun_x', files: ['a'] }).message).toBe('Reverted: 1 file restored to before the run. Undo it from History (Undo this revert).')
    expect(agentRunRevertMessage({ ok: true, revision: 'r', runId: 'agentrun_x', files: ['a'], undo: true }).message).toBe('Revert undone: 1 file back as the run left them.')
    expect(agentRunRevertMessage({ ok: false, code: 'conflict', reason: 'Not reverted: a file this run changed was edited afterwards (task/a.toml). Nothing was changed.', conflicts: ['task/a.toml'] }))
      .toEqual({ ok: false, message: 'Not reverted: a file this run changed was edited afterwards (task/a.toml). Nothing was changed.' })
  })

  it('builds the revert and undo confirms from the dry run: author, counts, every file, deletions spelled out (FR86)', () => {
    const changes = [
      { path: 'note/a.md', status: 'M' }, { path: 'note/new.md', status: 'A' }, { path: 'note/gone.md', status: 'D' },
      ...Array.from({ length: 13 }, (_, index) => ({ path: `task/task_${index}.toml`, status: 'A' })),
    ]
    const revert = agentRunRevertConfirm({ ok: true, revision: '', runId: 'agentrun_x', files: changes.map((change) => change.path), author: 'Riley', changes })
    expect(revert.title).toBe('Revert this agent run?')
    expect(revert.confirmTitle).toBe('Revert')
    expect(revert.message.split('\n')).toEqual([
      'The agent run by Riley touched 16 files: 1 changed, 14 created, 1 deleted.',
      'Back to how they were before the run: note/a.md.',
      `Deleted (the run created them): note/new.md, ${Array.from({ length: 11 }, (_, index) => `task/task_${index}.toml`).join(', ')}, and 2 more.`,
      'Brought back (the run deleted them): note/gone.md.',
      'If you edited any of these since, nothing is changed. You can undo the revert from History.',
    ])
    const undo = agentRunRevertConfirm({ ok: true, revision: '', runId: 'agentrun_x', files: ['note/new.md'], undo: true, changes: [{ path: 'note/new.md', status: 'D' }] })
    expect(undo).toEqual({ title: 'Undo this revert?', confirmTitle: 'Undo revert', message: 'The revert touched 1 file: 0 changed, 0 created, 1 deleted.\nBrought back (the revert deleted them): note/new.md.\nIf you edited any of these since, nothing is changed.' })
  })

  it('labels a revert commit in History so it can be undone (and only those)', () => {
    expect(agentRunRevertUndoLabel('revert: agent run agentrun_01234567')).toBe('Revert of an agent run')
    expect(agentRunRevertUndoLabel('restore: agent run agentrun_01234567')).toBeNull()
    expect(agentRunRevertUndoLabel('agent: Poutine Agent · run agentrun_01234567 · chat')).toBeNull()
  })
})
