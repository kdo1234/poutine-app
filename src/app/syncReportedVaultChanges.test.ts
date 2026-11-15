// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { syncReportedVaultChanges } from './syncReportedVaultChanges'

const summary = (changes: ReturnType<typeof syncReportedVaultChanges>) => changes?.map((change) => `${change.event} ${change.relativePath} ${change.source}`)

describe('syncReportedVaultChanges (sync is the only index trigger besides the queue, STORE-9)', () => {
  it('turns a completed sync\'s changedPaths into sync changes', () => {
    expect(summary(syncReportedVaultChanges('/vault', {
      kind: 'sync_complete',
      status: 'success',
      changedPaths: [{ path: 'task/task_a.toml', status: 'M' }, { path: 'note/note_b.md', status: 'D' }],
    }))).toEqual(['change task/task_a.toml sync', 'unlink note/note_b.md sync'])
  })

  it('refuses to guess when a completed sync does not say what it changed', () => {
    expect(syncReportedVaultChanges('/vault', { kind: 'sync_complete', status: 'success' })).toBeNull()
  })

  it('reindexes what a sync that stopped on a conflict wrote to the working tree', () => {
    expect(summary(syncReportedVaultChanges('/vault', {
      kind: 'sync_complete',
      status: 'conflict',
      changedPaths: [{ path: 'task/task_new.toml', status: 'M' }, { path: 'task/task_x.toml', status: 'M' }],
    }))).toEqual(['change task/task_new.toml sync', 'change task/task_x.toml sync'])
    expect(syncReportedVaultChanges('/vault', { kind: 'sync_complete', status: 'conflict' })).toBeNull()
  })

  it('reindexes what a failed sync says it changed, and nothing when it names nothing', () => {
    expect(summary(syncReportedVaultChanges('/vault', { kind: 'sync_complete', status: 'error', changedPaths: [{ path: 'a.toml', status: 'M' }] }))).toEqual(['change a.toml sync'])
    expect(syncReportedVaultChanges('/vault', { kind: 'sync_complete', status: 'error' })).toEqual([])
  })

  it('reindexes the object a conflict resolution rewrote', () => {
    expect(summary(syncReportedVaultChanges('/vault', { kind: 'sync_conflict_resolved', conflictId: 'c1', objectPath: 'task/task_a.toml' }))).toEqual(['change task/task_a.toml sync'])
    expect(summary(syncReportedVaultChanges('/vault', { kind: 'sync_conflict_updated', conflictId: 'c1', objectPath: 'task/task_a.toml' }))).toEqual(['change task/task_a.toml sync'])
    expect(syncReportedVaultChanges('/vault', { kind: 'sync_conflict_resolved', conflictId: 'c1' })).toEqual([])
    // "Apply deletions" (Y2) names the files it removed.
    expect(summary(syncReportedVaultChanges('/vault', { kind: 'sync_conflict_resolved', conflictId: 'peer', changedPaths: [{ path: 'note/a.md', status: 'D' }] }))).toEqual(['unlink note/a.md sync'])
  })

  it('ignores every other event', () => {
    expect(syncReportedVaultChanges('/vault', { kind: 'progress', status: 'sending' })).toEqual([])
  })
})
