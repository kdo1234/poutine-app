import { captureFailureMessage } from './permissions'

/** What a capture row's status reads (a `QuickCaptureRow` has all of it). */
export type QuickCaptureStatusRow = {
  state: 'recording' | 'pending' | 'saved' | 'failed'
  target: string
  hasAudio: boolean
  notice?: string
  lastError?: string
  /** The code of a failure the renderer words itself (`permission-<kind>`, `out-of-space`). */
  lastErrorCode?: string
}

/** Human status for a capture row in the pending list. */
export function quickCaptureStatusLabel(row: QuickCaptureStatusRow): string {
  if (row.state === 'recording') return 'Recording…'
  if (row.state === 'saved') {
    const saved = row.target === 'note' ? 'Saved as a note' : row.target === 'source' ? 'Saved as a link' : 'Saved as a task'
    // Saved somewhere other than the Capture vault (that vault is gone): the row says where.
    return row.notice ? `${saved}. ${row.notice}` : saved
  }
  if (row.state === 'failed') {
    // The native sentence already says the recording is still on the phone and what to tap.
    if (row.lastErrorCode === 'asset-missing' && row.lastError) return row.lastError
    // A code the renderer words itself wins over the stored native text.
    const worded = captureFailureMessage(row.lastErrorCode)
    if (worded) return `Not saved yet: ${worded}`
    return row.lastError ? `Not saved yet: ${row.lastError}` : 'Not saved yet — will retry'
  }
  // Waiting for its vault (it can't be opened yet): the row says why.
  if (row.notice) return row.notice
  if (row.hasAudio) return 'Waiting to transcribe'
  return 'Waiting to save'
}
