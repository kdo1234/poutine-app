import { vaultMountKey } from './vaultMountRegistry'

/**
 * The vaults each window opened (`vault:watch`), for SEC-1: a window's file, listing and
 * history IPC and its vault events reach only these (electron/vaultFileTarget.ts,
 * electron/vaultEventRecipients.ts). Counted per window: a window can hold one vault twice
 * for a moment (a mounted vault's runtime torn down while the next one boots), and the late
 * `vault:unwatch` of the first must not take the vault away from the second. A window's close
 * drops all of its counts.
 */
export class WindowVaultAccess {
  private readonly counts = new Map<string, Map<number, number>>()
  /** The ids of each window's vaults (`openedVaultIds`), dropped when that window opens or closes a vault. */
  private readonly idsByWindow = new Map<number, Promise<ReadonlySet<string>>>()

  /**
   * The ids the window's open vaults answer to, read once per window by `load` and kept until the
   * window mounts or unmounts a vault (the open.link command asks every window, so it must not read
   * app settings and vault files once per window per link).
   */
  openedVaultIds(windowId: number, load: (roots: string[]) => Promise<ReadonlySet<string>>): Promise<ReadonlySet<string>> {
    const cached = this.idsByWindow.get(windowId)
    if (cached) return cached
    const loading = load(this.rootsForSubscriber(windowId))
    this.idsByWindow.set(windowId, loading)
    // A failed read is not kept: the next ask reads again.
    loading.catch(() => {
      if (this.idsByWindow.get(windowId) === loading) this.idsByWindow.delete(windowId)
    })
    return loading
  }

  mount(root: string, windowId: number) {
    this.idsByWindow.delete(windowId)
    const key = vaultMountKey(root)
    const windows = this.counts.get(key) ?? new Map<number, number>()
    windows.set(windowId, (windows.get(windowId) ?? 0) + 1)
    this.counts.set(key, windows)
  }

  unmount(root: string, windowId: number) {
    this.idsByWindow.delete(windowId)
    const key = vaultMountKey(root)
    const windows = this.counts.get(key)
    const count = windows?.get(windowId) ?? 0
    if (!windows || count === 0) return
    if (count > 1) windows.set(windowId, count - 1)
    else windows.delete(windowId)
    if (windows.size === 0) this.counts.delete(key)
  }

  /** After `unmount`, whether this window still holds the vault (a second watch is still live). */
  stillHolds(root: string, windowId: number) {
    return (this.counts.get(vaultMountKey(root))?.get(windowId) ?? 0) > 0
  }

  /** A closed window: every vault it held. */
  unmountSubscriber(windowId: number) {
    this.idsByWindow.delete(windowId)
    for (const [key, windows] of [...this.counts]) {
      windows.delete(windowId)
      if (windows.size === 0) this.counts.delete(key)
    }
  }

  subscriberIds(root: string): number[] {
    return [...(this.counts.get(vaultMountKey(root))?.keys() ?? [])]
  }

  rootsForSubscriber(windowId: number): string[] {
    return [...this.counts].filter(([, windows]) => windows.has(windowId)).map(([key]) => key)
  }
}
