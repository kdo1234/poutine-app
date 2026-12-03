import { slashPath } from './vaultPathIdentity'
import { noVaultSelectedLabel } from './vaultSelection'

/**
 * A path as this host shows it. Windows folds separators to backslashes. The stored path is unchanged.
 * The default is the POSIX spelling so a caller that has not named the host keeps `/`.
 */
export function displayHostPath(path: string, platform: 'win32' | 'posix' = 'posix') {
  if (platform !== 'win32' || !path) return path
  return slashPath(path).replace(/\//g, '\\')
}

export function displayVaultPath(path: string) {
  if (!path || path === noVaultSelectedLabel) return path
  const segments = path.split('/').filter(Boolean)
  return segments.at(-1) ?? path
}
