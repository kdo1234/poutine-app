/**
 * Which write queue a renderer file path belongs to, and whether the asking window may touch
 * it (SEC-1, STORE-9). Main resolves the path first (`resolveTrustedFilePathReal`: inside a
 * trusted root, never a root itself, no `.git`, no link out); this decides the rest:
 *
 * - A file strictly inside a vault belongs to that vault's queue (the innermost vault, when
 *   vaults nest). The window must have mounted that vault (`vault:watch`): a window reads and
 *   writes only the vaults it mounted, the same rule the device index applies to its port.
 * - Otherwise it must be a standalone file main granted itself: a save-dialog pick, or a file
 *   in an eval config folder. Its queue is its own folder, which is never committed.
 * - Anything else is refused. There is no fallback to "the file's folder": a path equal to a
 *   vault root would otherwise get its parent as the queue root, and a delete or move of it
 *   would take the whole vault, `.git` included, or rename it into another vault.
 */
import { dirname, resolve } from 'node:path'
import { pathIsStrictlyInsideRoot } from './security'
import { UntrustedPathError } from './vaultPathTrust'

export type VaultFileTargetRoots = {
  /** Every vault root this process knows (mounted or trusted). */
  vaultRoots: readonly string[]
  /** Folders whose files are granted standalone files (the eval config folders). */
  standaloneFolders: readonly string[]
  /** Single files main granted (save-dialog picks). */
  standaloneFiles: ReadonlySet<string>
}

export type VaultFileTarget =
  | { kind: 'vault'; root: string }
  | { kind: 'standalone'; root: string }

/** The vault holding `trustedPath` (strictly inside, innermost first), else its standalone grant, else refused. */
export function vaultFileTarget(trustedPath: string, roots: VaultFileTargetRoots): VaultFileTarget {
  const path = resolve(trustedPath)
  if (roots.vaultRoots.some((root) => root && resolve(root) === path)) {
    throw new UntrustedPathError('A vault folder itself is not a file this app session can read or write.')
  }
  const vault = [...roots.vaultRoots]
    .filter((root) => root && pathIsStrictlyInsideRoot(root, path))
    .sort((left, right) => resolve(right).length - resolve(left).length)[0]
  if (vault) return { kind: 'vault', root: vault }
  const standaloneGranted = [...roots.standaloneFiles].some((file) => file && resolve(file) === path)
  if (standaloneGranted || roots.standaloneFolders.some((folder) => folder && pathIsStrictlyInsideRoot(folder, path))) {
    return { kind: 'standalone', root: dirname(path) }
  }
  throw new UntrustedPathError('File path is not inside a vault or a file this app session was granted.')
}

/**
 * `vaultFileTarget`, and a vault file only for a window that mounted its vault. `mounted` is
 * the window's mount check (main: `windowVaultAccess`).
 */
/**
 * A vault root the sending window may use. `trusted` resolves it (main:
 * `assertTrustedVaultRoot`). A window that has not mounted it is refused, even
 * when the folder itself is a vault this process trusts.
 */
export async function assertMountedVaultRoot(
  root: unknown,
  trusted: (root: unknown) => Promise<string>,
  mounted: (root: string) => boolean,
): Promise<string> {
  const trustedRoot = await trusted(root)
  if (!mounted(trustedRoot)) throw new UntrustedPathError('This window has not mounted this vault.')
  return trustedRoot
}

export function vaultFileTargetForWindow(trustedPath: string, roots: VaultFileTargetRoots, mounted: (root: string) => boolean): VaultFileTarget {
  const target = vaultFileTarget(trustedPath, roots)
  if (target.kind === 'vault' && !mounted(target.root)) {
    throw new UntrustedPathError('This window has not mounted the vault that holds this file.')
  }
  return target
}
