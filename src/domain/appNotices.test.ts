import { describe, expect, it } from 'vitest'
import { noticeCodes } from '../platform/noticeChannel'
import { knownWriteFailureCopy, mainNoticeInput, noticeCopy } from './appNotices'
import { appNoticeDetailsText, appNoticeMessage, deleteBlockedNotice, linkCopiedNotice, linkedCheckboxLineRemovedNotice, noteExportFailedNotice, noteShareCopiedNotice, noteShareFailedNotice, queuedWriteFailedNotice, restoreRecoveredNotice, routineApprovalExpiredNotice, trayNotices, vaultFileErrorNotice, vaultReadErrorNotice, vaultReadErrorSummaryKey, unrelatedHistoryQuestionNotice, vaultCommitHealthNotice, withNotice, withoutNotice, type UnrelatedHistoryCause } from './appNotices'
import { commitFailureReason, failedCommitHealth } from './vaultCommitHealth'
import { vaultCommitNoticeKey } from './vaultNoticeKeys'
import { restoreLeftoversVaultPath, vaultRestoreLeftovers } from './vaultWatch'

import { yamlNoteRefusal } from './tomlReader'
import { at } from '../test/at';

describe('app notices (X6 model, SD3)', () => {
  it('replaces a notice by its key and resolves it by its key', () => {
    const first = vaultCommitHealthNotice('/v', { state: 'failed', reason: 'disk full' })
    const second = vaultCommitHealthNotice('/v', { state: 'retrying', attempt: 2, nextAt: 4000, reason: 'disk full' })
    if (!first || !second) throw new Error('expected notices')
    const shown = withNotice(withNotice([], { ...first, ref: 'a-1' }), { ...second, ref: 'a-2' })
    expect(shown).toEqual([{ ...second, ref: 'a-2' }])
    expect(withoutNotice(shown, vaultCommitNoticeKey('/v'))).toEqual([])
    expect(withoutNotice(shown, 'other')).toBe(shown)
  })

  it('says history is not being saved, with the reason and a Retry, and shows nothing when it is', () => {
    expect(vaultCommitHealthNotice('/v', { state: 'ok' })).toBeNull()
    expect(vaultCommitHealthNotice('/v', { state: 'retrying', attempt: 2, nextAt: 4000, reason: 'disk full' })).toEqual({
      key: 'vault-commits:/v',
      noticeClass: 'operation',
      title: "History isn't being saved",
      message: "History isn't being saved: disk full.",
      countdown: { at: 4000, template: 'Poutine tries again in {seconds} s (attempt 2).', elapsed: 'Poutine is trying again (attempt 2).' },
      action: { kind: 'retry-vault-commits', root: '/v', label: 'Retry' },
    })
  })

  it.each([
    [0, "History isn't being saved: disk full. Poutine tries again in 4 s (attempt 2)."],
    [1500, "History isn't being saved: disk full. Poutine tries again in 3 s (attempt 2)."],
    [3999, "History isn't being saved: disk full. Poutine tries again in 1 s (attempt 2)."],
    [4000, "History isn't being saved: disk full. Poutine is trying again (attempt 2)."],
  ])('counts the retry down: at %i ms it reads %s', (now, text) => {
    const notice = vaultCommitHealthNotice('/v', { state: 'retrying', attempt: 2, nextAt: 4000, reason: 'disk full' })
    if (!notice) throw new Error('expected a notice')
    expect(appNoticeMessage(notice, now)).toBe(text)
  })

  it('copies the title, the ref and the details (or the message) as Copy details; a refused delete is an operation notice', () => {
    const blocked = deleteBlockedNotice('This project still has tasks.')
    expect(blocked).toMatchObject({ noticeClass: 'operation', title: "Can't delete this", message: 'This project still has tasks.' })
    expect(appNoticeDetailsText({ ...blocked, ref: 'k2f8-e' })).toBe("Can't delete this\nRef k2f8-e\nThis project still has tasks.")
    expect(appNoticeDetailsText({ ...blocked, ref: 'k2f8-e', details: 'raw' })).toBe("Can't delete this\nRef k2f8-e\nraw")
  })

  it('S18f: a vault open that settled an interrupted restore names the leftovers folder, with Show Leftovers only where files can be revealed', () => {
    const leftovers = { folder: '/v/.poutine/restore-leftovers/2026-10-25', count: 2 }
    expect(vaultRestoreLeftovers({ ok: true, restoreLeftovers: leftovers })).toEqual(leftovers)
    for (const watch of [{ ok: true as const }, { ok: true as const, restoreLeftovers: { ...leftovers, count: 0 } }, { ok: false as const, reason: 'io' as const }, undefined]) {
      expect(vaultRestoreLeftovers(watch)).toBeNull()
    }
    expect(restoreLeftoversVaultPath('/v/', leftovers.folder)).toBe('.poutine/restore-leftovers/2026-10-25')
    expect(restoreLeftoversVaultPath('/v', '/vault/.poutine/x')).toBeNull()
    const notice = restoreRecoveredNotice('/v', leftovers, '.poutine/restore-leftovers/2026-10-25')
    expect(notice).toMatchObject({ key: 'restore-recovered:/v', noticeClass: 'vault-file', action: { kind: 'reveal-vault-file', root: '/v', path: '.poutine/restore-leftovers/2026-10-25', label: 'Show Leftovers' } })
    expect(notice.message).toContain('moved 2 files that were in the way to /v/.poutine/restore-leftovers/2026-10-25')
    expect(restoreRecoveredNotice('/v', leftovers).action).toBeUndefined()
  })

  it('takes the first git line as the reason and gives up after the bounded retries', () => {
    expect(commitFailureReason(new Error('fatal: pathspec did not match.\n\nmore'))).toBe('pathspec did not match')
    // A lock another git holds (SD4 keeps it): the retry says so.
    expect(commitFailureReason(new Error("fatal: Unable to create '/v/.git/index.lock': File exists.\n\nAnother git process seems to be running"))).toBe('another git program is using this vault (.git/index.lock)')
    expect(commitFailureReason("fatal: cannot lock ref 'HEAD': Unable to create '/v/.git/refs/heads/main.lock': File exists.")).toBe('another git program is using this vault (.git/refs/heads/main.lock)')
    expect(commitFailureReason(null)).toBe('the commit failed')
    expect(failedCommitHealth(8, 'x', 0)).toEqual({ state: 'retrying', attempt: 8, nextAt: 60000, reason: 'x' })
    expect(failedCommitHealth(9, 'x', 0)).toEqual({ state: 'failed', reason: 'x' })
  })

  it.each<[UnrelatedHistoryCause, string]>([
    ['restoredHere', 'This vault was restored from a backup as a new history, and Travel iPad still has the vault as it was before.'],
    ['restoredOnPeer', "Travel iPad's copy of this vault was restored from a backup as a new history that shares nothing with this device's."],
    ['startedOver', "Travel iPad's copy of this vault and this device's no longer share any history: one of them was started over."],
  ])('SY6: the %s question names the peer by its paired name, never "another device"', (cause, why) => {
    const notice = unrelatedHistoryQuestionNotice('/vault', { id: 'peer-1', deviceName: 'Travel iPad', cause, declined: false })
    expect(notice.message).toBe(`${why} Sync with Travel iPad is paused until you choose. Keep this device's vault, or use Travel iPad's: that replaces the notes on this device.`)
    expect(notice.details).toBe(`${why}\nDevice: Travel iPad (peer-1)\nVault: /vault`)
    expect(notice.secondaryAction?.label).toBe("Use Travel iPad's")
    expect(`${notice.message} ${notice.details}`).not.toMatch(/another device|other device/iu)
  })

  it('SY6: a declined question says sync stays paused by that choice and offers only to ask again', () => {
    const notice = unrelatedHistoryQuestionNotice('/vault', { id: 'peer-1', deviceName: 'Travel iPad', cause: 'startedOver', declined: true })
    expect(notice.key).toBe('unrelated-history:/vault:peer-1')
    expect(notice.message).toBe("Travel iPad's copy of this vault and this device's no longer share any history: one of them was started over. You kept this device's vault, so sync with Travel iPad stays paused. Ask again to choose once more: the next sync with Travel iPad asks.")
    expect(notice.action).toEqual({ kind: 'answer-unrelated-history', root: '/vault', peer: 'peer-1', decision: 'askAgain', label: 'Ask Again' })
    expect(notice.secondaryAction).toBeUndefined()
  })

  it('FORK-CHOICE: a forked question offers to keep the held changes or use the peer\'s new history, summing up each side', () => {
    const notice = unrelatedHistoryQuestionNotice('/vault', {
      id: 'peer-1', deviceName: 'Travel iPad', cause: 'forked', declined: false,
      localSide: { commits: 1, fileCount: 7, files: ['a.toml', 'b.toml', 'c.toml', 'd.toml', 'e.toml'] },
      incomingSide: { commits: 2, fileCount: 1, files: ['f.toml'] },
    })
    const why = "Travel iPad's history was rolled back or rewritten past the changes this device holds for an unresolved conflict with it."
    const sides = "Held here: 1 change to 7 files: a.toml, b.toml, c.toml, d.toml, e.toml, …. Travel iPad's new history: 2 changes to 1 file: f.toml."
    expect(notice.message).toBe(`${why} ${sides} Keep the held changes (Travel iPad gets them once you resolve the conflict), or use Travel iPad's new history, which drops them from the conflict.`)
    expect(notice.details).toBe(`${why}\nDevice: Travel iPad (peer-1)\nVault: /vault\n${sides}`)
    expect(notice.action).toEqual({ kind: 'answer-unrelated-history', root: '/vault', peer: 'peer-1', decision: 'keepLocal', label: 'Keep Held Changes' })
    expect(notice.secondaryAction).toEqual({ kind: 'answer-unrelated-history', root: '/vault', peer: 'peer-1', decision: 'keepIncoming', label: "Use Travel iPad's" })
  })

  it('FORK-CHOICE-2: a kept forked question is informational and offers only to ask again', () => {
    const side = { commits: 1, fileCount: 1, files: ['f.toml'] }
    const notice = unrelatedHistoryQuestionNotice('/vault', { id: 'peer-1', deviceName: 'Travel iPad', cause: 'forked', declined: true, localSide: side, incomingSide: side })
    expect(notice).toMatchObject({ key: 'unrelated-history:/vault:peer-1', noticeClass: 'info', title: 'Held changes kept' })
    expect(notice.message).toBe("You kept the changes held here for the conflict with Travel iPad; Travel iPad's new history is kept aside. Ask again to choose once more: the next sync with Travel iPad asks.")
    expect(notice.details).toContain("Held here: 1 change to 1 file: f.toml. Travel iPad's new history: 1 change to 1 file: f.toml.")
    expect(notice.action).toEqual({ kind: 'answer-unrelated-history', root: '/vault', peer: 'peer-1', decision: 'askAgain', label: 'Ask Again' })
    expect(notice.secondaryAction).toBeUndefined()
  })

  it('a vault file error keeps the path in the message and does not title itself with the file name', () => {
    const notice = vaultFileErrorNotice({ path: 'notes/a/hello.md', message: 'disk full' })
    expect(notice).toMatchObject({
      noticeClass: 'vault-file',
      title: 'Error',
      message: 'notes/a/hello.md\ndisk full',
    })
    expect(notice.title).not.toContain('hello.md')
    expect(notice.key).toContain('notes/a/hello.md')
    expect(notice.key).toContain('disk full')
  })

  it('D11: a note with a YAML header is an ordinary refusal: the notice names the cause and opens the raw file', () => {
    const cause = `${yamlNoteRefusal}; Poutine notes have a TOML (+++) header.`
    const notice = vaultReadErrorNotice('/v', 'notes/My Idea.md', cause)
    expect(notice).toMatchObject({ title: "Couldn't read My Idea.md", action: { kind: 'show-raw-file', path: '/v/notes/My Idea.md' } })
    expect(notice.message).toContain(cause)
  })

  it('FR55: two or more unreadable files fold into one tray notice, and one stays its own', () => {
    const own = (path: string) => ({ ...vaultReadErrorNotice('/v', path, 'Bad TOML.'), ref: 'r' })
    const other = { ...deleteBlockedNotice('has 1 subtask'), ref: 'o' }
    const one = [own('task/a.toml'), other]
    expect(trayNotices(one)).toBe(one)

    const shown = trayNotices([own('task/a.toml'), other, own('task/b.toml'), own('note/c.md')])
    expect(shown.map((notice) => notice.key)).toEqual([vaultReadErrorSummaryKey, other.key])
    expect(at(shown, 0).title).toBe("3 files couldn't be read")
  })

  it('FR91: an expired routine approval names the routine and each skipped write', () => {
    const notice = routineApprovalExpiredNotice('/v', { routineId: 'routine_1', routineName: 'Nightly tidy' }, ['Delete an object (Old plan)', 'Update an object (Plan)'])
    expect(notice.message).toBe('The routine "Nightly tidy" asked to make 2 writes and nobody answered within 2 minutes, so they were skipped: Delete an object (Old plan), Update an object (Plan). Its report lists them.')
  })

  it('says an approved morning write was not saved', () => {
    const notice = queuedWriteFailedNotice('Delete an object', "Couldn't save the approved write. The vault is not open for chat writes.")
    expect(notice).toMatchObject({
      key: 'queued-write-failed:Delete an object',
      noticeClass: 'operation',
      oneOff: true,
      title: "An approved write wasn't saved",
      message: "Delete an object. Couldn't save the approved write. The vault is not open for chat writes.",
    })
    expect(queuedWriteFailedNotice('', 'Unable to save.').message).toBe('Unable to save.')
  })
})

