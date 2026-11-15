import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SchemaPanel } from './SchemaPanel'

const configuredReadModelStatusSnapshot = vi.fn()
const snapshotLookup = vi.fn()

vi.mock('../app/readModel/hooks', () => ({
  useLookup: (op: string, args: unknown) => snapshotLookup(op, args),
}))

vi.mock('../app/contexts/VaultSettingsContextHooks', () => ({
  useVaultSettings: () => ({ vaultPath: '/vault' }),
}))

vi.mock(import('../services/readModel'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    configuredReadModelStatusSnapshot: (...args: unknown[]) => configuredReadModelStatusSnapshot(...args),
  }
})

describe('SchemaPanel read-model status', () => {
  it('renders task read-model counts, counters, validation, and explain output', () => {
    snapshotLookup.mockReturnValue({ data: { stale: false }, status: 'success', error: undefined, isFetching: false, isPlaceholder: false })
    configuredReadModelStatusSnapshot.mockReturnValue({
      status: {
        vaultPath: '/vault',
        schemaVersion: 7,
        stale: false,
        ready: true,
        counters: {
          fallbackAttemptCount: 0,
          broadScanAttemptCount: 0,
          rebuildCount: 2,
          scopedReindexCount: 3,
        },
      },
      counts: {
        task: 4,
        task_assignees: 5,
        task_fts: 4,
        person: 2,
        transcript_participants: 3,
        paper_fts: 1,
        source_fts: 1,
        chats: 6,
      },
      validation: { ok: true, issues: [] },
      explain: {
        queryName: 'task.list',
        sql: 'SELECT ...',
        params: [],
        plan: ['SEARCH task USING INDEX idx_task_updatedAt'],
      },
    })

    render(<SchemaPanel />)

    const section = screen.getByRole('heading', { name: 'Read Model' }).closest('section') as HTMLElement
    expect(section).toBeInTheDocument()
    expect(within(section).getByText('schema 7 · Ready')).toBeInTheDocument()
    expect(within(section).getByText('task')).toBeInTheDocument()
    expect(within(section).getByText('task_assignees')).toBeInTheDocument()
    expect(within(section).getByText('task_fts')).toBeInTheDocument()
    expect(within(section).getByText('person')).toBeInTheDocument()
    expect(within(section).getByText('transcript_participants')).toBeInTheDocument()
    expect(within(section).getByText('paper_fts')).toBeInTheDocument()
    expect(within(section).getByText('source_fts')).toBeInTheDocument()
    expect(within(section).getByText('chats')).toBeInTheDocument()
    expect(within(section).getByText('Validation').closest('tr')).toHaveTextContent('OK · 0 issues')
    expect(within(section).getByText('Fallback attempts').closest('tr')).toHaveTextContent('0')
    expect(within(section).getByText('Broad scan attempts').closest('tr')).toHaveTextContent('0')
    expect(within(section).getByText('Rebuilds').closest('tr')).toHaveTextContent('2')
    expect(within(section).getByText('Scoped reindexes').closest('tr')).toHaveTextContent('3')
    expect(within(section).getByText('Explain').closest('tr')).toHaveTextContent('SEARCH task USING INDEX idx_task_updatedAt')
    expect(snapshotLookup).toHaveBeenCalledWith('statusSnapshot', {})
    expect(configuredReadModelStatusSnapshot).toHaveBeenCalledWith('/vault', { stale: false })
  })

  it('shows loading, not "Unavailable", while the snapshot has not answered', async () => {
    const actual = await vi.importActual<typeof import('../services/readModel')>('../services/readModel')
    configuredReadModelStatusSnapshot.mockImplementation(actual.configuredReadModelStatusSnapshot)
    snapshotLookup.mockReturnValue({ data: undefined, status: 'loading', error: undefined, isFetching: true, isPlaceholder: false })
    const { unmount } = render(<SchemaPanel />)
    const section = screen.getByRole('heading', { name: 'Read Model' }).closest('section') as HTMLElement
    expect(within(section).getByText(/· Loading$/u)).toBeInTheDocument()
    expect(within(section).queryByText(/Unavailable/u)).not.toBeInTheDocument()
    expect(within(section).queryByText('Validation')).not.toBeInTheDocument()
    unmount()

    snapshotLookup.mockReturnValue({ data: undefined, status: 'error', error: new Error('closed'), isFetching: false, isPlaceholder: false })
    render(<SchemaPanel />)
    const failed = screen.getByRole('heading', { name: 'Read Model' }).closest('section') as HTMLElement
    expect(within(failed).getByText(/· Unavailable$/u)).toBeInTheDocument()
    expect(within(failed).getByText('Validation').closest('tr')).toHaveTextContent('Error · 1 issues')
  })
})
