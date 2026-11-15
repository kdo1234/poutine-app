import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { testPlatformApi } from '../test/testPlatformApi'
import { AgentRunRevertAction } from './AgentRunRevertAction'

const conflict = 'Not reverted: a file this run changed was edited afterwards (task/task_a.toml). Nothing was changed.'

function platform(overrides: Partial<PlatformApi> = {}) {
  const api = {
    agentRevertRun: vi.fn(async (_root: string, _revision: string, options?: { dryRun?: boolean }) => (options?.dryRun
      ? { ok: true as const, revision: '', runId: 'agentrun_0123456789abcdef', files: ['task/task_a.toml'], author: 'Poutine Test Mac', undo: false, changes: [{ path: 'task/task_a.toml', status: 'M' }] }
      : { ok: true as const, revision: 'r', runId: 'agentrun_0123456789abcdef', files: ['task/task_a.toml'] })),
    confirmDestructive: vi.fn(async () => ({ confirmed: true })),
    ...overrides,
  } as PlatformApi
  initPlatformApi(api)
  return api
}

afterEach(() => {
  initPlatformApi(testPlatformApi({}))
})

describe('AgentRunRevertAction', () => {
  it('shows a conflict and does not confirm when the dry run refuses', async () => {
    const user = userEvent.setup()
    const api = platform({ agentRevertRun: vi.fn(async () => ({ ok: false as const, code: 'conflict' as const, reason: conflict })) })
    render(<AgentRunRevertAction vaultPath="/vault" revision="feed1234567890" />)
    await user.click(screen.getByRole('button', { name: 'Revert this run' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not reverted')
    expect(api.confirmDestructive).not.toHaveBeenCalled()
    expect(api.agentRevertRun).toHaveBeenCalledTimes(1)
  })

  it('undoes a revert and tells the panel when it lands', async () => {
    const user = userEvent.setup()
    const onReverted = vi.fn()
    const api = platform({
      agentRevertRun: vi.fn(async (_root: string, _revision: string, options?: { dryRun?: boolean }) => (options?.dryRun
        ? { ok: true as const, revision: '', runId: 'agentrun_0123456789abcdef', files: ['task/task_a.toml'], undo: true, changes: [{ path: 'task/task_a.toml', status: 'M' }] }
        : { ok: true as const, revision: 'r', runId: 'agentrun_0123456789abcdef', files: ['task/task_a.toml'], undo: true })),
    })
    render(<AgentRunRevertAction vaultPath="/vault" revision="cafe1234567890" undo onReverted={onReverted} />)
    await user.click(screen.getByRole('button', { name: 'Undo this revert' }))
    expect(api.agentRevertRun).toHaveBeenNthCalledWith(1, '/vault', 'cafe1234567890', { dryRun: true })
    expect(await screen.findByRole('status')).toHaveTextContent('Revert undone: 1 file back as the run left them.')
    expect(onReverted).toHaveBeenCalledTimes(1)
  })

  it('shows nothing when the confirm is cancelled', async () => {
    const user = userEvent.setup()
    const onReverted = vi.fn()
    const api = platform({ confirmDestructive: vi.fn(async () => ({ confirmed: false })) })
    render(<AgentRunRevertAction vaultPath="/vault" revision="feed1234567890" onReverted={onReverted} />)
    await user.click(screen.getByRole('button', { name: 'Revert this run' }))
    expect(api.confirmDestructive).toHaveBeenCalled()
    expect(api.agentRevertRun).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(onReverted).not.toHaveBeenCalled()
  })
})
