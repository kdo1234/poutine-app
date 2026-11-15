import { slashPath } from '../../domain/vaultPathIdentity'
import { trimTrailingSlashes } from '../../domain/trailingTrim'

/**
 * `path` relative to the vault `root`, with `/` separators: the form every index row stores
 * (rows of one device index belong to many vaults; the vault root is the `vaults` row's).
 * An absolute path under `root` loses the root; anything else is kept (already
 * vault-relative). This is the boundary where file paths enter the index.
 */
export function vaultRelativeIndexPath(root: string, path: string) {
  const normalized = slashPath(path).trim()
  const base = trimTrailingSlashes(slashPath(root))
  if (base && normalized.startsWith(`${base}/`)) return normalized.slice(base.length + 1)
  return normalized.replace(/^\.\//u, '')
}
