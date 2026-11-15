import { recordWithDefaults } from '../domain/newRecord'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const diagnostics = vi.hoisted(() => ({ recordRuntimeDiagnostic: vi.fn() }))
vi.mock(import('../services/runtimeDiagnostics'), async (importOriginal) => ({
  ...(await importOriginal()),
  recordRuntimeDiagnostic: diagnostics.recordRuntimeDiagnostic,
}))

import type { PersonRecord } from '../domain/types'
import { useReferenceHelpers } from '../app/useReferenceHelpers'
import { type PoutineIndex } from '../services/sqliteIndex'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from '../services/readModel/client/ops'
import { testReadModelView } from '../test/readModelTestClient'
import { WorkspaceErrorBoundary } from './WorkspaceErrorBoundary'

const stamp = '2026-09-28T00:00:00.000Z'
const riley: PersonRecord = recordWithDefaults('person', { id: 'person_riley001', firstName: 'Riley', lastName: 'Chen', createdAt: stamp, updatedAt: stamp, emails: ['riley@example.com'] })
const merged: PersonRecord = recordWithDefaults('person', { id: 'person_merged01', firstName: 'Riley', lastName: 'C', createdAt: stamp, updatedAt: stamp })

async function indexWith(people: PersonRecord[]) {
  const index = await createSqliteIndex(null)
  index.indexWorkspace([], [], people, '/vault')
  return index
}

/** An index whose database was closed under the UI (the Wave 7 failure): every read throws. */
async function failedIndex() {
  const index = await indexWith([riley])
  index.db.close()
  return index
}

/** A read-model read of the index through the operation registry; a failed read throws its error. */
function readOrThrow<N extends ReadModelOpName>(index: PoutineIndex, op: N, args: ReadModelOpArgs<N>): ReadModelOpResult<N> | undefined {
  const answer = testReadModelView(index).state(op, args)
  if (answer.status === 'error') throw answer.error
  return answer.data
}

/** A panel whose render-time read throws when the read model fails. */
function PersonReferrerCount({ index }: { index: PoutineIndex }) {
  return <p>Referrers: {readOrThrow(index, 'objectReferrers', { ids: [riley.id] })?.length}</p>
}

beforeEach(() => {
  diagnostics.recordRuntimeDiagnostic.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

// Wave 7 (iPhone): a read-model query that threw during render unmounted the whole
// React tree (blank app, #root empty).
describe('WorkspaceErrorBoundary', () => {
  it('a panel whose index read throws shows Reload index while the rest of the app stays mounted, and Reload index recovers it', async () => {
    const broken = await failedIndex()
    const healthy = await indexWith([riley])
    const swap: { current: () => void } = { current: () => undefined }
    const onReloadIndex = vi.fn(async () => { swap.current() })
    function Workspace() {
      const [index, setIndex] = useState<PoutineIndex>(broken)
      useEffect(() => {
        swap.current = () => setIndex(healthy)
      })
      return (
        <>
          <nav>Sidebar</nav>
          <WorkspaceErrorBoundary region="workspace-panels" onReloadIndex={onReloadIndex}>
            <PersonReferrerCount index={index} />
          </WorkspaceErrorBoundary>
        </>
      )
    }

    render(<Workspace />)

    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong')
    expect(screen.getByRole('alert')).toHaveTextContent('database is not open')
    expect(screen.getByText('Sidebar')).toBeInTheDocument()
    expect(diagnostics.recordRuntimeDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      event: 'workspace_render_error',
      details: expect.objectContaining({ region: 'workspace-panels', message: 'database is not open' }),
    }))

    await userEvent.click(screen.getByRole('button', { name: 'Reload index' }))

    expect(onReloadIndex).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.getByText('Referrers: 0')).toBeInTheDocument())
    expect(screen.queryByRole('alert')).toBeNull()
    healthy.db.close()
  })

  it('a throwing panel shows the runtime-error notice and Retry, and leaves the rest of the tree mounted', async () => {
    const gate = { fail: true }
    function Boom() {
      if (gate.fail) throw new Error('panel exploded raw')
      return <p>Panel recovered</p>
    }
    render(
      <>
        <nav>Sidebar</nav>
        <button type="button">Other tab</button>
        <WorkspaceErrorBoundary variant="panel" region="note:1">
          <Boom />
        </WorkspaceErrorBoundary>
      </>,
    )
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Something went wrong. Poutine saved the details in its diagnostics log.')
    expect(alert).not.toHaveTextContent('panel exploded raw')
    expect(screen.queryByRole('button', { name: 'Reload index' })).toBeNull()
    expect(screen.getByText('Sidebar')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Other tab' })).toBeEnabled()
    expect(diagnostics.recordRuntimeDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      event: 'workspace_render_error',
      details: expect.objectContaining({ region: 'note:1', message: 'panel exploded raw' }),
    }))

    gate.fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(screen.getByText('Panel recovered')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('person labels computed in render answer from the open person or not at all, instead of throwing (READ-5)', async () => {
    const broken = await failedIndex()

    const { result } = renderHook(() => useReferenceHelpers({
      personRecords: [riley, { ...riley, id: 'person_rae00001', firstName: 'Rae', emails: ['rae@example.com'], mergedIds: [merged.id] }],
      projectRecords: [],
      currentUserId: '',
      readModelView: testReadModelView(broken),
    }))

    // A loaded person still labels itself (single-object, by id).
    expect(result.current.personReferenceLabel(riley.id)).toBe('Riley Chen')
    // A merged-away id is never followed by scanning the loaded records: unknown until the index answers.
    expect(result.current.personReferenceLabel(merged.id)).not.toBe('Rae Chen')
    expect(result.current.personCurrentId(merged.id)).not.toBe('person_rae00001')
  })
})
