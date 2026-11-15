// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { conflictFieldLabel, conflictFieldReasonLabel, absentConflictSideLabel, binaryConflictSideLabel, buildSyncConflictExplanation, conflictGroupExplanation, conflictGroupSummary, conflictNeedsResyncLabel, connectionDirectionByDevice, droppedFieldsRemovedLines, groupSyncConflictsByObject, heldDeletionReviews, heldDeletionSummary, isProvisionalPeripheralRow, resolutionUndoRevision, syncEventDescription } from './syncPanelModels'
import { isFeedVisibleSyncEvent } from './syncStateMachine'
import { at } from '../test/at';

describe('syncEventDescription message clarity', () => {
  it('renders sync phases as clear, direction-aware sentences', () => {
    expect(syncEventDescription({ kind: 'progress', status: 'sending' })).toBe('Sending your changes to the other device…')
    expect(syncEventDescription({ kind: 'progress', status: 'receiving' })).toBe('Receiving changes from the other device…')
    expect(syncEventDescription({ kind: 'progress', status: 'indexed' })).toBe('Updated the local search index.')
  })

  it('does not double the "Sync complete" prefix', () => {
    expect(syncEventDescription({ kind: 'sync_complete', message: 'Sync complete: no changes.' })).toBe('Sync complete: no changes.')
  })

  it('resolves a raw device id to a known name', () => {
    const names = new Map([['5586f3ce6d7d', 'Mac']])
    expect(syncEventDescription({ kind: 'sync_peer_connected', device: { id: '5586f3ce6d7d', name: '5586f3ce6d7d' } }, names))
      .toBe('Mac connected for sync.')
  })

  it('drops redundant terminal progress phases (complete/error/conflict) from the feed', () => {
    expect(isFeedVisibleSyncEvent({ kind: 'progress', status: 'complete' })).toBe(false)
    expect(isFeedVisibleSyncEvent({ kind: 'progress', status: 'error' })).toBe(false)
    expect(isFeedVisibleSyncEvent({ kind: 'progress', status: 'conflict' })).toBe(false)
    expect(isFeedVisibleSyncEvent({ kind: 'progress', status: 'sending' })).toBe(true)
  })
})

describe('isProvisionalPeripheralRow', () => {
  it('does NOT hide a nearby LAN peer whose device id is a UUID and public key is still empty', () => {
    // iOS device ids are UUIDs and a discovery advertisement carries an empty public
    // key until paired — this must still show in the Devices list so it can be paired.
    expect(isProvisionalPeripheralRow({ id: 'A8CD8A71-3638-4EBE-837D-D35878F283D7', publicKey: '' })).toBe(false)
  })

  it('hides a Bluetooth peripheral discovered before its identity resolved', () => {
    expect(isProvisionalPeripheralRow({ id: 'A8CD8A71-3638-4EBE-837D-D35878F283D7', publicKey: '', peripheralId: 'cb-123' })).toBe(true)
  })

  it('shows any device once its public key is known', () => {
    expect(isProvisionalPeripheralRow({ id: 'cb-123', publicKey: 'pk', peripheralId: 'cb-123' })).toBe(false)
  })
})

describe('connectionDirectionByDevice', () => {
  const now = 1_700_000_000_000
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString()
  const connect = (id: string, direction: 'inbound' | 'outbound' | undefined, msAgo: number) => ({
    kind: 'sync_peer_connected' as const,
    device: { id, name: id },
    receivedAt: iso(msAgo),
    ...(direction ? { direction } : {}),
  })

  it('reports the direction of the latest fresh connect', () => {
    const map = connectionDirectionByDevice([connect('A', 'inbound', 1_000)], now)
    expect(map.get('A')).toBe('inbound')
  })

  it('clears the direction on disconnect', () => {
    const map = connectionDirectionByDevice([
      connect('A', 'outbound', 2_000),
      { kind: 'sync_peer_disconnected', device: { id: 'A', name: 'A' }, receivedAt: iso(1_000) },
    ], now)
    expect(map.has('A')).toBe(false)
  })

  it('keeps the last known direction when a later connect omits it', () => {
    const map = connectionDirectionByDevice([
      connect('A', 'outbound', 2_000),
      connect('A', undefined, 1_000),
    ], now)
    expect(map.get('A')).toBe('outbound')
  })

  it('drops a stale connection past the TTL', () => {
    const map = connectionDirectionByDevice([connect('A', 'inbound', 10 * 60 * 1000)], now)
    expect(map.has('A')).toBe(false)
  })
})

