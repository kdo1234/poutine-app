import type { GitRunner } from './agentRunGit'

/** A vault's HEAD and what changed since a commit (null `changes`: unknown, so the caller rebuilds). */
export type VaultChangesSince = {
  head: string | null
  changes: Array<{ path: string; status: string }> | null
  /** Queue paths written and not committed. They are not in `changes`: the catch-up does not read them. */
  pending: readonly string[]
}

/** A catch-up read skips the queue's uncommitted paths (its batch reads them, once). */
export function changesExceptPending<T extends { path: string }>(changes: readonly T[], pending: readonly string[]): T[] {
  if (pending.length === 0) return [...changes]
  const skip = new Set(pending)
  return changes.filter((change) => !skip.has(change.path))
}

/** What a queue commit changed since the recorded commit (null: git couldn't say), and the queue's uncommitted paths read with it. */
export type VaultCommitChanges = { changes: Array<{ path: string; status: string }> | null; pending: string[] }

const NO_PENDING: { paths: readonly string[] } = { paths: [] }

/**
 * The boot's catch-up (STORE-9): what can be missing from a window's persisted index.
 *
 * Only Poutine writes the vault. A window indexes its own queue writes and every queue change
 * and sync report as they happen, so the only changes it can have missed are commits made
 * while it was not running: a sync the Mac helper (a separate process) ran with no window
 * open, a backup restore, a commit by another window or
 * instance. The index records the commit it holds every change up to; this answers the paths
 * that changed between that commit and HEAD (`git diff --name-status`). The queue's uncommitted
 * paths (`pending`) are named and left out of that diff: the queue's batch reads them, so a
 * catch-up must not (a window write between a sync report and the catch-up would be read again,
 * and again by the commit that stages it). Nothing is scanned.
 *
 * `changes` is null when there is nothing to diff from (`since` null: the index records no
 * commit) or `since` is not a commit of this repo (a restore replaced the history): the
 * caller then rebuilds the index from the files.
 */
export async function vaultChangesSince(
  runGit: GitRunner,
  root: string,
  since: string | null,
  pending: { paths: readonly string[] } = NO_PENDING,
): Promise<VaultChangesSince> {
  const headResult = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  const head = headResult.code === 0 ? headResult.stdout.trim() || null : null
  if (!since || !head) return { head, changes: null, pending: [] }
  let diff: Array<{ path: string; status: string }> = []
  if (since !== head) {
    const named = await diffNameStatus(runGit, root, since, head)
    if (!named) return { head, changes: null, pending: [] }
    diff = named
  }
  const pendingPaths = [...pending.paths]
  return { head, changes: changesExceptPending(diff, pendingPaths), pending: pendingPaths }
}

/**
 * What a queue commit changed (STORE-11): the paths that differ between `from` (the commit the
 * index records) and `head` (the commit the queue just made), so the index reads every one it
 * has not read before it records `head`. A snapshot commits every dirty path, so this can hold
 * more than the queue's own writes (paths a batch already read are not read again). Null when git can't say
 * (`from` or `head` unknown to the repo): the caller records nothing, and the next catch-up
 * from the recorded commit repairs it.
 */
export async function vaultCommitChanges(runGit: GitRunner, root: string, from: string, head: string): Promise<Array<{ path: string; status: string }> | null> {
  if (from === head) return []
  return diffNameStatus(runGit, root, from, head)
}

/** `git diff --name-status` between two commits (`D` for a deletion, else the status letter); null on failure. */
async function diffNameStatus(runGit: GitRunner, root: string, from: string, to: string): Promise<Array<{ path: string; status: string }> | null> {
  const diff = await runGit(root, ['diff', '--name-status', '--no-renames', '-z', from, to, '--'])
  if (diff.code !== 0) return null
  const changes = new Map<string, string>()
  const fields = diff.stdout.split('\0')
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const status = (fields[index] ?? '').trim()
    const path = fields[index + 1]
    if (status && path) changes.set(path, status.startsWith('D') ? 'D' : status.slice(0, 1))
  }
  return [...changes].map(([path, status]) => ({ path, status }))
}
