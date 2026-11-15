import { recordWithDefaults } from '../../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { testReadModelReader } from '../../test/readModelTestClient'
import { makePaperOrchestrators } from './paperOrchestrators'
import { makeCrud } from '../makeRecordActions'
import { paperEditorState } from '../../domain/objectEditorState'
import { failedObjectMutationReport, okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import type { PaperRecord } from '../../domain/types'
import type { SaveManyRequest } from '../objectMutationCoordinator'

// Layout -> Freeform on a new paper never
// reached the TOML, so the freeform editor's save guard failed forever.

const paper: PaperRecord = recordWithDefaults('paper', {
  id: 'paper_new',
  name: '',
  date: '2026-09-25',
  participants: [],
  layout: undefined,
  rows: [],
  createdAt: '2026-09-25T10:00:00.000Z',
  updatedAt: '2026-09-25T10:00:00.000Z',
})

const layoutDraft = (_key: string, field: string, fallback: unknown) => field === 'layout' ? 'freeform' : fallback

describe('a layout-only paper change', () => {
  it('marks the paper draft dirty', () => {
    const state = paperEditorState(paper, { paperRecords: [paper], draftField: layoutDraft as never })
    expect(state.dirty).toBe(true)
    const unchanged = paperEditorState(paper, { paperRecords: [paper], draftField: ((_k: string, _f: string, fallback: unknown) => fallback) as never })
    expect(unchanged.dirty).toBe(false)
  })

  function orchestrators(saveManyObjectMutations: ReturnType<typeof vi.fn>) {
    return makePaperOrchestrators({
      workspaceReady: true,
      paperRecords: [paper],
      readModel: testReadModelReader(null),
      objectIdTaken: () => false,
      loadObjects: vi.fn(async () => []),
      chatCreationContext: () => ({}),
      draftField: layoutDraft as never,
      patchDrafts: vi.fn(),
      saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
      saveManyObjectMutations: saveManyObjectMutations as never,
      showAppError: vi.fn(),
      editorStatesFor: () => ({ editorStates: { paper: vi.fn(() => ({ dirty: true, valid: true })) as never } }),
      openPaperPanel: vi.fn(),
    })
  }

  it('crud.save("paper") persists it and resolves once the TOML is written', async () => {
    let resolveSave: (value: ReturnType<typeof okObjectMutationReport>) => void = () => undefined
    const saveManyObjectMutations = vi.fn(() => new Promise((resolve) => { resolveSave = resolve }))
    const { paperSave } = orchestrators(saveManyObjectMutations)
    const crud = makeCrud({ paper: { save: paperSave } } as never, {} as never)

    let settled: unknown = 'pending'
    void Promise.resolve(crud.save('paper', paper)).then((value) => { settled = value })
    await vi.waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalledTimes(1))
    const request = (saveManyObjectMutations.mock.calls[0] as unknown as [SaveManyRequest])[0]
    expect(request.mutations[0]).toEqual(expect.objectContaining({ object: expect.objectContaining({ id: 'paper_new', layout: 'freeform' }) }))
    await Promise.resolve()
    expect(settled).toBe('pending')
    resolveSave(okObjectMutationReport())
    await vi.waitFor(() => expect(settled).toBe(true))
  })

  it('resolves false when the save fails', async () => {
    const saveManyObjectMutations = vi.fn(async () => failedObjectMutationReport({ message: 'disk full', kind: 'paper', objectId: 'paper_new', source: 'orchestrator' }))
    const { paperSave } = orchestrators(saveManyObjectMutations)
    await expect(Promise.resolve(paperSave(paper))).resolves.toBe(false)
  })
})
