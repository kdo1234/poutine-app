import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { TaskRecord } from '../domain/types'
import {
  applyScopedLoadedObjects,
  clearLocalObjectDeleteHint,
  createLocalObjectMergeHints,
  markLocalObjectDeleteConfirmed,
  markLocalObjectDeleteStarted,
  markLocalObjectWriteConfirmed,
  markLocalObjectWriteStarted,
  markObjectDeletedHere,
  mergeLoadedWorkspaceObjects,
  forgetObjectRemovedElsewhere,
  objectDeletedLocally,
  objectRemovedElsewhere,
} from './localObjectMergeHints'
import { at } from '../test/at';

function task(id: string, name: string, updatedAt: string): TaskRecord {
  return recordWithDefaults('task', {
    id,
    name,
    status: 'open',
    assignees: [],
    urgent: false,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt,
  })
}

describe('local object write hints', () => {
  it('keeps a recent local write when a watcher reload returns an older object', () => {
    const hints = createLocalObjectMergeHints()
    const local = task('task_one', 'local edit', '2026-06-01T10:00:01.000Z')
    markLocalObjectWriteStarted(hints, 'task', local, 1_000)

    const merged = mergeLoadedWorkspaceObjects(
      [local],
      [task('task_one', 'old disk value', '2026-06-01T10:00:00.000Z')],
      hints,
      1_100,
    )

    expect(merged).toEqual([local])
  })

  it('keeps a first-saved local object when a watcher reload does not include it yet', () => {
    const hints = createLocalObjectMergeHints()
    const local = task('task_new', 'new task', '2026-06-01T10:00:01.000Z')
    markLocalObjectWriteStarted(hints, 'task', local, 1_000)

    const merged = mergeLoadedWorkspaceObjects([local], [], hints, 1_100)

    expect(merged).toEqual([local])
  })

  it('accepts a newer loaded object and clears the local write hint', () => {
    const hints = createLocalObjectMergeHints()
    const local = task('task_one', 'local edit', '2026-06-01T10:00:01.000Z')
    const remote = task('task_one', 'external edit', '2026-06-01T10:00:02.000Z')
    markLocalObjectWriteStarted(hints, 'task', local, 1_000)

    const merged = mergeLoadedWorkspaceObjects([local], [remote], hints, 1_100)

    expect(merged).toEqual([remote])
    expect(hints.writes.has('task_one')).toBe(false)
  })

  it('preserves object and array identity when a reload returns unchanged records', () => {
    const hints = createLocalObjectMergeHints()
    const current = [task('task_one', 'same task', '2026-06-01T10:00:01.000Z')]
    const loaded = [task('task_one', 'same task', '2026-06-01T10:00:01.000Z')]

    const merged = mergeLoadedWorkspaceObjects(current, loaded, hints, 1_100)

    expect(merged).toBe(current)
    expect(merged[0]).toBe(current[0])
  })

  it('does not resurrect a recently deleted object from a stale reload', () => {
    const hints = createLocalObjectMergeHints()
    const deleted = task('task_one', 'deleted task', '2026-06-01T10:00:00.000Z')
    markLocalObjectDeleteStarted(hints, 'task', deleted.id, 1_000)

    const merged = mergeLoadedWorkspaceObjects([], [deleted], hints, 1_100)

    expect(merged).toEqual([])
  })

  it('keeps unconfirmed hints even when a slow write exceeds the normal hint ttl', () => {
    const hints = createLocalObjectMergeHints()
    const local = task('task_one', 'local edit', '2026-06-01T10:00:01.000Z')
    const loaded = task('task_one', 'disk value', '2026-06-01T10:00:00.000Z')
    markLocalObjectWriteStarted(hints, 'task', local, 1_000)

    const merged = mergeLoadedWorkspaceObjects([local], [loaded], hints, 12_001)

    expect(merged).toEqual([local])
  })

  it('expires confirmed hints so normal external reloads can apply', () => {
    const hints = createLocalObjectMergeHints()
    const local = task('task_one', 'local edit', '2026-06-01T10:00:01.000Z')
    const loaded = task('task_one', 'disk value', '2026-06-01T10:00:00.000Z')
    markLocalObjectWriteStarted(hints, 'task', local, 1_000)
    markLocalObjectWriteConfirmed(hints, 'task_one', 1_001)

    const merged = mergeLoadedWorkspaceObjects([local], [loaded], hints, 12_002)

    expect(merged).toEqual([loaded])
  })

  it('does not keep a confirmed local write when a full reload no longer contains the object', () => {
    const hints = createLocalObjectMergeHints()
    const local = task('task_one', 'local edit', '2026-06-01T10:00:01.000Z')
    markLocalObjectWriteStarted(hints, 'task', local, 1_000)
    markLocalObjectWriteConfirmed(hints, 'task_one', 1_001)

    const merged = mergeLoadedWorkspaceObjects([local], [], hints, 1_100)

    expect(merged).toEqual([])
    expect(hints.writes.has('task_one')).toBe(false)
  })

  it('does not suppress a confirmed same-object external write with different content', () => {
    const hints = createLocalObjectMergeHints()
    const local = task('task_one', 'local edit', '2026-06-01T10:00:01.000Z')
    const external = task('task_one', 'external same-timestamp edit', '2026-06-01T10:00:01.000Z')
    markLocalObjectWriteStarted(hints, 'task', local, 1_000)
    markLocalObjectWriteConfirmed(hints, 'task_one', 1_001)

    const merged = mergeLoadedWorkspaceObjects([local], [external], hints, 1_100)

    expect(merged).toEqual([external])
    expect(hints.writes.has('task_one')).toBe(false)
  })

  it('does not suppress a scoped confirmed same-path external write with different content', () => {
    const hints = createLocalObjectMergeHints()
    const local = task('task_one', 'local edit', '2026-06-01T10:00:01.000Z')
    const external = task('task_one', 'external same-timestamp edit', '2026-06-01T10:00:01.000Z')
    markLocalObjectWriteStarted(hints, 'task', local, 1_000)
    markLocalObjectWriteConfirmed(hints, 'task_one', 1_001)

    const merged = applyScopedLoadedObjects([local], [external], new Set(), hints, 1_100)

    expect(merged).toEqual([external])
    expect(hints.writes.has('task_one')).toBe(false)
  })

  it('does not keep a confirmed local write when a scoped delete arrives for the same object', () => {
    const hints = createLocalObjectMergeHints()
    const local = task('task_one', 'local edit', '2026-06-01T10:00:01.000Z')
    markLocalObjectWriteStarted(hints, 'task', local, 1_000)
    markLocalObjectWriteConfirmed(hints, 'task_one', 1_001)

    const merged = applyScopedLoadedObjects([local], [], new Set(['task_one']), hints, 1_100)

    expect(merged).toEqual([])
    expect(hints.writes.has('task_one')).toBe(false)
  })

  it('consumes a confirmed delete echo without blocking a later external recreate', () => {
    const hints = createLocalObjectMergeHints()
    const original = task('task_one', 'deleted', '2026-06-01T10:00:01.000Z')
    const recreated = task('task_one', 'recreated externally', '2026-06-01T10:00:01.000Z')
    markLocalObjectDeleteStarted(hints, 'task', original.id, 1_000)
    markLocalObjectDeleteConfirmed(hints, original.id, 1_001)

    const afterDeleteEcho = applyScopedLoadedObjects([original], [], new Set([original.id]), hints, 1_100)
    const afterRecreate = applyScopedLoadedObjects(afterDeleteEcho, [recreated], new Set(), hints, 1_200)

    expect(afterDeleteEcho).toEqual([])
    expect(afterRecreate).toEqual([recreated])
    expect(hints.deletes.has(original.id)).toBe(false)
  })
})

