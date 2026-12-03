import { describe, expect, it } from 'vitest'
import { crossedIpcRejection } from '../test/ipcCrossing'
import { throwIfMutationFailed } from '../domain/mutationReportOutcome'
import { errorMessageOr } from '../domain/errors'
import { errorCode } from '../domain/errorText/errorCore'
import { appErrorText, appErrorCodes, type AppErrorCode } from '../domain/appNotices'
import { appErrorCodeEntry, appErrorDetailEntry, appErrorEntry, vaultSetupFailedEntry, vaultWriteErrorEntry, vaultWriteFailureEntry } from './vaultFileErrorMessage'
import { VaultSaveConflictError } from './vaultSaveErrors'

/** What the preload invoke wrapper delivers for a `channel` handler that threw `message` with errno `code`. */
const viaIpc = (code: string, message: string, channel = 'vault:writeFileIfUnchanged') =>
  Object.assign(new Error(message), { code, ipcChannel: channel })
/** The tray text of a failed save of a `kind` object: what the entry says once the copy owner has made it. */
const writeText = (error: unknown, kind: string) => appErrorText(vaultWriteErrorEntry('note/a.md', error, 'object-save-failed', kind))
const fsError = (code: string, message: string) => Object.assign(new Error(message), { code })

describe('vaultWriteErrorText (chaos: file-system faults reach the user as clear text)', () => {
  it.each([
    [viaIpc('ENOSPC', "ENOSPC: no space left on device, open '/v/.poutine/tmp/1-a.md.poutine-tmp'"), /disk is full.*not changed.*\(ENOSPC\)$/su],
    [viaIpc('EDQUOT', 'EDQUOT: disk quota exceeded, write'), /disk is full.*\(EDQUOT\)$/su],
    [viaIpc('EROFS', "EROFS: read-only file system, open '/v/note/a.md'"), /read-only right now.*not changed.*\(EROFS\)$/su],
    [viaIpc('EACCES', "EACCES: permission denied, access '/v/note/a.md'"), /not allowed to write.*Get Info on a Mac.*\(EACCES\)$/su],
    [viaIpc('EPERM', 'EPERM: operation not permitted, rename'), /not allowed to write.*\(EPERM\)$/su],
    [viaIpc('ENOTDIR', "ENOTDIR: not a directory, mkdir '/v/task/x'"), /folder this change goes into.*\(ENOTDIR\)$/su],
    [viaIpc('EIO', 'EIO: i/o error, write'), /disk reported an error.*\(EIO\)$/su],
  ])('%s', (error, expected) => {
    expect(writeText(error, 'task')).toMatch(expected)
  })

  it('maps the same faults from a local write (no IPC channel) by their code, never their text, and passes other errors through', () => {
    expect(writeText(fsError('ENOSPC', 'ENOSPC: no space left on device, write'), 'task')).toMatch(/disk is full/u)
    expect(writeText(new Error('ENOSPC: no space left on device, write'), 'task')).toBe('ENOSPC: no space left on device, write')
    expect(writeText(new Error('The file changed on disk.'), 'task')).toBe('The file changed on disk.')
    expect(writeText('nope', 'task')).toBe('Unable to save task.')
  })

  it('never reads a failure of an IPC call that is not a vault file call as a failed save (IN1)', () => {
    expect(writeText(viaIpc('ENOTDIR', 'spawn ENOTDIR', 'app:readGitBranch'), 'task')).toBe('spawn ENOTDIR')
  })

  it('maps a vault queue write that crossed the IPC transport and came back through a mutation report (m105)', () => {
    // The page's bridge decodes main's rejection; the coordinator records its message in
    // the report; the orchestrator rethrows the report as a plain Error and records the entry.
    const crossed = crossedIpcRejection('vault:writeFileIfUnchanged', Object.assign(new Error("EACCES: permission denied, access '/v/note/a.md'"), { code: 'EACCES' }))
    let rethrown: unknown
    try {
      throwIfMutationFailed({ ok: false, failed: [{ error: { message: errorMessageOr(crossed, 'Object mutation failed.'), code: errorCode(crossed) } }], unreconciledObjectIds: [] })
    } catch (error) {
      rethrown = error
    }
    expect(writeText(crossed, 'note')).toMatch(/^Poutine is not allowed to write this file.*\(EACCES\)$/su)
    expect(vaultWriteErrorEntry('note/a.md', rethrown, 'object-save-failed', 'note')).toEqual({ code: 'object-save-failed', subject: { path: 'note/a.md', kind: 'note' }, cause: { errno: 'EACCES' } })
  })

  it('decides by the errno code the transport carried, whatever the message says', () => {
    const crossed = crossedIpcRejection('vault:writeFileIfUnchanged', Object.assign(new Error('the volume refused the write'), { code: 'EROFS' }))
    expect(writeText(crossed, 'note')).toMatch(/read-only right now.*\(EROFS\)$/su)
  })

  it('builds the entry for a failed save a mutation report carries, and for a failure that is not a write (X6)', () => {
    expect(appErrorText(vaultWriteFailureEntry('task/t.md', { message: 'ENOSPC: no space left on device, write', code: 'ENOSPC' }))).toMatch(/disk is full.*\(ENOSPC\)$/su)
    expect(appErrorText(vaultWriteFailureEntry('task/t.md', { message: 'ENOSPC: no space left on device, write' }))).toBe('ENOSPC: no space left on device, write')
    expect(vaultWriteFailureEntry('task/t.md', { message: 'The file changed on disk.' })).toEqual({ code: 'vault-write-failed', subject: { path: 'task/t.md' }, cause: { detail: 'The file changed on disk.' } })
    expect(appErrorText(appErrorEntry('Transcript', new Error("EACCES: permission denied, open '/mic'"), 'audio-transcribe-failed'))).toBe("EACCES: permission denied, open '/mic'")
    expect(appErrorText(appErrorEntry('Transcript', 'nope', 'audio-transcribe-failed'))).toBe('Unable to transcribe audio.')
  })

  it('keeps the conflict text with the only copy of the edit', () => {
    const conflict = new VaultSaveConflictError(
      { kind: 'person', objectId: 'p', path: 'p.toml', unrecordedEdit: 'name: Smithers' },
      'Changed.',
    )
    expect(writeText(conflict, 'person')).toBe('Changed.\n\nYour in-app version (copy it before dismissing this notice):\n\nname: Smithers')
  })
})

