/**
 * Mounted editors that hold typing they have not committed to the draft store yet
 * (MarkdownBodyEditor delays its onChange commit; see markdownCommitDelayMs). Every path that saves drafts
 * (save-all before quit, backgrounding, a vault switch, a LAN pre-sync, the test flush,
 * a save before close) first asks the editors of the objects it saves to commit, so the
 * last words typed are in the draft it saves, and a close never leaves typing behind for
 * the unmount flush to turn into an orphan draft.
 *
 * Keyed by vault and object id (APP-2); a flush by object id reaches that object's editors in
 * every vault this window shows (drafts are keyed by object id).
 */
type Entry = { vaultPath: string; objectId: string; flush: () => boolean }

const editors = new Set<Entry>()

/** Registers an editor's flush (returns whether it had a pending commit); returns the unregister function. */
export function registerPendingEditorCommit(vaultPath: string, objectId: string, flush: () => boolean): () => void {
  const entry: Entry = { vaultPath, objectId, flush }
  editors.add(entry)
  return () => { editors.delete(entry) }
}

/**
 * Commits the pending typing of the editors of `objectIds` (every mounted editor when
 * omitted), synchronously. Returns the object ids whose editor had something to commit:
 * their draft changed now, before any render shows it.
 */
export function flushPendingEditorCommits(objectIds?: Iterable<string>): Set<string> {
  const wanted = objectIds === undefined ? null : new Set(objectIds)
  const flushed = new Set<string>()
  for (const entry of [...editors]) {
    if (wanted && !wanted.has(entry.objectId)) continue
    if (entry.flush()) flushed.add(entry.objectId)
  }
  return flushed
}
