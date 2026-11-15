import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'

/**
 * The vault repos the LAN sync helper serves (multi-vault runtime). Every window
 * contributes its primary vault (`setWindowPrimary`, from app:lanSyncConfigure)
 * and any vault its mounted-vault session mounts beside it (`mount`), so two
 * windows on two vaults are both served — instead of the last window to open
 * the Sync panel re-pointing one process-global repo path. A repo stays served
 * while any window holds it. The first served repo is the helper's launch
 * `--repo-path`; the rest reach the running helper as add_repo / remove_repo.
 */
export class LanSyncRepoSet {
  /** repo root → windows holding it, in first-mounted order. */
  private readonly holders = new Map<string, Set<number>>()
  private readonly primaryByWindow = new Map<number, string>()
  /** Holder id for vaults kept syncing after the last window closed (the Mac app keeps
   *  running with no window; LAN sync must go on — L2). */
  static readonly backgroundHolder = -1

  private hold(windowId: number, root: string) {
    const holders = this.holders.get(root)
    if (holders) {
      const added = !holders.has(windowId) && holders.size === 0
      holders.add(windowId)
      return added
    }
    this.holders.set(root, new Set([windowId]))
    return true
  }

  private release(windowId: number, root: string) {
    const holders = this.holders.get(root)
    if (!holders?.delete(windowId)) return false
    // The window may still hold it as its primary or as a separate mount.
    if (this.primaryByWindow.get(windowId) === root) holders.add(windowId)
    if (holders.size > 0) return false
    this.holders.delete(root)
    return true
  }

  /** A window's open vault changed (empty = none); returns what the helper must add/remove. */
  setWindowPrimary(windowId: number, rawRoot: string): { added: string[]; removed: string[] } {
    const root = rawRoot ? canonicalVaultRoot(rawRoot) : ''
    const previous = this.primaryByWindow.get(windowId) ?? ''
    // A window is configured again: vaults kept only for background sync are no longer
    // needed unless this window holds them (it takes them over below).
    const released = root ? this.releaseBackground(root) : []
    if (previous === root) {
      if (root) this.holders.get(root)?.delete(LanSyncRepoSet.backgroundHolder)
      return { added: [], removed: released }
    }
    const added: string[] = []
    const removed: string[] = [...released]
    if (root) {
      this.primaryByWindow.set(windowId, root)
      if (this.hold(windowId, root)) added.push(root)
      this.holders.get(root)?.delete(LanSyncRepoSet.backgroundHolder)
    } else {
      this.primaryByWindow.delete(windowId)
    }
    if (previous && this.release(windowId, previous)) removed.push(previous)
    return { added, removed }
  }

  /** A window's session mounted another vault; true when the helper must add it. */
  mount(windowId: number, rawRoot: string): boolean {
    return this.hold(windowId, canonicalVaultRoot(rawRoot))
  }

  /** A window's session unmounted a vault; true when no window serves it any more. */
  unmount(windowId: number, rawRoot: string): boolean {
    return this.release(windowId, canonicalVaultRoot(rawRoot))
  }

  /** A window closed: the repos no window serves any more. When it was the last window
   *  (`lastWindow`), its vaults stay served in the background instead, so LAN sync goes on
   *  while the app runs with no window. */
  unmountWindow(windowId: number, options: { lastWindow?: boolean } = {}): string[] {
    this.primaryByWindow.delete(windowId)
    const removed: string[] = []
    for (const [root, holders] of [...this.holders]) {
      if (!holders.delete(windowId)) continue
      if (holders.size > 0) continue
      if (options.lastWindow) {
        holders.add(LanSyncRepoSet.backgroundHolder)
        continue
      }
      this.holders.delete(root)
      removed.push(root)
    }
    return removed
  }

  /** Drops the background hold on every vault (except `keepRoot`); returns the vaults no window serves. */
  private releaseBackground(keepRoot: string): string[] {
    const removed: string[] = []
    for (const [root, holders] of [...this.holders]) {
      // The vault the window is about to hold stays served; setWindowPrimary drops its
      // background hold once the window holds it.
      if (root === keepRoot) continue
      if (!holders.delete(LanSyncRepoSet.backgroundHolder)) continue
      if (holders.size === 0) {
        this.holders.delete(root)
        removed.push(root)
      }
    }
    return removed
  }

  /** True while `root` is served only for background sync (no window holds it). */
  isBackgroundOnly(rawRoot: string): boolean {
    const holders = this.holders.get(canonicalVaultRoot(rawRoot))
    return Boolean(holders && holders.size === 1 && holders.has(LanSyncRepoSet.backgroundHolder))
  }

  roots(): string[] {
    return [...this.holders.keys()]
  }

  has(rawRoot: string) {
    return this.holders.has(canonicalVaultRoot(rawRoot))
  }

  /** The helper's launch `--repo-path` (the first served repo), or '' for pairing-only. */
  launchRepo(): string {
    return this.roots()[0] ?? ''
  }

  /** The repo a window's un-addressed repo-scoped commands mean: its open vault. */
  repoForWindow(windowId: number): string {
    return this.primaryByWindow.get(windowId) ?? ''
  }
}

export type HelperRepoChange = { command: 'add_repo' | 'remove_repo'; repoPath: string }

/**
 * Commands that bring the running helper from the repos it serves to `wanted`.
 * Adds come first so the helper never falls back to pairing-only mid-switch.
 */
export function helperRepoChanges(current: readonly string[], wanted: readonly string[]): HelperRepoChange[] {
  const have = new Set(current)
  const want = new Set(wanted)
  return [
    ...wanted.filter((root) => !have.has(root)).map((repoPath) => ({ command: 'add_repo' as const, repoPath })),
    ...current.filter((root) => !want.has(root)).map((repoPath) => ({ command: 'remove_repo' as const, repoPath })),
  ]
}

/** After a window's vault watches stop: flush each stopped vault, then release its instance
 *  lock unless it is still synced in the background (the last window closed and the app
 *  keeps running). Background-only is read after the flush, by when the window's
 *  `unmountWindow` has run. */
export async function releaseStoppedVaultRoots(roots: readonly string[], deps: {
  flush: (root: string) => Promise<unknown>
  isBackgroundOnly: (root: string) => boolean
  releaseLock: (root: string) => void
}): Promise<void> {
  for (const root of roots) {
    await deps.flush(root)
    if (!deps.isBackgroundOnly(root)) deps.releaseLock(root)
  }
}

/** Whether `window` is the only one of `windows` still open (the others are gone or destroyed). */
export function isLastOpenWindow<W extends { isDestroyed(): boolean }>(window: W, windows: readonly W[]): boolean {
  return windows.every((other) => other === window || other.isDestroyed())
}
