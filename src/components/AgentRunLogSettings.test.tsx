import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentRunLogEntry } from '../domain/agentRunLog'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { AgentRunLogSettings } from './AgentRunLogSettings'
import { testPlatformApi } from '../test/testPlatformApi'
import { at } from '../test/at';

const run: AgentRunLogEntry = {
  runId: 'agentrun_0123456789abcdef',
  agentName: 'Poutine Agent',
  trigger: 'chat',
  prompt: 'Close the tasks I finished today.',
  startedAt: '2026-09-26T10:00:00.000Z',
  finishedAt: '2026-09-26T10:00:04.000Z',
  durationMs: 4_000,
  status: 'ok',
  models: ['anthropic/claude-sonnet-4-6'],
  toolCalls: [{ name: 'patch_object', input: '{"id":"task_a"}' }],
  files: [{ status: 'M', path: 'task/task_a.toml' }],
  commit: { revision: 'abcdef1234567890', shortRevision: 'abcdef1' },
}

function platform(overrides: Partial<PlatformApi> = {}) {
  const listeners = new Set<(event: { root: string; entry: AgentRunLogEntry }) => void>()
  const api = {
    agentRunLog: vi.fn(async () => [run]),
    onAgentRunLogged: (callback) => { listeners.add(callback); return () => listeners.delete(callback) },
    // A dry run answers what the revert would change; the revert answers what it did.
    agentRevertRun: vi.fn(async (_root: string, _revision: string, options?: { dryRun?: boolean }) => (options?.dryRun
      ? { ok: true as const, revision: '', runId: run.runId, files: ['note/note_c.md', 'task/task_a.toml'], author: 'Poutine Test Mac', undo: false, changes: [{ path: 'note/note_c.md', status: 'A' }, { path: 'task/task_a.toml', status: 'M' }] }
      : { ok: true as const, revision: 'r', runId: run.runId, files: ['note/note_c.md', 'task/task_a.toml'] })),
    confirmDestructive: vi.fn(async () => ({ confirmed: true })),
    ...overrides,
  } as PlatformApi
  initPlatformApi(api)
  return { api, emit: (event: { root: string; entry: AgentRunLogEntry }) => listeners.forEach((listener) => listener(event)) }
}

afterEach(() => {
  initPlatformApi(testPlatformApi({}))
})

describe('AgentRunLogSettings (A2)', () => {
  it('lists the vault\'s runs with prompt, model, duration, tool calls and files', async () => {
    const user = userEvent.setup()
    const { api } = platform()
    render(<AgentRunLogSettings vaultPath="/vault" />)
    expect(await screen.findByText('Close the tasks I finished today.')).toBeInTheDocument()
    expect(api.agentRunLog).toHaveBeenCalledWith('/vault')
    expect(screen.getByText(/anthropic\/claude-sonnet-4-6/)).toBeInTheDocument()
    expect(screen.getByText(/4\.0 s/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show details' }))
    expect(screen.getByText('patch_object {"id":"task_a"}')).toBeInTheDocument()
    expect(screen.getByText('M task/task_a.toml')).toBeInTheDocument()
  })

  it('reverts a run after a confirm that names every file, the counts, the deletion and the author (FR86)', async () => {
    const user = userEvent.setup()
    const { api } = platform()
    render(<AgentRunLogSettings vaultPath="/vault" />)
    await user.click(await screen.findByRole('button', { name: 'Revert this run' }))
    expect(api.agentRevertRun).toHaveBeenNthCalledWith(1, '/vault', 'abcdef1234567890', { dryRun: true })
    expect(api.confirmDestructive).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Revert this agent run?',
      message: expect.stringContaining('The agent run by Poutine Test Mac touched 2 files: 1 changed, 1 created, 0 deleted.'),
    }))
    const message = at(vi.mocked(api.confirmDestructive!).mock.calls, 0)[0].message
    expect(message).toContain('Back to how they were before the run: task/task_a.toml.')
    expect(message).toContain('Deleted (the run created them): note/note_c.md.')
    expect(api.agentRevertRun).toHaveBeenNthCalledWith(2, '/vault', 'abcdef1234567890')
    expect(await screen.findByText('Reverted: 2 files restored to before the run. Undo it from History (Undo this revert).')).toBeInTheDocument()
  })

  it('shows main\'s refusal of a run this device did not record, without asking (FR85)', async () => {
    const user = userEvent.setup()
    const reason = 'This device did not record that agent run, so it can\'t be reverted here. Only runs in this device\'s run log can be reverted.'
    const { api } = platform({ agentRevertRun: vi.fn(async () => ({ ok: false as const, code: 'not-recorded' as const, reason })) })
    render(<AgentRunLogSettings vaultPath="/vault" />)
    await user.click(await screen.findByRole('button', { name: 'Revert this run' }))
    expect(await screen.findByText(reason)).toBeInTheDocument()
    expect(api.confirmDestructive).not.toHaveBeenCalled()
    expect(api.agentRevertRun).toHaveBeenCalledTimes(1)
  })

  it('refreshes when main logs a run for this vault, and shows failures', async () => {
    const failed: AgentRunLogEntry = { ...run, runId: 'agentrun_ffffffffffffffff', trigger: 'schedule', agentName: 'Nightly cleanup', status: 'error', error: 'Model unreachable.', commit: undefined, files: [] }
    const agentRunLog = vi.fn(async () => [run])
    const { emit } = platform({ agentRunLog })
    render(<AgentRunLogSettings vaultPath="/vault" />)
    await screen.findByText('Close the tasks I finished today.')
    agentRunLog.mockResolvedValue([failed, run])
    emit({ root: '/other', entry: failed })
    emit({ root: '/vault', entry: failed })
    expect(await screen.findByText('Model unreachable.')).toBeInTheDocument()
    await waitFor(() => expect(agentRunLog).toHaveBeenCalledTimes(2))
    expect(screen.getByText('Failed')).toBeInTheDocument()
  })

  it('renders nothing without the desktop bridge or a vault', () => {
    initPlatformApi(testPlatformApi({}))
    const { container } = render(<AgentRunLogSettings vaultPath="/vault" />)
    expect(container).toBeEmptyDOMElement()
  })
})
