/**
 * Paths a LAN sync merge still waiting on conflict resolution owns, so the desktop's
 * snapshot commit leaves them alone.
 *
 * A sync that stops on an unresolved conflict keeps the peer's branch pending under
 * `refs/poutine/pending-remotes/…` and writes the merge's other changes into the working
 * tree, for the resolution commit to record with the peer as a merge parent
 * (swift/PoutineGitCore — `commitMergeResolution`). Committing those files first as a
 * plain local snapshot re-authors the peer's work and drops the merge lineage: the
 * peer's next edit of its own file then conflicts and the stale copy wins (found by the
 * multi-device soak, scripts/sync-soak.mjs). The LAN helper's own local-commit step
 * holds the same paths (LibGit2RepositoryAdapter.pathsHeldByPendingMerges); a real
 * edit of one of them is still committed by the helper at the next sync.
 */
import syncSidecars from '../shared/contracts/sync-sidecars/paths.json' with { type: 'json' }
import type { GitRunner } from './agentRunGit'
import { markdownTextLines } from '../src/domain/markdownLineEndings'

const pendingMergeRefPrefix = 'refs/poutine/pending-remotes/'

/**
 * The LAN helper's record of a branch move whose checkout may not have finished
 * (swift/PoutineGitCore PendingCheckout). A helper killed between moving `main` and
 * writing the new tree leaves the index and working tree on the old commit: a snapshot
 * then would commit the peer's files as this device's deletions. The next helper finishes
 * the checkout as its transport starts (and every helper commit does first) and removes the
 * record; the snapshot waits until then. The path is shared/contracts/sync-sidecars/paths.json.
 */
export const pendingCheckoutRelativePath = syncSidecars.pendingCheckout

/**
 * What a desktop snapshot commit may do while a sync merge is unfinished.
 * A merge in progress (`MERGE_HEAD`, or a sync's branch move whose checkout has not
 * finished, `pendingCheckoutRelativePath`) is left alone: a path-limited commit is refused
 * during a merge, a full commit would finish it and drop the peer parent, and a commit
 * before the checkout finishes records the peer's files as deletions.
 * Otherwise the snapshot commits only its own paths, after the merge-held paths are
 * taken back out of the index (the worktree stays) so they cannot ride into the snapshot.
 */
export type SnapshotCommitPlan =
  | { action: 'defer' }
  | { action: 'skip' }
  | { action: 'commit'; unstage: string[]; paths: string[] }

export function snapshotCommitPlan(input: {
  mergeInProgress: boolean
  held: ReadonlySet<string>
  snapshotPaths: readonly string[]
}): SnapshotCommitPlan {
  if (input.mergeInProgress) return { action: 'defer' }
  const paths = input.snapshotPaths.filter((path) => !input.held.has(path))
  if (paths.length === 0) return { action: 'skip' }
  return { action: 'commit', unstage: [...input.held], paths }
}

/** `git -z` paths. A failed lookup is unknown, never "nothing is held" (that would commit the merge). */
function pathsFromNul(output: string, code: number): string[] {
  if (code !== 0) throw new Error('Unable to read the paths a pending sync merge holds.')
  return output.split('\0').filter((path) => path.length > 0)
}

/** Vault-relative paths (forward slashes) that any unmerged pending sync branch changed. */
export async function pendingMergePaths(runGit: GitRunner, root: string): Promise<Set<string>> {
  const held = new Set<string>()
  const refs = await runGit(root, ['for-each-ref', '--format=%(objectname)', pendingMergeRefPrefix])
  if (refs.code !== 0) throw new Error('Unable to list pending sync merges.')
  const heads = [...new Set(markdownTextLines(refs.stdout).map((line) => line.trim()).filter(Boolean))]
  if (heads.length === 0) return held
  const head = await runGit(root, ['rev-parse', '--verify', '-q', 'HEAD'])
  if (head.code !== 0) throw new Error('Unable to read HEAD while a sync merge may be pending.')
  const mainHead = head.stdout.trim()
  for (const pending of heads) {
    if (pending === mainHead) continue
    const merged = await runGit(root, ['merge-base', '--is-ancestor', pending, mainHead])
    if (merged.code === 0) continue
    const base = (await runGit(root, ['merge-base', mainHead, pending])).stdout.trim()
    // No common history: everything the pending branch holds is the peer's.
    // `-z`: a quoted `git diff --name-only` line would not match the worktree path.
    const changed = base
      ? await runGit(root, ['diff', '--no-renames', '--name-only', '-z', base, pending])
      : await runGit(root, ['ls-tree', '-r', '-z', '--name-only', pending])
    for (const path of pathsFromNul(changed.stdout, changed.code)) held.add(path)
  }
  return held
}
