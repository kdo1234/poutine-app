import { recordWithDefaults } from '../../domain/newRecord'
// @vitest-environment node
import { forgetOpenedDraft, openedDraftRecord } from '../openedDrafts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makePaperOrchestrators } from './paperOrchestrators'
import type { ObjectKind, PaperRecord, TaskRecord, WorkspaceObject } from '../../domain/types'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import type { SaveManyRequest } from '../objectMutationCoordinator'
import { testReadModelReader } from '../../test/readModelTestClient'
import { createSqliteIndex } from '../../test/nodeSqliteIndex'

/** A reader over a real read model holding `objects` (what a save resolves through). */
async function readerOf(objects: WorkspaceObject[]) {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  return testReadModelReader(index)
}
import { projectRecordFixture, failedReport } from '../../test/recordFixtures'
import { shownAppError } from '../../test/shownAppError'
import { at } from '../../test/at';

describe('makePaperOrchestrators', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T12:34:56.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens a new page as a draft: nothing is written and its panel opens', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const openPaperPanel = vi.fn()

    await makePaperOrchestrators({ ...baseContext(), saveObjectMutation, openPaperPanel }).paperCreateFromButton({ mode: 'same-group' })

    expect(saveObjectMutation).not.toHaveBeenCalled()
    const id = String(at(openPaperPanel.mock.calls, 0)[0])
    expect(id).toMatch(/^paper_260601_\d{6}_[a-z0-9]{4}$/)
    expect(openedDraftRecord('paper', id)).toMatchObject({ date: '2026-06-01', name: '', rows: [] })
    expect(openPaperPanel).toHaveBeenCalledWith(id, 'same-group')
    forgetOpenedDraft(id)
  })

  it('mints a new page id unused by an indexed page that is not loaded (asked through the client)', async () => {
    const firstOpen = vi.fn()
    await makePaperOrchestrators({ ...baseContext(), openPaperPanel: firstOpen }).paperCreateFromButton({ mode: 'same-group' })
    const takenId = String(at(firstOpen.mock.calls, 0)[0])
    const taken = openedDraftRecord('paper', takenId) as PaperRecord
    const readModel = await readerOf([{ ...taken, name: 'Not loaded' }])
    const secondOpen = vi.fn()

    await makePaperOrchestrators({ ...baseContext(), readModel, openPaperPanel: secondOpen }).paperCreateFromButton({ mode: 'same-group' })

    const id = String(at(secondOpen.mock.calls, 0)[0])
    expect(id).not.toBe(takenId)
    expect(id).toMatch(/^paper_\d{6}_\d{6}_[a-z0-9]{4}$/)
    forgetOpenedDraft(takenId)
    forgetOpenedDraft(id)
  })

  it('syncs linked task rows to their source task when the page is saved', async () => {
    const task: TaskRecord = recordWithDefaults('task', {
      id: 'task_1',
      name: 'Old',
      status: 'new',
      assignees: [],
      urgent: false,
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
      pinned: false,
    })
    const page: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_1',
      name: 'Planning',
      projectId: 'project_1',
      participants: [],
      rows: [{ rowId: 'row_3', type: 'task', objectId: task.id, height: 88, title: 'Updated', assigneeId: 'person_alex', urgent: true }],
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
      pinned: false,
    })
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())

    makePaperOrchestrators({
      ...baseContext(),
      // The page's project and its row's task come from the read model and a fresh read, not loaded lists.
      readModel: await readerOf([projectRecordFixture({ id: 'project_1', name: 'Project' })]),
      paperRecords: [{ ...page, rows: [{ rowId: 'row_3', type: 'task', objectId: task.id, height: 88, title: 'Old', urgent: false }] }],
      loadObjects: vi.fn(async (requests: readonly { kind: ObjectKind; id: string }[]) => requests.map((request) => request.kind === 'task' && request.id === task.id ? task : null)),
      saveManyObjectMutations,
    }).paperSave(page)

    await vi.runAllTimersAsync()

    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    expect(request.source).toBe('orchestrator')
    expect(request.mutations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'save',
        kind: 'paper',
        previous: expect.objectContaining({ id: 'paper_1' }),
        object: expect.objectContaining({
          id: 'paper_1',
          rows: [expect.objectContaining({ savedObjectFields: expect.any(Object) })],
        }),
        errorPath: 'paper/paper_1.toml',
      }),
      expect.objectContaining({
        type: 'save',
        kind: 'task',
        previous: task,
        object: expect.objectContaining({
          id: task.id,
          name: 'Updated',
          assignees: ['person_alex'],
          urgent: true,
          projectId: 'project_1',
          sourcePaperId: 'paper_1',
          sourcePaperRowId: 'row_3',
        }),
        errorPath: 'task/task_1.toml',
      }),
    ]))
  })

  it('reads a page linked task and note in one load of the files', async () => {
    const page: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_1',
      name: 'Planning',
      projectId: 'project_1',
      participants: [],
      rows: [
        { rowId: 'row_3', type: 'task', objectId: 'task_1', height: 88, title: 'Task', urgent: false },
        { rowId: 'row_4', type: 'note', objectId: 'note_1', height: 88, title: 'Note' },
      ],
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
      pinned: false,
    })
    const loadObjects = vi.fn(async (requests: readonly { kind: ObjectKind; id: string }[]) => requests.map(() => null))
    makePaperOrchestrators({
      ...baseContext(),
      readModel: await readerOf([projectRecordFixture({ id: 'project_1', name: 'Project' })]),
      paperRecords: [page],
      loadObjects,
    }).paperSave(page)
    await vi.runAllTimersAsync()
    expect(loadObjects).toHaveBeenCalledTimes(1)
    expect(loadObjects).toHaveBeenCalledWith([
      { kind: 'task', id: 'task_1' },
      { kind: 'note', id: 'note_1' },
    ])
  })

  it('restores the page and linked task if linked row sync fails after the page is persisted', async () => {
    const task: TaskRecord = recordWithDefaults('task', {
      id: 'task_1',
      name: 'Old',
      status: 'new',
      assignees: [],
      urgent: false,
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
      pinned: false,
    })
    const previousPage: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_1',
      name: 'Planning',
      projectId: 'project_1',
      participants: [],
      rows: [{ rowId: 'row_3', type: 'task', objectId: task.id, height: 88, title: 'Old', urgent: false }],
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
      pinned: false,
    })
    const nextPage: PaperRecord = {
      ...previousPage,
      rows: [{ rowId: 'row_3', type: 'task', objectId: task.id, height: 88, title: 'Updated', urgent: true }],
    }
    const saveManyObjectMutations = vi.fn(async () => failedReport('task save failed', {
      kind: 'task',
      objectId: task.id,
      operation: 'save',
      path: 'task/task_1.toml',
    }, { kind: 'paper', objectId: 'paper_failed' }))
    const showAppError = vi.fn()

    makePaperOrchestrators({
      ...baseContext(),
      // The page's project and its row's task come from the read model and a fresh read, not loaded lists.
      readModel: await readerOf([projectRecordFixture({ id: 'project_1', name: 'Project' })]),
      paperRecords: [previousPage],
      loadObjects: vi.fn(async (requests: readonly { kind: ObjectKind; id: string }[]) => requests.map((request) => request.kind === 'task' && request.id === task.id ? task : null)),
      saveManyObjectMutations,
      showAppError,
    }).paperSave(nextPage)

    await flushPageBatch()
    await flushPageBatch()

    expect(saveManyObjectMutations).toHaveBeenCalledWith(expect.objectContaining({
      source: 'orchestrator',
      mutations: expect.arrayContaining([
        expect.objectContaining({
          type: 'save',
          kind: 'paper',
          object: expect.objectContaining({ id: 'paper_1' }),
        }),
        expect.objectContaining({
          type: 'save',
          kind: 'task',
          object: expect.objectContaining({ id: task.id, name: 'Updated', urgent: true }),
        }),
      ]),
    }))
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'paper/paper_1.toml', message: "Couldn't save the paper. task save failed." }), { supersedes: 'save' })
  })
})

function baseContext() {
  return {
    workspaceReady: true,
    paperRecords: [] as PaperRecord[],
    readModel: testReadModelReader(null),
    objectIdTaken: () => false,
    loadObjects: vi.fn(async (requests: readonly { kind: ObjectKind; id: string }[]) => requests.map(() => null)),
    chatCreationContext: () => ({}),
    draftField: (_key: string, _field: string, fallback: unknown) => fallback,
    patchDrafts: vi.fn(),
    saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
    saveManyObjectMutations: vi.fn(async () => okObjectMutationReport()),
    showAppError: vi.fn(),
    editorStatesFor: () => ({ editorStates: { paper: vi.fn(() => ({ dirty: false, valid: true })) } }),
    openPaperPanel: vi.fn(),
  }
}

async function flushPageBatch() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}