describe('app error entries carry a code, not a sentence (NC-6)', () => {
  /** What the tray said before AppErrorEntry became a code entry, per code with no slot: the words must not change. */
  it.each<[AppErrorCode, string]>([
    ['browser-extension-installer-open-failed', 'Unable to open browser extension installer.'],
    ['browser-extension-target-open-failed', 'Unable to open browser extension target.'],
    ['share-extension-settings-open-failed', 'Unable to open Mac share extension settings.'],
    ['restart-app-failed', 'Unable to restart Poutine.'],
    ['server-unreachable', 'Unable to reach the server.'],
    ['reindex-failed', 'Unable to reindex the vault.'],
    ['current-user-save-failed', 'Unable to save current user.'],
    ['card-save-failed', 'Unable to save card.'],
    ['card-review-save-failed', 'Unable to save review.'],
    ['card-review-card-missing', 'This card no longer exists; the review was not saved.'],
    ['card-review-card-unreadable', 'The card could not be read; the review was not saved.'],
    ['study-record-save-failed', 'Unable to save study record.'],
    ['study-notebook-save-failed', 'Unable to save study notebook.'],
    ['study-up-next-save-failed', 'Unable to save Up next.'],
    ['study-listening-position-save-failed', 'Unable to save the listening position.'],
    ['study-record-unreadable', 'Unable to read the study record; nothing was saved.'],
    ['learn-index-not-ready', "Learn can't check its existing objects until the vault index is ready; nothing was saved."],
    ['learn-explanation-save-failed', 'Unable to save your explanation.'],
    ['learn-confusing-note-save-failed', 'Unable to save the confusing passages note.'],
    ['learn-activity-save-failed', 'Unable to save Learn activity.'],
    ['learn-pack-install-failed', 'Unable to install the pack.'],
    ['speech-recognition-start-failed', 'Unable to start speech recognition.'],
    ['speech-recognition-stop-failed', 'Unable to stop speech recognition.'],
    ['live-transcript-start-failed', 'Unable to start live transcript.'],
    ['live-transcript-stop-failed', 'Unable to stop live transcript.'],
    ['live-transcript-chunk-failed', 'Unable to transcribe live audio chunk.'],
    ['audio-recording-start-failed', 'Unable to start audio recording.'],
    ['audio-transcribe-failed', 'Unable to transcribe audio.'],
    ['low-confidence-transcript', 'Ignored low-confidence transcript.'],
    ['live-transcript-vault-closed', 'The vault closed before the last recorded audio was transcribed, so that text was not added.'],
    ['live-transcript-unfinished', 'The last recorded audio was still being transcribed when recording stopped; its text was not added.'],
    ['apple-speech-unavailable', 'Apple Speech is unavailable in this build.'],
    ['audio-transcript-unavailable', 'Audio transcript is unavailable in this build.'],
    ['stop-live-before-dictating', 'Stop the live transcript before dictating.'],
    ['vault-not-open', 'This vault is not open on this device.'],
    ['note-merge-edit-blocked', "Unable to merge notes: a note being merged has an edit that can't be saved yet."],
    ['note-merge-survivor-missing', 'Unable to merge notes: survivor is missing from workspace state.'],
    ['person-merge-survivor-missing', 'Unable to merge people: survivor is missing from workspace state.'],
    ['task-merge-survivor-missing', 'Unable to merge tasks: survivor is missing from workspace state.'],
  ])('%s says what it always said', (code, sentence) => {
    expect(appErrorText(appErrorCodeEntry(code, 'a/path'))).toBe(sentence)
  })

  it('fills the slots of the codes that have one, and shows another owner\'s text as it is', () => {
    expect(appErrorText(appErrorCodeEntry('object-save-failed', 'note/a.md', { kind: 'note' }))).toBe('Unable to save note.')
    expect(appErrorText(appErrorCodeEntry('page-row-create-failed', 'paper/p.md', { kind: 'task' }))).toBe('Unable to create task from page row.')
    expect(appErrorText(appErrorCodeEntry('note-merge-images-failed', 'note/assets/n', { detail: 'disk full' }))).toBe('Unable to merge notes: their images could not be copied (disk full).')
    expect(appErrorText(appErrorCodeEntry('note-clone-images-failed', 'note/assets/n', { detail: 'disk full' }))).toBe("The clone's images could not be copied: disk full")
    expect(appErrorText(appErrorDetailEntry('note/a.md', 'This was deleted or moved outside Poutine.'))).toBe('This was deleted or moved outside Poutine.')
    expect(appErrorText(appErrorCodeEntry('low-confidence-transcript', 'Transcript', { detail: 'Microphone busy.' }))).toBe('Microphone busy.')
    expect(appErrorText(vaultSetupFailedEntry(new Error('boom')))).toBe('Unable to load or create the local Poutine vault: boom')
    expect(appErrorText(vaultSetupFailedEntry(fsError('ENOSPC', 'x')))).toMatch(/^Unable to load or create the local Poutine vault: .*disk is full.*\(ENOSPC\)$/su)
    expect(appErrorText(vaultSetupFailedEntry('nope'))).toBe('Unable to load or create the local Poutine vault: the vault could not be opened')
  })

  it('has a row for every code (a code with no words fails to compile; this keeps an empty row out)', () => {
    for (const code of appErrorCodes) expect(appErrorText({ code, subject: { path: 'p', kind: 'note' } }).length).toBeGreaterThan(0)
  })
})
