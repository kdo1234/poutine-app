import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { TaskRecord } from '../domain/types'
import { persistOptimisticObjectUpdate } from './optimisticObjectUpdateActions'
import { failedObjectMutationReport } from '../test/objectMutationReportFixtures'
import { makeUnreconciledObjectMutationReport } from './objectMutationCoordinator'
import { at } from '../test/at';

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_one',
    name: 'Original',
    status: 'new',
    assignees: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    pinned: false,
    archived: false,
    urgent: false,
    ...overrides,
  })
}

function failedTaskSaveReport(message: string) {
  return failedObjectMutationReport({
    message,
    kind: 'task',
    objectId: 'task_one',
    source: 'orchestrator',
  })
}

function draftHarness(initialName = 'draft before') {
  const draftRef: { current: Record<string, Record<string, unknown>> } = { current: { task_one: { name: initialName } } }
  const patchDraft = vi.fn((objectId: string, field: string, value: unknown) => {
    draftRef.current[objectId] = { ...(draftRef.current[objectId] ?? {}), [field]: value }
  })
  const clearDraftField = vi.fn()
  return { draftRef, patchDraft, clearDraftField }
}

describe('persistOptimisticObjectUpdate', () => {
  it('restores the previous object and draft field when persistence fails', async () => {
    const previous = task()
    const updated = task({ name: 'Updated' })
    const { draftRef, patchDraft, clearDraftField } = draftHarness()
    const saveObjectMutation = vi.fn(async () => failedTaskSaveReport('save failed'))

    await expect(persistOptimisticObjectUpdate({
      saveObjectMutation,
      objectFieldDraftsRef: draftRef,
      patchDraft,
      clearDraftField,
    }, {
      kind: 'task',
      previous,
      updated,
      draftPatch: { name: 'Updated' },
    })).rejects.toThrow('save failed')

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({ kind: 'task', object: updated, previous }))
    expect(patchDraft).toHaveBeenLastCalledWith('task_one', 'name', 'draft before')
  })

  it('Z4: an unreconciled report (ok false, nothing in failed) throws and rolls the draft back too', async () => {
    const { draftRef, patchDraft, clearDraftField } = draftHarness()
    const saveObjectMutation = vi.fn(async () => makeUnreconciledObjectMutationReport(['task_one']))
    await expect(persistOptimisticObjectUpdate({ saveObjectMutation, objectFieldDraftsRef: draftRef, patchDraft, clearDraftField }, {
      kind: 'task', previous: task(), updated: task({ name: 'Updated' }), draftPatch: { name: 'Updated' },
    })).rejects.toThrow('task_one')
    expect(patchDraft).toHaveBeenLastCalledWith('task_one', 'name', 'draft before')
  })

  it('does not overwrite a newer draft edit when an older optimistic save fails', async () => {
    const previous = task()
    const updated = task({ name: 'Updated' })
    const { draftRef, patchDraft, clearDraftField } = draftHarness()
    const saveObjectMutation = vi.fn(async () => {
      at(draftRef.current, 'task_one').name = 'newer user edit'
      return failedTaskSaveReport('save failed')
    })

    await expect(persistOptimisticObjectUpdate({
      saveObjectMutation,
      objectFieldDraftsRef: draftRef,
      patchDraft,
      clearDraftField,
    }, {
      kind: 'task',
      previous,
      updated,
      draftPatch: { name: 'Updated' },
    })).rejects.toThrow('save failed')

    expect(at(draftRef.current, 'task_one').name).toBe('newer user edit')
    expect(patchDraft).toHaveBeenCalledTimes(1)
  })

  it('removes a new optimistic object when persistence fails', async () => {
    const updated = task()
    const saveObjectMutation = vi.fn(async () => failedTaskSaveReport('save failed'))

    await expect(persistOptimisticObjectUpdate({
      saveObjectMutation,
    }, {
      kind: 'task',
      updated,
    })).rejects.toThrow('save failed')

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({ kind: 'task', object: updated, previous: undefined }))
  })
})
