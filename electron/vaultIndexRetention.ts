import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * When the device index drops a vault's rows (READ-6): only when the device no longer knows the
 * vault — it left the device's vault registry (app settings `vaults`) and no window has it
 * mounted. A window unmounting a vault the registry still lists keeps its rows, so reopening it
 * is instant; a vault removed from the registry while a window still shows it is forgotten when
 * that window lets it go.
 */

/** The folder the index knows a vault by: its real path while it exists, else the path resolved. */
export function vaultIndexRootKey(path: string): string {
  const resolved = resolve(path)
  try {
    return realpathSync(resolved)
  } catch {
    // best-effort: a vault path that is not on disk keeps the path it was given
    return resolved
  }
}

/** Registry roots in `before` that `after` no longer lists (compared by `vaultIndexRootKey`). */
export function removedRegistryRoots(before: readonly string[], after: readonly string[]): string[] {
  const kept = new Set(after.map(vaultIndexRootKey))
  return [...new Set(before.map(vaultIndexRootKey))].filter((root) => !kept.has(root))
}

/** Whether the device still knows the vault at `root`: listed in the registry, or mounted by a window. */
export function deviceStillKnowsVault(root: string, known: { registryRoots: readonly string[]; mountedRoots: readonly string[] }): boolean {
  const key = vaultIndexRootKey(root)
  return [...known.registryRoots, ...known.mountedRoots].some((candidate) => vaultIndexRootKey(candidate) === key)
}
