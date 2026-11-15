import { act, renderHook } from '@testing-library/react'
import { appErrorDetailEntry } from '../services/vaultFileErrorMessage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { finishFieldUndoSession } from '../app/fieldUndoSession'
import { useObjectDrafts } from './useObjectDrafts'
import { mechanicalWriteDraftField } from '../domain/draftFirst'
import { createNote } from '../domain/markdown'
import { dispatchKindSave, kindSaveFields, type KindSaveContext, type KindSaveSpec } from '../app/orchestrators/kindSave'
import type { SaveObjectRequest } from '../app/objectMutationCoordinator'
import { flush } from '../test/kindSaveGolden'
import { okReport } from '../test/recordFixtures'
import type { NoteRecord } from '../domain/types'
import { at } from '../test/at';

describe('field undo is one entry per field until blur or save (FR75)', () => {
  it('undoes a whole typing session, not the last keystroke', () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => {
      result.current.patchDraft('task_1', 'name', 'a')
      result.current.patchDraft('task_1', 'name', 'ab')
      result.current.patchDraft('task_1', 'name', 'abc')
    })
    expect(result.current.fieldUndoEntries).toHaveLength(1)
    expect(result.current.fieldUndoEntries[0]).toMatchObject({
      objectKey: 'task_1',
      previousDraft: undefined,
      nextDraft: { name: 'abc' },
      changedFields: ['name'],
    })

    act(() => { result.current.undoLastFieldChange('task_1') })
    expect(result.current.draftField('task_1', 'name', '')).toBe('')
    expect(result.current.fieldUndoEntries).toHaveLength(0)
  })

  it('keeps one entry when one gesture writes a derived field too', () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => {
      result.current.patchDraft('project:project_1', 'name', 'A')
      result.current.patchDraft('project:project_1', 'slug', 'a')
    })
    expect(result.current.fieldUndoEntries).toHaveLength(1)
    expect(at(result.current.fieldUndoEntries, 0).previousDraft).toBeUndefined()
    expect(at(result.current.fieldUndoEntries, 0).changedFields.slice().sort()).toEqual(['name', 'slug'])
    expect(at(result.current.fieldUndoEntries, 0).nextDraft).toEqual({ name: 'A', slug: 'a' })
  })

  it('starts a new entry after blur, and that entry restores the value at blur', async () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => {
      result.current.patchDraft('task_1', 'name', 'a')
      result.current.patchDraft('task_1', 'name', 'ab')
    })
    act(() => { finishFieldUndoSession('task_1') })
    await act(async () => { await Promise.resolve() })
    act(() => { result.current.patchDraft('task_1', 'name', 'abc') })

    expect(result.current.fieldUndoEntries).toHaveLength(2)
    expect(at(result.current.fieldUndoEntries, 0).previousDraft).toEqual({ name: 'ab' })
    expect(at(result.current.fieldUndoEntries, 0).nextDraft).toEqual({ name: 'abc' })
    act(() => { result.current.undoLastFieldChange('task_1') })
    expect(result.current.draftField('task_1', 'name', '')).toBe('ab')
  })

  it('does not fold a later field into the open one', async () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => { result.current.patchDraft('task_1', 'name', 'a') })
    await act(async () => { await Promise.resolve() })
    act(() => { result.current.patchDraft('task_1', 'description', 'd') })
    expect(result.current.fieldUndoEntries).toHaveLength(2)
    expect(result.current.fieldUndoEntries.map((entry) => entry.changedFields)).toEqual([['description'], ['name']])
  })

  it('drops the entry when the session is typed back to where it started', () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => {
      result.current.patchDraft('task_1', 'name', 'a')
      result.current.patchDraft('task_1', 'name', 'ab')
    })
    act(() => { finishFieldUndoSession('task_1') })
    act(() => {
      result.current.patchDraft('task_1', 'name', 'abc')
      result.current.patchDraft('task_1', 'name', 'ab')
    })
    expect(result.current.fieldUndoEntries).toHaveLength(1)
    expect(at(result.current.fieldUndoEntries, 0).nextDraft).toEqual({ name: 'ab' })
  })
})

