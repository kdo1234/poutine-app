let quitting = false

/** Set by the quit lock (quitInputLock.ts); cleared only when main cancels the quit (`clearWindowQuitting`). Otherwise the window closes next. */
export function markWindowQuitting(): void {
  quitting = true
}

/** A cancelled quit (Keep Open): the window holds its vault again. */
export function clearWindowQuitting(): void {
  quitting = false
}

/**
 * Whether this window is quitting. Main's quit flushes every vault's queue and commits once through
 * the vault owner (electron/main.ts, `vault-writes` then `workspace-git-flush`), and the window's
 * vaults unmount as it closes. So from here on a window makes no window-scoped vault call
 * (`vault:commitHealth`, `vault:flushGitCommits`): the window no longer holds the vault.
 */
export function windowIsQuitting(): boolean {
  return quitting
}