describe('objects removed outside this window (FR6, FR7)', () => {
  it('marks a file a sync or another app deleted (or renamed away), never one this window deleted, until it is restored or found on disk', () => {
    const hints = createLocalObjectMergeHints()
    const kept = task('task_kept', 'Kept', '2026-06-01T00:00:00.000Z')
    markObjectDeletedHere(hints, 'task_mine', 'vault_a')
    applyScopedLoadedObjects([kept, task('task_mine', 'Mine', '2026-06-01T00:00:00.000Z')], [], new Set(['task_kept', 'task_mine']), hints, 1_000)
    expect(objectRemovedElsewhere(hints, 'task_kept')).toBe(true)
    expect(objectRemovedElsewhere(hints, 'task_mine')).toBe(false)
    expect(objectRemovedElsewhere(hints, null)).toBe(false)

    forgetObjectRemovedElsewhere(hints, 'task_kept')
    expect(objectRemovedElsewhere(hints, 'task_kept')).toBe(false)

    applyScopedLoadedObjects([], [], new Set(['task_kept']), hints, 1_100)
    applyScopedLoadedObjects([], [kept], new Set(), hints, 1_200)
    expect(objectRemovedElsewhere(hints, 'task_kept')).toBe(false)
  })
})

describe('full reload marks removed objects too (FR6, FR7)', () => {
  it('marks a current object whose file is gone, not one deleted here or kept by an in-flight write, and clears it when found again', () => {
    const hints = createLocalObjectMergeHints()
    const stamp = '2026-06-01T00:00:00.000Z'
    const goneSource = ['task_gone', 'task_mine', 'task_writing', 'task_present'].map((id) => task(id, id, stamp))
    const gone = at(goneSource, 0)
    const mine = at(goneSource, 1)
    const writing = at(goneSource, 2)
    const present = at(goneSource, 3)
    markObjectDeletedHere(hints, mine.id, 'vault_a')
    markLocalObjectWriteStarted(hints, 'task', writing, 1_000)
    const merged = mergeLoadedWorkspaceObjects([gone, mine, writing, present], [present], hints, 1_100)
    expect(merged.map((object) => object.id)).toEqual(['task_writing', 'task_present'])
    expect(objectRemovedElsewhere(hints, gone.id)).toBe(true)
    expect(objectRemovedElsewhere(hints, mine.id)).toBe(false)
    expect(objectRemovedElsewhere(hints, writing.id)).toBe(false)
    expect(objectRemovedElsewhere(hints, present.id)).toBe(false)

    mergeLoadedWorkspaceObjects(merged, [present, gone], hints, 1_200)
    expect(objectRemovedElsewhere(hints, gone.id)).toBe(false)
  })
})

