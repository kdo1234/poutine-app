import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { NativePaperRowCreateEvent } from '../platform/poutinePaperEditor'
import type { NoteRecord, PaperRecord, TaskRecord } from '../domain/types'
import { handleNativePaperRowCreateRequested, type NativePaperRowCreateActionsContext } from './nativePaperRowCreateActions'
import type { SaveManyRequest } from './objectMutationCoordinator'
import { failedObjectMutationReport, okObjectMutationReport } from '../test/objectMutationReportFixtures'
import { at } from '../test/at';
import { pendingSavesSettled } from './pendingSaves'
import { shownAppError } from '../test/shownAppError'

function page(overrides: Partial<PaperRecord> = {}): PaperRecord {
  return recordWithDefaults('paper', {
    id: 'paper_one',
    date: '2026-06-30',
    name: 'Page',
    projectId: 'project_one',
    taskId: undefined,
    participants: [],
    rows: [{ rowId: 'row_one', type: 'task', height: 88 }],
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    pinned: false,
    archived: false,
    ...overrides,
  })
}

function context(overrides: Partial<NativePaperRowCreateActionsContext> = {}): NativePaperRowCreateActionsContext {
  const paper = page()
  return {
    paperById: new Map([[paper.id, paper]]),
    taskById: new Map<string, TaskRecord>(),
    noteById: new Map<string, NoteRecord>(),
    saveManyObjectMutations: vi.fn(async () => okObjectMutationReport()),
    markNativePaperRowCreated: vi.fn(async () => ({ ok: true })),
    markNativePaperRowCreateFailed: vi.fn(async () => ({ ok: true })),
    showAppError: vi.fn(),
    ...overrides,
  }
}

function taskCreateEvent(patch: Partial<NativePaperRowCreateEvent> = {}): NativePaperRowCreateEvent {
  return {
    paperId: 'paper_one',
    rowId: 'row_one',
    rowType: 'task',
    fields: { title: 'Buy milk', dueDate: '2026-07-01', urgent: 'true' },
    ...patch,
  }
}

describe('native page row create actions', () => {
  it('acknowledges native row creation and saves task/page through the coordinator', async () => {
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const markNativePaperRowCreated = vi.fn(async () => ({ ok: true }))
    const ctx = context({ saveManyObjectMutations, markNativePaperRowCreated })

    await handleNativePaperRowCreateRequested(ctx, taskCreateEvent())

    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    const taskMutation = request.mutations.find((mutation) => mutation.kind === 'task')
    const taskRecord = taskMutation?.type === 'save' ? taskMutation.object as TaskRecord : undefined
    expect(taskRecord).toBeDefined()
    const savedTask = taskRecord!
    expect(savedTask).toEqual(expect.objectContaining({
      name: 'Buy milk',
      projectId: 'project_one',
      dueDate: '2026-07-01',
      urgent: true,
      sourcePaperId: 'paper_one',
      sourcePaperRowId: 'row_one',
    }))
    expect(markNativePaperRowCreated).toHaveBeenCalledWith({
      paperId: 'paper_one',
      rowId: 'row_one',
      objectId: savedTask.id,
      fields: { title: 'Buy milk', dueDate: '2026-07-01', urgent: 'true' },
    })
    expect(saveManyObjectMutations).toHaveBeenCalledWith({
      source: 'orchestrator',
      mutations: [
        expect.objectContaining({
          type: 'save',
          kind: 'task',
          object: savedTask,
          previous: undefined,
          errorPath: `task/${savedTask.id}.toml`,
        }),
        expect.objectContaining({
          type: 'save',
          kind: 'paper',
          object: expect.objectContaining({ id: 'paper_one' }),
          previous: expect.objectContaining({ id: 'paper_one' }),
          errorPath: 'paper/paper_one.toml',
        }),
      ],
    })
  })

  it('reports native creation failure when coordinator batch fails', async () => {
    const originalPage = page()
    const markNativePaperRowCreateFailed = vi.fn(async () => ({ ok: true }))
    const saveManyObjectMutations = vi.fn(async () => failedObjectMutationReport({
      message: 'page write failed',
      kind: 'paper',
      objectId: 'paper_one',
      source: 'orchestrator',
    }))
    const ctx = context({
      paperById: new Map([[originalPage.id, originalPage]]),
      saveManyObjectMutations,
      markNativePaperRowCreateFailed,
    })

    await handleNativePaperRowCreateRequested(ctx, taskCreateEvent())

    expect(markNativePaperRowCreateFailed).toHaveBeenCalledWith({
      paperId: 'paper_one',
      rowId: 'row_one',
      errorMessage: 'page write failed',
    })
    expect(ctx.showAppError).toHaveBeenCalledWith(shownAppError({ path: 'paper/paper_one.toml', message: 'page write failed' }), { supersedes: 'create-row' })
  })
})

describe('a quit waits for a row create still on its way to the write queue (E12)', () => {
  it('is held while the native acknowledgement is awaited, before the save is dispatched', async () => {
    let acknowledge: () => void = () => undefined
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const ctx = context({ saveManyObjectMutations, markNativePaperRowCreated: vi.fn(() => new Promise((resolve) => { acknowledge = () => resolve({ ok: true }) })) })
    const answer = handleNativePaperRowCreateRequested(ctx, taskCreateEvent())
    let settled = false
    void pendingSavesSettled().then(() => { settled = true })
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
    expect(settled).toBe(false)
    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    acknowledge()
    await answer
    await pendingSavesSettled()
    expect(saveManyObjectMutations).toHaveBeenCalledTimes(1)
  })
})
