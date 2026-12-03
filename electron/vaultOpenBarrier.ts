import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'

/**
 * The vault-open sequence of a window's `vault:watch` (the repair job, then the open snapshot)
 * and the index service's vault-open catch-up, in order (READ-6, STORE-11).
 *
 * The repair job writes through the vault's queue (the format marker), and that queue change
 * opens the vault in the index service at once. Its catch-up is a job of the same queue, so
 * when it was queued before the open snapshot it read a repository with no commit yet: the
 * first build recorded no commit, and the next open of the vault (the stamp's re-key on a
 * first launch, or the next launch) built it again in full. A catch-up waits here until every
 * `vault:watch` of its vault has queued its snapshot, so the catch-up's queue job runs after
 * that commit and the first build records it.
 */
export function createVaultOpenBarrier() {
  const opening = new Map<string, Promise<void>>()
  /** One folder is one vault, for `C:\Vault` and `C:/Vault` alike (PORT-1): the two sides spell it either way. */
  const keyOf = (root: string) => canonicalVaultRoot(root) || root
  return {
    /** A vault-open sequence of `root` starts; call the answer once its snapshot is queued (or skipped). */
    begin(root: string): () => void {
      const key = keyOf(root)
      let end!: () => void
      const done = new Promise<void>((resolve) => { end = resolve })
      const settle = async () => {
        await Promise.all([opening.get(key), done])
        if (opening.get(key) === all) opening.delete(key)
      }
      const all = settle()
      opening.set(key, all)
      return end
    },
    /** Resolves once no vault-open sequence of `root` that started before is still running. */
    settled(root: string): Promise<void> {
      return opening.get(keyOf(root)) ?? Promise.resolve()
    },
  }
}