describe('objects deleted in this window', () => {
  it('stays deleted after the delete is reflected, until a write or a load from disk brings it back', () => {
    const hints = createLocalObjectMergeHints()
    expect(objectDeletedLocally(hints, 'task_1', 'vault_a')).toBe(false)
    markObjectDeletedHere(hints, 'task_1', 'vault_a')
    markLocalObjectDeleteStarted(hints, 'task', 'task_1', 1_000)
    markLocalObjectDeleteConfirmed(hints, 'task_1', 1_100)
    // The scoped reindex of the delete drops the merge hint, not the tombstone.
    applyScopedLoadedObjects([task('task_1', 'Task', '2026-06-01T00:00:00.000Z')], [], new Set(['task_1']), hints, 1_200)
    expect(hints.deletes.has('task_1')).toBe(false)
    expect(objectDeletedLocally(hints, 'task_1', 'vault_a')).toBe(true)
    expect(objectDeletedLocally(hints, null, 'vault_a')).toBe(false)

    // An explicit save (the delete undo) clears it.
    markLocalObjectWriteStarted(hints, 'task', task('task_1', 'Restored', '2026-06-02T00:00:00.000Z'), Date.now())
    expect(objectDeletedLocally(hints, 'task_1', 'vault_a')).toBe(false)
  })

  it('keys an object deleted here by its vault too (multi-vault: the same id in another vault is not deleted)', () => {
    const hints = createLocalObjectMergeHints()
    markObjectDeletedHere(hints, 'task_same', 'vault_a')
    expect(objectDeletedLocally(hints, 'task_same', 'vault_a')).toBe(true)
    expect(objectDeletedLocally(hints, 'task_same', 'vault_b')).toBe(false)

    // A write of the same id in another vault leaves this vault's tombstone.
    markLocalObjectWriteStarted(hints, 'task', task('task_same', 'In B', '2026-06-02T00:00:00.000Z'), 1_000, 'vault_b')
    expect(objectDeletedLocally(hints, 'task_same', 'vault_a')).toBe(true)
    clearLocalObjectDeleteHint(hints, 'task_same', 'vault_b')
    expect(objectDeletedLocally(hints, 'task_same', 'vault_a')).toBe(true)
    markLocalObjectWriteStarted(hints, 'task', task('task_same', 'Restored', '2026-06-02T00:00:00.000Z'), 1_000, 'vault_a')
    expect(objectDeletedLocally(hints, 'task_same', 'vault_a')).toBe(false)
  })

  it('clears for a failed delete and for an object found on disk again', () => {
    const hints = createLocalObjectMergeHints()
    markObjectDeletedHere(hints, 'task_failed', 'vault_a')
    markLocalObjectDeleteStarted(hints, 'task', 'task_failed', Date.now())
    clearLocalObjectDeleteHint(hints, 'task_failed')
    expect(objectDeletedLocally(hints, 'task_failed', 'vault_a')).toBe(false)

    markObjectDeletedHere(hints, 'task_full', 'vault_a')
    mergeLoadedWorkspaceObjects([], [task('task_full', 'Back', '2026-06-02T00:00:00.000Z')], hints, Date.now())
    expect(objectDeletedLocally(hints, 'task_full', 'vault_a')).toBe(false)

    markObjectDeletedHere(hints, 'task_scoped', 'vault_a')
    applyScopedLoadedObjects([], [task('task_scoped', 'Back', '2026-06-02T00:00:00.000Z')], new Set(), hints, Date.now())
    expect(objectDeletedLocally(hints, 'task_scoped', 'vault_a')).toBe(false)

    // Hints built without the set (older callers) report nothing and accept marks.
    const bare = { writes: new Map(), deletes: new Map() }
    expect(objectDeletedLocally(bare, 'task_1', 'vault_a')).toBe(false)
    markObjectDeletedHere(bare, 'task_1', 'vault_a')
    expect(objectDeletedLocally(bare, 'task_1', 'vault_a')).toBe(true)
  })
})