describe('groupSyncConflictsByObject dedup', () => {
  const entry = (id: string, objectPath: string, device: string, field: string, localValue: string, remoteValue: string, detectedAt: string) => ({
    id, objectPath, objectType: 'projects', device,
    autoMergedFields: [], pendingFields: field ? [field] : [],
    fieldChanges: [{ field, localValue, remoteValue }],
    lifecycle: 'temporary' as const, detectedAt,
  })

  it('folds multiple records for the same peer+object+field into ONE diff (newest wins), keeping every entry id', () => {
    // One physical iPad, two stale identities -> two whole-object records for project_inbox.
    // The resolve dialog must show ONE diff (two text areas), not two, and resolving clears
    // both inbox entries.
    const groups = groupSyncConflictsByObject([
      entry('old:project/project_inbox.toml', 'project/project_inbox.toml', 'iPad', '', 'mine', 'theirs-old', '2026-06-20T19:48:15Z'),
      entry('new:project/project_inbox.toml', 'project/project_inbox.toml', 'iPad', '', 'mine', 'theirs-new', '2026-06-20T21:56:43Z'),
    ])
    expect(groups).toHaveLength(1)
    expect(at(groups, 0).fields).toHaveLength(1) // ONE diff, not two
    const field = at(at(groups, 0).fields, 0)
    expect(field.remoteValue).toBe('theirs-new') // newest by detectedAt is shown
    expect(field.entryIds.sort()).toEqual(['new:project/project_inbox.toml', 'old:project/project_inbox.toml'])
  })

  // Y3: a deleted side (no file) stays distinct from an empty file; nothing maps it to "".
  it.each([
    { name: 'deleted here', change: { field: '', remoteValue: 'theirs', deleted: 'local' as const }, local: null, remote: 'theirs', deleted: 'local' },
    { name: 'deleted on the peer', change: { field: '', localValue: 'mine', deleted: 'remote' as const }, local: 'mine', remote: null, deleted: 'remote' },
    { name: 'an empty file', change: { field: '', localValue: '', remoteValue: 'theirs' }, local: '', remote: 'theirs', deleted: null },
    { name: 'a field removed on the peer', change: { field: 'due', localValue: '"2026-06-20"', deleted: 'remote' as const }, local: '"2026-06-20"', remote: null, deleted: 'remote' },
  ])('keeps a modify/delete side distinct: $name', ({ change, local, remote, deleted }) => {
    const conflict = { ...entry('x', 'note/n.md', 'iPad', '', '', '', '2026-06-20T19:00:00Z'), fieldChanges: [change] }
    const field = at(at(groupSyncConflictsByObject([conflict]), 0).fields, 0)
    expect([field.localValue, field.remoteValue, field.deleted]).toEqual([local, remote, deleted])
  })

  it('reads a binary side as its size, never its bytes, and marks a group from before a restore (SY1, SY2)', () => {
    const binary = (size: number) => ({ blobOid: 'b'.repeat(40), size, binary: true, deleted: false })
    const conflict = { ...entry('x', 'attachment/a.png', 'iPad', '', '', '', '2026-06-20T19:00:00Z'), beforeRestore: true, fieldChanges: [{ field: '', localSide: binary(16), remoteSide: binary(2048) }] }
    const group = at(groupSyncConflictsByObject([conflict]), 0)
    expect([at(group.fields, 0).localBinary, at(group.fields, 0).remoteBinary, at(group.fields, 0).deleted, group.beforeRestore]).toEqual(['Binary file · 16 bytes', 'Binary file · 2 KB', null, true])
    expect(binaryConflictSideLabel({ blobOid: 'a'.repeat(40), size: 4, binary: false, deleted: false })).toBeNull()
  })

  it('names a side with no value "Deleted" for a whole object and "Removed" for a field, and explains a removed field so', () => {
    expect([absentConflictSideLabel(''), absentConflictSideLabel('body')]).toEqual(['Deleted', 'Removed'])
    const conflict = { ...entry('x', 'note/n.md', 'iPad', 'body', '', '', '2026-06-20T19:00:00Z'), fieldChanges: [{ field: 'body', remoteValue: 'theirs', deleted: 'local' as const }] }
    expect(buildSyncConflictExplanation(conflict).fieldChanges[0]).toMatchObject({ localValue: 'Removed', remoteValue: 'theirs' })
  })

  it('makes each copy of an object file its own group, named by its typed kind and copy path', () => {
    const copy = (copyPath: string) => ({ ...entry(`object-copy:${copyPath}`, 'task/t.toml', '', '', 'mine', copyPath, '2026-06-20T19:00:00Z'), entryKind: 'object-copy' as const, conflictCopyPath: copyPath })
    const groups = groupSyncConflictsByObject([copy('task/t 2.toml'), copy('task/t 3.toml'), entry('ipad:task/t.toml#title', 'task/t.toml', 'iPad', 'title', 'a', 'b', '2026-06-20T19:00:00Z')])
    expect(groups.map((group) => [group.copyPath, conflictGroupSummary(group)])).toEqual([
      ['task/t 2.toml', 'Copy at task/t 2.toml'],
      ['task/t 3.toml', 'Copy at task/t 3.toml'],
      [undefined, 'iPad · 1 field in conflict'],
    ])
    expect(conflictGroupExplanation(at(groups, 0))).toContain('A copy of this file is at task/t 2.toml')
    expect(conflictGroupExplanation(at(groups, 2))).toMatch(/^From iPad\./u)
  })

  it('carries the reason of an oversized text conflict to its field and says it in words (L2013)', () => {
    const conflict = { ...entry('ipad:note/n.md#$body', 'note/n.md', 'iPad', '$body', 'a', 'b', '2026-06-20T19:00:00Z'), fieldChanges: [{ field: '$body', localValue: 'a', remoteValue: 'b', reason: 'text-too-large' as const }] }
    const plain = entry('ipad:note/n.md#title', 'note/n.md', 'iPad', 'title', 'a', 'b', '2026-06-20T19:00:00Z')
    const [group] = groupSyncConflictsByObject([conflict, plain])
    expect(group?.fields.map((field) => field.reason)).toEqual(['text-too-large', undefined])
    expect(conflictFieldReasonLabel('text-too-large')).toMatch(/too large to merge/u)
    expect(conflictFieldReasonLabel(undefined)).toBe('')
  })

  it('names a dropped-fields entry, explains Restore and Discard, and shows only the lines Restore brings back (SD5, D4)', () => {
    const saved = 'format = "poutine.task.v1"\nid = "task_a"\nname = "A"\n'
    const kept = 'format = "poutine.task.v1"\nid = "task_a"\nname = "A"\npronouns = "they" # asked\n\n[plugin]\nmode = "x"\n'
    const conflict = { ...entry('dropped-fields:task/t.toml', 'task/t.toml', "Fields Poutine doesn't use were removed", '', saved, kept, '2026-06-20T19:00:00Z'), entryKind: 'dropped-fields' as const }
    const groupSource = groupSyncConflictsByObject([conflict, entry('ipad:task/t.toml#name', 'task/t.toml', 'iPad', 'name', 'a', 'b', '2026-06-20T19:00:00Z')])
    const group = at(groupSource, 0)
    const sync = at(groupSource, 1)
    expect([group.droppedFields, sync.droppedFields]).toEqual([true, undefined])
    expect(conflictGroupSummary(group)).toBe("Fields Poutine doesn't use were removed")
    expect(conflictGroupExplanation(group)).toBe("Fields Poutine doesn't use were removed from task/t.toml when it was saved. Restore writes them back into the file; Discard keeps the file as saved.")
    expect(droppedFieldsRemovedLines(group)).toEqual(['pronouns = "they" # asked', '[plugin]', 'mode = "x"'])
    expect(droppedFieldsRemovedLines(sync)).toEqual([])
  })

  it('flags an entry that needs a re-sync in the list and explains why neither side can be kept (S4)', () => {
    const group = at(groupSyncConflictsByObject([{ ...entry('ipad:note/n.md', 'note/n.md', 'iPad', '', '', '', '2026-06-20T19:00:00Z'), needsResync: true }]), 0)
    expect(group.needsResync).toBe(true)
    expect(conflictGroupSummary(group)).toBe(`iPad · 1 field in conflict · ${conflictNeedsResyncLabel}`)
    expect(conflictGroupExplanation(group)).toContain('neither can be kept yet. Sync with iPad again')
    const plain = at(groupSyncConflictsByObject([entry('ipad:note/m.md', 'note/m.md', 'iPad', '', 'a', 'b', '2026-06-20T19:00:00Z')]), 0)
    expect([plain.needsResync, conflictGroupSummary(plain)]).toEqual([false, 'iPad · 1 field in conflict'])
  })

  it('explains a whole-object entry (field "") with its diff text', () => {
    const conflict = entry('object-copy:task/t 2.toml', 'task/t.toml', 'Copy of a file', '', 'mine', 'copy', '2026-06-20T19:00:00Z')
    expect(buildSyncConflictExplanation(conflict).fieldChanges).toEqual([expect.objectContaining({ field: '', localValue: 'mine', remoteValue: 'copy' })])
  })

  it('does NOT fold across genuinely different (different-named) devices', () => {
    const groups = groupSyncConflictsByObject([
      entry('a:task/t1.toml', 'task/t1.toml', 'iPad', '', 'mine', 'ipad-value', '2026-06-20T19:00:00Z'),
      entry('b:task/t1.toml', 'task/t1.toml', 'iPhone', '', 'mine', 'iphone-value', '2026-06-20T19:00:00Z'),
    ])
    expect(groups).toHaveLength(2)
    expect(groups.map((g) => g.device).sort()).toEqual(['iPad', 'iPhone'])
  })

  it('keeps genuinely distinct fields of the same object separate', () => {
    const groups = groupSyncConflictsByObject([
      entry('a', 'task/t1.toml', 'iPad', 'title', 'x', 'y', '2026-06-20T19:00:00Z'),
      entry('b', 'task/t1.toml', 'iPad', 'status', 'open', 'done', '2026-06-20T19:00:00Z'),
    ])
    expect(groups).toHaveLength(1)
    expect(at(groups, 0).fields.map((f) => f.field).sort()).toEqual(['status', 'title'])
  })
})

