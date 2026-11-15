import { resolve } from 'node:path'
import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'

/**
 * The vaults each window has mounted (`vault:watch` / `vault:unwatch`): which roots this
 * process manages, for path trust, the vault-instance lock, the snapshot timers and the
 * drain when a vault's last window lets go of it.
 *
 * Not a file watcher. Only Poutine writes the vault (STORE-9): every write is a job of the
 * vault's write queue (electron/vaultWriteQueue.ts), which tells every window what it
 * changed, and a sync reports the paths it changed (`changedPaths`). Nothing on disk is
 * watched, so a file edited outside Poutine is never indexed or committed by it
 * (docs/user-guide.md "Editing vault files outside Poutine").
 */
export function vaultMountKey(root: string) {
  return canonicalVaultRoot(resolve(root))
}

export class VaultMountRegistry {
  private readonly mounts = new Map<string, Set<number>>()

  roots() {
    return [...this.mounts.keys()]
  }

  has(root: string) {
    return this.mounts.has(vaultMountKey(root))
  }

  subscriberIds(root: string) {
    return [...(this.mounts.get(vaultMountKey(root)) ?? [])]
  }

  rootsForSubscriber(subscriberId: number) {
    return this.roots().filter((root) => this.mounts.get(root)?.has(subscriberId))
  }

  mount(requestedRoot: string, subscriberId: number) {
    const root = vaultMountKey(requestedRoot)
    const existing = this.mounts.get(root)
    if (existing) {
      existing.add(subscriberId)
      return { created: false, subscriberCount: existing.size }
    }
    this.mounts.set(root, new Set([subscriberId]))
    return { created: true, subscriberCount: 1 }
  }

  /** `stopped`: the vault's last subscriber let go of it. */
  unmount(requestedRoot: string, subscriberId: number) {
    const root = vaultMountKey(requestedRoot)
    const subscribers = this.mounts.get(root)
    if (!subscribers) return { stopped: false, subscriberCount: 0 }
    subscribers.delete(subscriberId)
    if (subscribers.size > 0) return { stopped: false, subscriberCount: subscribers.size }
    this.mounts.delete(root)
    return { stopped: true, subscriberCount: 0 }
  }

  /** Every root `subscriberId` (a closed window) was the last subscriber of. */
  unmountSubscriber(subscriberId: number) {
    const stoppedRoots: string[] = []
    for (const root of this.rootsForSubscriber(subscriberId)) {
      if (this.unmount(root, subscriberId).stopped) stoppedRoots.push(root)
    }
    return stoppedRoots
  }
}
