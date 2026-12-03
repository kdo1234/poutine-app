import { describe, expect, it } from 'vitest'
import { gitRemoteConflictEvents, isGitRemoteConflictCommand, type GitRemoteConflictDeps, type GitRemoteConflictRequest } from './gitRemoteConflicts'
import { conflictInboxUsesGitRemote } from './platform/desktopFeatures'

function deps(answer: { status: string; message: string; payload?: unknown }) {
  const log: string[] = []
  const requests: GitRemoteConflictRequest[] = []
  const owner: GitRemoteConflictDeps = {
    deviceId: () => 'device-1',
    deviceName: () => 'Desk',
    withRepoLock: async (repoPath, run) => {
      log.push(`lock ${repoPath}`)
      try {
        return await run()
      } finally {
        log.push('unlock')
      }
    },
    run: async (request) => {
      log.push(`run ${request.command}`)
      requests.push(request)
      return answer
    },
  }
  return { owner, log, requests }
}

const complete = (payload: unknown) => ({ status: 'complete', message: '', payload })

describe('conflict commands through PoutineGitRemote (Linux, Windows)', () => {
  it('is how Linux and Windows read the inbox; the Mac keeps its helper', () => {
    expect([conflictInboxUsesGitRemote('linux'), conflictInboxUsesGitRemote('win32'), conflictInboxUsesGitRemote('darwin')]).toEqual([true, true, false])
    expect(isGitRemoteConflictCommand('resolve_conflict_group')).toBe(true)
    expect(isGitRemoteConflictCommand('remote_sync_now')).toBe(false)
  })

  it('lists under the repo write lock and answers the helper’s event, tagged with the command and vault', async () => {
    const listing = { conflicts: [{ id: 'c1' }], heldDeletions: [], unrelatedHistories: [{ id: 'q1' }] }
    const { owner, log } = deps(complete(listing))
    expect(await gitRemoteConflictEvents({ id: 'cmd', command: 'list_conflicts', repoPath: '/vault' }, owner)).toEqual([
      { kind: 'conflicts', commandId: 'cmd', repoPath: '/vault', conflictEntries: listing.conflicts, heldDeletions: [], unrelatedHistories: listing.unrelatedHistories },
    ])
    expect(log).toEqual(['lock /vault', 'run list_conflicts', 'unlock'])
  })

  it('passes each answer through and reports resolved, updated and removed paths as the helper does', async () => {
    const resolve = deps(complete({ events: [{ kind: 'resolved', id: 'c1', decision: 'keepLocal', objectPath: 'task/a.toml' }, { kind: 'updated', id: 'c2', decision: 'merge' }] }))
    const resolutions = [{ id: 'c1', decision: 'keepLocal' as const }]
    expect(await gitRemoteConflictEvents({ id: 'r', command: 'resolve_conflict_group', repoPath: '/vault', resolutions }, resolve.owner)).toEqual([
      { kind: 'sync_conflict_resolved', commandId: 'r', repoPath: '/vault', conflictId: 'c1', conflictDecision: 'keepLocal', objectPath: 'task/a.toml' },
      { kind: 'sync_conflict_updated', commandId: 'r', repoPath: '/vault', conflictId: 'c2', conflictDecision: 'merge' },
    ])
    expect(resolve.requests[0]).toEqual({ command: 'resolve_conflict_group', repoPath: '/vault', deviceId: 'device-1', deviceName: 'Desk', resolutions })
    const held = deps(complete({ removed: ['note/gone.md'] }))
    expect(await gitRemoteConflictEvents({ id: 'h', command: 'resolve_held_deletion', repoPath: '/vault', conflictId: 'peer', decision: 'apply' }, held.owner)).toEqual([
      { kind: 'sync_conflict_resolved', commandId: 'h', repoPath: '/vault', changedPaths: [{ path: 'note/gone.md', status: 'D' }], conflictId: 'peer', conflictDecision: 'apply' },
    ])
  })

  it.each([
    ['the command fails', { status: 'error', message: 'That conflict is gone.' }, 'That conflict is gone.'],
    ['the list has no conflicts field', complete({ heldDeletions: [], unrelatedHistories: [] }), 'The conflict inbox answered in a form this app cannot read.'],
    ['there is no answer', complete(undefined), 'The conflict inbox answered in a form this app cannot read.'],
  ])('is an error, never an empty inbox, when %s', async (_name, answer, message) => {
    const { owner } = deps(answer)
    expect(await gitRemoteConflictEvents({ id: 'x', command: 'list_conflicts', repoPath: '/vault' }, owner)).toEqual([{ kind: 'error', message, commandId: 'x', repoPath: '/vault' }])
  })

  it('does not run without a vault, and a lock that cannot be taken is an error', async () => {
    const none = deps(complete({}))
    expect(await gitRemoteConflictEvents({ id: 'n', command: 'list_conflicts' }, none.owner)).toEqual([{ kind: 'error', message: 'No vault is open.', commandId: 'n' }])
    expect(none.log).toEqual([])
    const locked = deps(complete({}))
    const events = await gitRemoteConflictEvents({ id: 'l', command: 'discard_conflict_copy', repoPath: '/vault', conflictId: 'c' }, {
      ...locked.owner,
      withRepoLock: () => Promise.reject(new Error('repo write lock timed out')),
    })
    expect(events).toEqual([{ kind: 'error', message: 'repo write lock timed out', commandId: 'l', repoPath: '/vault' }])
    expect(locked.requests).toEqual([])
  })
})
