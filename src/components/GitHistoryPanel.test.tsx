import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readCssWithImports } from '../styles/testCssImports'
import { emitGitHistoryInvalidated } from '../app/gitHistoryInvalidation'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { GitHistoryPanel } from './GitHistoryPanel'
import { gitHistorySummaryLabel, useGitHistoryState, type GitHistoryState } from './gitHistoryPanelModel'
import { testPlatformApi } from '../test/testPlatformApi'

afterEach(() => {
  initPlatformApi(testPlatformApi({}))
})

function historyState(patch: Partial<GitHistoryState>): GitHistoryState {
  return {
    status: 'ready',
    entries: [],
    error: '',
    hasMore: false,
    stale: false,
    ...patch,
  }
}

describe('GitHistoryPanel', () => {
  it('shows a progress indicator instead of the empty message only while commit history is loading', () => {
    const { rerender } = render(<GitHistoryPanel state={historyState({ status: 'loading' })} />)

    expect(screen.getByRole('status', { name: /loading history/i })).toBeInTheDocument()
    expect(screen.queryByText('No committed history yet.')).toBeNull()

    rerender(<GitHistoryPanel state={historyState({})} />)
    expect(screen.queryByRole('status', { name: /loading history/i })).toBeNull()
    expect(screen.getByText('No committed history yet.')).toBeInTheDocument()
  })

  it('renders history actions inside the scrollable panel content', () => {
    render(<GitHistoryPanel state={historyState({})} actions={<button type="button">Refresh</button>} />)

    expect(screen.getByRole('button', { name: 'Refresh' }).closest('.git-history-toolbar')).not.toBeNull()
  })

  it('opens file history from changed file rows', async () => {
    const user = userEvent.setup()
    const onOpenFileHistory = vi.fn()
    const entry = {
      revision: 'abc123456789',
      shortRevision: 'abc1234',
      committedAt: '2026-05-24T12:00:00.000Z',
      author: 'Poutine',
      subject: 'save',
      changedFiles: [{ status: 'M', path: 'task/task_12345678.toml' }],
    }
    render(<GitHistoryPanel state={historyState({ entries: [entry] })} onOpenFileHistory={onOpenFileHistory} />)

    await user.click(screen.getByRole('button', { name: 'M task/task_12345678.toml' }))

    expect(onOpenFileHistory).toHaveBeenCalledWith(entry.changedFiles[0], entry)
  })

  it('renders every changed file for a commit instead of capping the list', () => {
    const entry = {
      revision: 'abc123456789',
      shortRevision: 'abc1234',
      committedAt: '2026-05-24T12:00:00.000Z',
      author: 'Poutine',
      subject: 'save',
      changedFiles: Array.from({ length: 10 }, (_, index) => ({ status: 'M', path: `task/task_${index}.toml` })),
    }

    render(<GitHistoryPanel state={historyState({ entries: [entry] })} />)

    expect(screen.getAllByText(/^M task\/task_\d+\.toml$/)).toHaveLength(10)
    expect(screen.queryByText(/more files/i)).not.toBeInTheDocument()
  })

  it('loads older commits through the page action', async () => {
    const user = userEvent.setup()
    const onLoadOlder = vi.fn()
    const entries = Array.from({ length: 100 }, (_, index) => ({
      revision: `revision-${index}`,
      shortRevision: `rev${index}`,
      committedAt: '2026-05-24T12:00:00.000Z',
      author: 'Poutine',
      subject: `commit ${index}`,
      changedFiles: [],
    }))

    render(<GitHistoryPanel state={historyState({ entries, hasMore: true, nextCursor: 'revision-99' })} onLoadOlder={onLoadOlder} />)

    expect(screen.getByText('commit 0')).toBeInTheDocument()
    const loadMore = screen.getByRole('button', { name: /load older commits/i })
    await user.click(loadMore)
    expect(onLoadOlder).toHaveBeenCalledTimes(1)
  })

  it('renders the stale history marker', () => {
    render(<GitHistoryPanel state={historyState({ stale: true })} />)

    expect(screen.getByText('New history may be available')).toBeInTheDocument()
  })

  it('uses status text that distinguishes partial and complete history', () => {
    expect(gitHistorySummaryLabel(historyState({ status: 'loading' }))).toBe('Loading history…')
    expect(gitHistorySummaryLabel(historyState({ status: 'error', error: 'nope' }))).toBe('History refresh failed')
    expect(gitHistorySummaryLabel(historyState({ entries: [] }))).toBe('No committed history yet.')
    expect(gitHistorySummaryLabel(historyState({ entries: [{ revision: 'r1', shortRevision: 'r1', committedAt: '', author: '', subject: '', changedFiles: [] }], hasMore: true }))).toBe('Showing latest 1 commit')
    expect(gitHistorySummaryLabel(historyState({ entries: [{ revision: 'r1', shortRevision: 'r1', committedAt: '', author: '', subject: '', changedFiles: [] }] }))).toBe('All 1 commit loaded')
  })

  it('marks loaded history stale for scoped git-producing vault events and clears stale on refresh', async () => {
    let onVaultChanged: Parameters<Required<PlatformApi>['onVaultChanged']>[0] | undefined
    const gitHistory = vi.fn(async () => ({
      ok: true as const,
      entries: [{ revision: 'r1', shortRevision: 'r1', committedAt: '', author: '', subject: '', changedFiles: [] }],
      hasMore: false,
    }))
    initPlatformApi(testPlatformApi({
      gitHistory,
      onVaultChanged: (callback) => {
        onVaultChanged = callback
        return () => { onVaultChanged = undefined }
      },
    }))

    const { result } = renderHook(() => useGitHistoryState('/vault'))
    await waitFor(() => expect(result.current.state.status).toBe('ready'))

    act(() => {
      onVaultChanged?.('/vault', { root: '/vault', relativePath: 'task/task.toml', event: 'change', source: 'sync' })
    })
    expect(result.current.state.stale).toBe(true)

    await act(async () => {
      await result.current.loadHistory()
    })
    expect(result.current.state.stale).toBe(false)
  })

  it('marks loaded history stale after the renderer git history invalidation event', async () => {
    initPlatformApi(testPlatformApi({
      gitHistory: vi.fn(async () => ({ ok: true as const, entries: [], hasMore: false })),
    }))

    const { result } = renderHook(() => useGitHistoryState('/vault'))
    await waitFor(() => expect(result.current.state.status).toBe('ready'))

    act(() => {
      emitGitHistoryInvalidated('/vault', 'git')
    })

    expect(result.current.state.stale).toBe(true)
  })

  it('keeps stale events scoped to the active history vault and source', async () => {
    let onVaultChanged: Parameters<Required<PlatformApi>['onVaultChanged']>[0] | undefined
    initPlatformApi(testPlatformApi({
      gitHistory: vi.fn(async () => ({ ok: true as const, entries: [], hasMore: false })),
      onVaultChanged: (callback) => {
        onVaultChanged = callback
        return () => undefined
      },
    }))

    const { result } = renderHook(() => useGitHistoryState('/vault'))
    await waitFor(() => expect(result.current.state.status).toBe('ready'))

    act(() => {
      onVaultChanged?.('/other', { root: '/other', relativePath: 'task/task.toml', event: 'change', source: 'sync' })
      onVaultChanged?.('/vault', { root: '/vault', relativePath: 'task/task.toml', event: 'change', source: 'local-ui' })
    })

    expect(result.current.state.stale).toBe(false)
  })

  it('keeps history content inside the shared tool-panel inset and history cards unboxed', () => {
    const css = readCssWithImports(resolve(__dirname, '../styles/jobs-history.css'))
    const allCss = [
      css,
      readCssWithImports(resolve(__dirname, '../styles/eval.css')),
    ].join('\n')

    expect(css).not.toContain('.panel-body-history')
    expect(css).not.toMatch(/\.panel-body-history\s*{[^}]*padding-bottom:\s*0/s)
    expect(css).not.toMatch(/\.panel-body-history\s*{[^}]*scroll-padding-bottom:\s*0/s)
    expect(css).toMatch(/\.git-history-toolbar\s*{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*flex-end;/s)
    expect(css).toMatch(/\.panel-tool-content-history\s*{[^}]*overflow:\s*visible;[^}]*padding:\s*0 var\(--space-0-5\);/s)
    const historyContentRules = Array.from(allCss.matchAll(/\.panel-tool-content-history\s*{[^}]*}/gs)).map((match) => match[0])
    expect(historyContentRules).toHaveLength(1)
    expect(historyContentRules[0]).toContain('padding: 0 var(--space-0-5);')
    expect(css).toMatch(/\.git-history-card\s*{[^}]*border:\s*0;/s)
    expect(css).not.toContain('--history-panel-header-clearance')
  })
})

