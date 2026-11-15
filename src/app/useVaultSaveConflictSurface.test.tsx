import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { notifyVaultSaveConflict } from '../services/localSaveConflictInbox'
import { markSaveConflictsAsDirtyBaseChanged, useVaultSaveConflictSurface } from './useVaultSaveConflictSurface'

describe('useVaultSaveConflictSurface', () => {
  it('flags the conflicted object as changed on disk for the current vault only', () => {
    const onConflict = vi.fn()
    renderHook(() => useVaultSaveConflictSurface('/vault', onConflict))
    act(() => {
      notifyVaultSaveConflict({ root: '/other', kind: 'note', objectId: 'note_other', relativePath: 'note/note_other.md' })
      notifyVaultSaveConflict({ root: '/vault', kind: 'note', objectId: 'note_abcd1234', relativePath: 'note/note_abcd1234.md' })
    })
    expect(onConflict).toHaveBeenCalledTimes(1)
    expect(onConflict).toHaveBeenCalledWith(expect.objectContaining({ objectId: 'note_abcd1234' }))
  })

  it('marks the object in the dirty-draft-base-changed map', () => {
    const current = { task_1: true }
    expect(markSaveConflictsAsDirtyBaseChanged(current, 'task_1')).toBe(current)
    expect(markSaveConflictsAsDirtyBaseChanged(current, 'note_1')).toEqual({ task_1: true, note_1: true })
  })
})