describe('a mechanical rewrite keeps updatedAt through the draft save; a user edit wins (L1555)', () => {
  const stamped: NoteRecord = { ...createNote('Title', 'See [Old name](poutine://task/task_1)'), id: 'note_260101_120000_aaaa', updatedAt: '2025-01-01T00:00:00.000Z' }
  const spec: KindSaveSpec<'note'> = {
    kind: 'note',
    fields: kindSaveFields('note'),
    isValid: () => true,
    saveErrorEntry: (path, error) => appErrorDetailEntry(path, String(error)),
    blankRecord: () => stamped,
  }
  async function saved(draftField: KindSaveContext<'note'>['draftField'], patchDrafts?: KindSaveContext<'note'>['patchDrafts']) {
    const requests: SaveObjectRequest[] = []
    const ctx: KindSaveContext<'note'> = {
      workspaceReady: true,
      sessionVaultId: undefined,
      records: [stamped],
      draftField,
      patchDrafts,
      saveObjectMutation: (request) => { requests.push(request); return Promise.resolve(okReport()) },
      showAppError: () => undefined,
    }
    expect((await dispatchKindSave(spec, stamped, ctx)).dispatched).toBe(true)
    await flush()
    return requests[0]?.object as NoteRecord
  }
  const savedUpdatedAt = async (draftField: KindSaveContext<'note'>['draftField'], patchDrafts?: KindSaveContext<'note'>['patchDrafts']) => (await saved(draftField, patchDrafts)).updatedAt
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z')) })
  afterEach(() => { vi.useRealTimers() })
  const renameLink = (patchDrafts: (key: string, fields: Record<string, unknown>) => void) => patchDrafts(stamped.id, { body: 'See [New name](poutine://task/task_1)', [mechanicalWriteDraftField]: true })

  it('keeps updatedAt for a rename rewrite and writes the new body', async () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => { renameLink(result.current.patchDrafts) })
    expect(result.current.draftField(stamped.id, 'body', '')).toBe('See [New name](poutine://task/task_1)')
    expect(await savedUpdatedAt(result.current.draftField)).toBe('2025-01-01T00:00:00.000Z')
  })

  it('sets updatedAt for a user edit', async () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => { result.current.patchDraft(stamped.id, 'body', 'typed') })
    expect(await savedUpdatedAt(result.current.draftField)).toBe('2026-06-01T12:00:00.000Z')
  })

  it('sets updatedAt when a user edit follows the mechanical rewrite before the save', async () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => { renameLink(result.current.patchDrafts) })
    act(() => { result.current.patchDraft(stamped.id, 'tags', ['x']) })
    expect(result.current.draftField(stamped.id, mechanicalWriteDraftField, false)).toBe(false)
    expect(await savedUpdatedAt(result.current.draftField)).toBe('2026-06-01T12:00:00.000Z')
  })

  it('never stores the mechanicalWrite key on the saved record', async () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => { renameLink(result.current.patchDrafts) })
    expect(mechanicalWriteDraftField in (await saved(result.current.draftField))).toBe(false)
  })

  it('clears the intent once its save succeeded: a second save with no new patch sets updatedAt', async () => {
    const { result } = renderHook(() => useObjectDrafts())
    act(() => { renameLink(result.current.patchDrafts) })
    expect(await savedUpdatedAt(result.current.draftField, (key, fields) => act(() => { result.current.patchDrafts(key, fields) }))).toBe('2025-01-01T00:00:00.000Z')
    expect(result.current.draftField(stamped.id, mechanicalWriteDraftField, true)).toBe(false)
    expect(await savedUpdatedAt(result.current.draftField)).toBe('2026-06-01T12:00:00.000Z')
  })
})