describe('note share notices (X14)', () => {
  it('says the note was copied, and a failed share does not quote an error', () => {
    expect(noteShareCopiedNotice()).toMatchObject({ noticeClass: 'info', title: 'Copied to clipboard', message: 'Copied to clipboard', oneOff: true })
    expect(linkCopiedNotice()).toMatchObject({ noticeClass: 'info', title: 'Link copied', message: 'Link copied', oneOff: true })
    expect(noteShareFailedNotice()).toMatchObject({ noticeClass: 'operation', title: 'The note could not be shared', message: 'The note could not be shared.', oneOff: true })
    expect(noteExportFailedNotice('print').message).toBe('The note could not be printed.')
    expect(noteExportFailedNotice('pdf').message).toBe('The note could not be saved as a PDF.')
    expect(noteExportFailedNotice('markdown').message).toBe('The note could not be exported.')
    expect(noteExportFailedNotice('pdf').message).not.toMatch(/error|ENOENT|\/tmp/u)
  })
})

describe('linked checkbox notices', () => {
  it('says a deleted linked line kept its task, with Delete task too and Undo (TIN9)', () => {
    expect(linkedCheckboxLineRemovedNotice(['task_milk'])).toEqual({
      key: 'linked-line-kept',
      noticeClass: 'info',
      title: 'Task kept in Tasks',
      message: 'Task kept in Tasks · Delete task too · Undo',
      action: { kind: 'delete-linked-tasks', taskIds: ['task_milk'], label: 'Delete task too' },
      secondaryAction: { kind: 'undo-linked-line', label: 'Undo' },
      oneOff: true,
    })
  })
})

describe('notice copy (notice channel, one table)', () => {
  it.each(noticeCodes)('%s has its own sentence and a generic line for an unknown cause', (code) => {
    const generic = noticeCopy(code)
    expect(generic.length).toBeGreaterThan(10)
    expect(noticeCopy(code, 'NOT_A_REAL_CAUSE')).toBe(generic)
    expect(mainNoticeInput({ key: 'k', code }, { canRevealFile: false }).message).toBe(generic)
  })

  it('gives the codes that write a file the clear errno copy', () => {
    expect(noticeCopy('quick-entry-failed', 'ENOSPC')).toBe(knownWriteFailureCopy('ENOSPC'))
    expect(noticeCopy('send-to-inbox-failed', 'EROFS')).toContain('read-only')
    expect(noticeCopy('agent-run-failed', 'ENOSPC')).not.toContain('disk is full')
    expect(mainNoticeInput({ key: 'k', code: 'quick-entry-failed', cause: 'EACCES' }, { canRevealFile: false }).message).toContain('not allowed to write')
  })
})
