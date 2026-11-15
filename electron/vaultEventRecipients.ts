/**
 * Which windows hear of a vault's event (SEC-1): only the windows that opened that vault
 * (main's `windowVaultAccess`), as a window's index-service port reads only the vaults it
 * mounted. A vault change, commit, agent-run log entry or repo-scoped sync event names the
 * vault's paths, object ids and history, which a window that never opened it must not see.
 * `root` null: a device-level event (LAN pairing, discovery, identity) every window needs.
 */
export function vaultEventRecipients<W extends { webContentsId: number }>(
  windows: readonly W[],
  root: string | null,
  access: { subscriberIds(root: string): number[] },
): W[] {
  if (root === null) return [...windows]
  const subscribers = new Set(access.subscriberIds(root))
  return windows.filter((win) => subscribers.has(win.webContentsId))
}