describe('GitHistoryPanel — agent runs (A2)', () => {
  const agentEntry = {
    revision: 'feed1234567890',
    shortRevision: 'feed123',
    committedAt: '2026-09-26T05:00:00.000Z',
    author: 'Poutine Mac',
    subject: 'agent: Nightly cleanup · run agentrun_0123456789abcdef · schedule',
    changedFiles: [{ status: 'M', path: 'task/task_a.toml' }],
  }
  const saveEntry = { ...agentEntry, revision: 'beef1234567890', shortRevision: 'beef123', subject: 'save: macos Mac device_1 2026-09-26T04:00:00.000Z' }

  it('offers "Revert this run" on agent-run commits only, labelled with agent and trigger', () => {
    render(<GitHistoryPanel state={historyState({ entries: [agentEntry, saveEntry] })} agentRunVaultPath="/vault" />)
    expect(screen.getAllByRole('button', { name: 'Revert this run' })).toHaveLength(1)
    expect(screen.getByText('Agent run · Nightly cleanup · scheduled')).toBeInTheDocument()
  })

  it('offers "Undo this revert" on a revert commit and keeps the run button (FR86)', () => {
    const revertEntry = { ...agentEntry, revision: 'cafe1234567890', shortRevision: 'cafe123', subject: 'revert: agent run agentrun_0123456789abcdef' }
    render(<GitHistoryPanel state={historyState({ entries: [revertEntry, agentEntry] })} agentRunVaultPath="/vault" />)
    expect(screen.getByText('Revert of an agent run')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo this revert' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Revert this run' })).toHaveLength(1)
  })

  it('shows no revert button without a vault path', () => {
    render(<GitHistoryPanel state={historyState({ entries: [agentEntry] })} />)
    expect(screen.queryByRole('button', { name: 'Revert this run' })).toBeNull()
    expect(screen.getByText('Agent run · Nightly cleanup · scheduled')).toBeInTheDocument()
  })
})

