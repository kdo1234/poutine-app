import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'

export type ConflictVaultDeps = {
  /** Exactly a trusted vault root, by realpath (main's `assertTrustedVaultRoot`, SEC-1). */
  assertTrustedVaultRoot: (root: string) => Promise<string>
  /** The windows that mounted a root (`VaultMountRegistry.subscriberIds`). */
  mountedWindowIds: (root: string) => number[]
}

/**
 * The vault a sync-conflict IPC call addresses (list, resolve, promote, discard): the
 * `root` it names, which must be a trusted vault root the sending window has mounted —
 * its primary vault or one mounted beside it (multi-vault runtime). The helper then
 * routes the command to that vault's sync context, so a mounted vault's conflicts are
 * listed and resolved in its own repository, never the window's primary one (SEC-1).
 */
export async function conflictVaultForWindow(options: unknown, windowId: number, deps: ConflictVaultDeps): Promise<string> {
  const root = typeof options === 'object' && options !== null && typeof (options as { root?: unknown }).root === 'string'
    ? (options as { root: string }).root.trim()
    : ''
  if (!root) throw new Error('root is required')
  const trusted = await deps.assertTrustedVaultRoot(root)
  if (!deps.mountedWindowIds(trusted).includes(windowId)) throw new Error('That vault is not mounted in this window.')
  return canonicalVaultRoot(trusted)
}