describe('resolutionUndoRevision (undo never restores an older version than the resolution kept)', () => {
  const resolvedAt = Date.parse('2026-10-18T10:00:00.000Z')
  const history = (newest: string) => [
    { revision: 'r2', committedAt: newest },
    { revision: 'r1', committedAt: '2026-10-17T09:00:00.000Z' },
  ]

  it('restores the version before the resolution commit', () => {
    expect(resolutionUndoRevision(history('2026-10-18T10:00:00.500Z'), resolvedAt)).toBe('r1')
  })

  it('restores nothing when the resolution made no commit of the object (it waits for its merge)', () => {
    expect(resolutionUndoRevision(history('2026-10-18T08:00:00.000Z'), resolvedAt)).toBeNull()
    expect(resolutionUndoRevision([{ revision: 'r1', committedAt: '2026-10-18T10:00:01.000Z' }], resolvedAt)).toBeNull()
  })
})

describe('held deletion reviews (Y2)', () => {
  it('lists one review per peer hold with its sorted paths and says "<Device> deleted N of M files"', () => {
    const review = at(heldDeletionReviews([{ id: 'ipad', device: 'ipad', files: { 'note/b.md': 'd2', 'note/a.md': 'd1' }, vaultFileCount: 12, heldAt: '2026-06-20T19:00:00.000Z' }], '/vault'), 0)
    expect(review).toMatchObject({ key: '/vault\u0000ipad', vaultRoot: '/vault', id: 'ipad', deviceId: 'ipad', paths: ['note/a.md', 'note/b.md'] })
    expect(heldDeletionSummary(review, "Alex's iPad")).toBe("Alex's iPad deleted 2 of 12 files")
  })
})

describe('conflictFieldLabel for a chat', () => {
  it('a chat conflict says Name for title', () => {
    expect(conflictFieldLabel('chat/chat_a1.json', 'title')).toBe('Name')
    expect(conflictFieldLabel('chat/chat_a1.json', 'someOtherField')).toBe('Some Other Field')
  })
})
