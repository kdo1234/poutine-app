// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  clearSavedDraftFieldsIfUnchanged,
  createDraftSaveGenerationTracker,
  reconcileIncomingBaseForDraft,
} from './draftSaveConcurrency'

describe('draft save concurrency helpers', () => {
  it('does not let an older save generation clear a newer draft', () => {
    const tracker = createDraftSaveGenerationTracker()
    const first = tracker.beginSave('task_1', { task_1: { name: 'first' } })
    const second = tracker.beginSave('task_1', { task_1: { name: 'second' } })

    expect(clearSavedDraftFieldsIfUnchanged(
      { task_1: { name: 'second' } },
      first,
      tracker.isLatest,
    )).toEqual({ task_1: { name: 'second' } })

    expect(clearSavedDraftFieldsIfUnchanged(
      { task_1: { name: 'second' } },
      second,
      tracker.isLatest,
    )).toEqual({})
  })

  it('clears only fields that still match the saved snapshot', () => {
    const tracker = createDraftSaveGenerationTracker()
    const token = tracker.beginSave('task_1', { task_1: { name: 'saved', urgent: true } })

    expect(clearSavedDraftFieldsIfUnchanged(
      { task_1: { name: 'newer', urgent: true, dueDate: '2026-06-30' } },
      token,
      tracker.isLatest,
    )).toEqual({ task_1: { name: 'newer', dueDate: '2026-06-30' } })
  })

  it('preserves an edit made after the save starts', () => {
    const tracker = createDraftSaveGenerationTracker()
    const token = tracker.beginSave('note_1', { note_1: { body: 'saved body' } })

    expect(clearSavedDraftFieldsIfUnchanged(
      { note_1: { body: 'newer body' } },
      token,
      tracker.isLatest,
    )).toEqual({ note_1: { body: 'newer body' } })
  })

  it('adopts incoming base changes when the panel has no dirty draft', () => {
    const currentBase = { id: 'task_1', name: 'Old' }
    const incomingBase = { id: 'task_1', name: 'New' }

    expect(reconcileIncomingBaseForDraft({
      currentBase,
      incomingBase,
      objectKey: 'task_1',
      draftFieldsByKey: {},
      basesEqual: (left, right) => left?.name === right.name,
    })).toEqual({
      action: 'adopt-clean-base',
      base: incomingBase,
      dirtyDraftBaseChanged: false,
    })
  })

  it('preserves dirty draft fields and marks the base changed when a newer saved object arrives', () => {
    const currentBase = { id: 'task_1', name: 'Old' }
    const incomingBase = { id: 'task_1', name: 'Other window edit' }

    expect(reconcileIncomingBaseForDraft({
      currentBase,
      incomingBase,
      objectKey: 'task_1',
      draftFieldsByKey: { task_1: { name: 'My unsaved edit' } },
      basesEqual: (left, right) => left?.name === right.name,
    })).toEqual({
      action: 'preserve-dirty-draft',
      base: incomingBase,
      dirtyDraftBaseChanged: true,
    })
  })

  it('does not mark a dirty base change for equivalent incoming base data', () => {
    const currentBase = { id: 'task_1', name: 'Current' }
    const incomingBase = { id: 'task_1', name: 'Current' }

    expect(reconcileIncomingBaseForDraft({
      currentBase,
      incomingBase,
      objectKey: 'task_1',
      draftFieldsByKey: { task_1: { name: 'My unsaved edit' } },
      basesEqual: (left, right) => left?.name === right.name,
    })).toEqual({
      action: 'unchanged',
      base: currentBase,
      dirtyDraftBaseChanged: false,
    })
  })
})
