import { noVaultSelectedLabel } from './vaultSelection'

export function displayVaultPath(path: string) {
  if (!path || path === noVaultSelectedLabel) return path
  const segments = path.split('/').filter(Boolean)
  return segments.at(-1) ?? path
}
