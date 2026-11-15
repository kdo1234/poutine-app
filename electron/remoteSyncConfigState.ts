/**
 * Remote git relay config held by the Electron main process (memory only; the
 * token never touches disk here) so it can be replayed into a respawned sync
 * helper. One config per mounted vault repo (multi-vault runtime): each is
 * BOUND to the repo path it was applied for, so vault B's helper context never
 * runs the relay loop against vault A's URL with vault A's token. Unmounting a
 * vault forgets its config; the renderer re-sends it (or an explicit disable).
 */
export type RemoteSyncConfigCommandLike = { remoteUrl?: string }

export type RemoteSyncConfigState<C extends RemoteSyncConfigCommandLike> = {
  /** Apply a `set_remote_sync_config` command for `repoPath`; an empty URL disables it. */
  set(command: C, repoPath: string): void
  /** Drop `repoPath`'s config (its vault was unmounted). */
  forget(repoPath: string): void
  /** The command to replay into the helper context serving `repoPath`, or null. */
  commandFor(repoPath: string): C | null
  enabledFor(repoPath: string): boolean
  /** Repos with a remote configured. */
  repos(): string[]
}

export function createRemoteSyncConfigState<C extends RemoteSyncConfigCommandLike>(
  hooks: { onCleared?: (repoPath: string) => void } = {},
): RemoteSyncConfigState<C> {
  const entries = new Map<string, C>()
  const clear = (repoPath: string) => {
    if (!entries.delete(repoPath)) return
    hooks.onCleared?.(repoPath)
  }
  return {
    set(command, repoPath) {
      if (!command.remoteUrl) {
        clear(repoPath)
        return
      }
      entries.set(repoPath, command)
    },
    forget: clear,
    commandFor(repoPath) {
      return entries.get(repoPath) ?? null
    },
    enabledFor(repoPath) {
      return Boolean(entries.get(repoPath)?.remoteUrl)
    },
    repos() {
      return [...entries.keys()]
    },
  }
}
