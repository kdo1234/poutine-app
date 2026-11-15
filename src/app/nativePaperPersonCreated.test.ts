// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { PersonRecord } from '../domain/types'
import { failedObjectMutationReport, okObjectMutationReport } from '../test/objectMutationReportFixtures'
import { handleNativePaperPersonCreateRequest, persistNativePaperPersonCreated } from './nativePaperPersonCreated'
import { shownAppError } from '../test/shownAppError'

const existing: PersonRecord = {
  id: 'person_alex_smith',
  firstName: 'Alex',
  lastName: 'Smith',
  favorite: true,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
}

describe('persistNativePaperPersonCreated', () => {
  it('never overwrites an existing person when the native editor reports a colliding id', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const result = await persistNativePaperPersonCreated({ saveObjectMutation, personById: new Map([[existing.id, existing]]) }, {
      paperId: 'paper_1', rowId: 'row_1', personId: existing.id, firstName: 'alex', lastName: 'smith',
    })
    expect(result).toEqual({ status: 'kept-existing' })
    expect(saveObjectMutation).not.toHaveBeenCalled()
  })

  it('creates a new person with a create-only save', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    await persistNativePaperPersonCreated({ saveObjectMutation, personById: new Map() }, {
      paperId: 'paper_1', rowId: 'row_1', personId: 'person_new', firstName: 'New', lastName: 'Person',
    })
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'person',
      createOnly: true,
      object: expect.objectContaining({ id: 'person_new', firstName: 'New', lastName: 'Person' }),
    }))
  })
})

// The paper editor writes the new person's id into its row only once the web layer
// acknowledges the save; a failed save rolls the row back with a visible error.
describe('handleNativePaperPersonCreateRequest', () => {
  const event = { paperId: 'paper_1', rowId: 'row_1', personId: 'person_new', firstName: 'New', lastName: 'Person' }
  const deps = (saveObjectMutation: Parameters<typeof persistNativePaperPersonCreated>[0]['saveObjectMutation']) => ({
    saveObjectMutation,
    personById: new Map<string, PersonRecord>(),
    markPersonCreated: vi.fn(async () => undefined),
    markPersonCreateFailed: vi.fn(async () => undefined),
    showAppError: vi.fn(),
  })

  it('acknowledges the person to the editor once it is saved', async () => {
    const d = deps(vi.fn(async () => okObjectMutationReport()))
    await handleNativePaperPersonCreateRequest(d, event)
    expect(d.markPersonCreated).toHaveBeenCalledWith({ paperId: 'paper_1', rowId: 'row_1', personId: 'person_new' })
    expect(d.markPersonCreateFailed).not.toHaveBeenCalled()
  })

  it('reports a failed save to the editor (no id in the row) and shows the error', async () => {
    const d = deps(vi.fn(async () => failedObjectMutationReport({ kind: 'person', objectId: 'person_new', source: 'orchestrator', message: 'disk full', path: 'person/person_new.toml' })))
    await handleNativePaperPersonCreateRequest(d, event)
    expect(d.markPersonCreated).not.toHaveBeenCalled()
    expect(d.markPersonCreateFailed).toHaveBeenCalledWith({ paperId: 'paper_1', rowId: 'row_1', personId: 'person_new', errorMessage: 'disk full' })
    expect(d.showAppError).toHaveBeenCalledWith(shownAppError({ path: 'person/person_new.toml', message: 'disk full' }))
  })

  it('reports a save that throws the same way', async () => {
    const d = deps(vi.fn(async () => { throw new Error('vault gone') }))
    await handleNativePaperPersonCreateRequest(d, event)
    expect(d.markPersonCreateFailed).toHaveBeenCalledWith(expect.objectContaining({ rowId: 'row_1', errorMessage: 'vault gone' }))
  })
})
