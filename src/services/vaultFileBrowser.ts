import { compareCodePoints } from '../domain/compareCodePoints'
import { platformApi } from '../platform/platformApi'
import { compareText } from '../domain/appLocale'
import { joinVaultPath, pathBaseName } from '../domain/vaultPathIdentity'
import { trimTrailingSlashes } from '../domain/trailingTrim'

function trimTrailingSlash(value: string) {
  return trimTrailingSlashes(value)
}

/** `/private/var/…` and `/var/…` are the same vault on iOS. */
function iosPrivatePathAliases(path: string) {
  if (path.startsWith('/private/')) return [path, path.slice('/private'.length)]
  if (path.startsWith('/')) return [path, `/private${path}`]
  return [path]
}

/**
 * The path under `root`, or `path` with a leading slash removed when it is not inside one.
 * The window's prefix strip (SEC-1). It stays here so a window does not import the device index (READ-6).
 */
export function relativeVaultPath(root: string, path: string) {
  const normalizedRoot = trimTrailingSlash(root.trim())
  const normalizedPath = path.trim()
  if (normalizedRoot) {
    for (const rootAlias of iosPrivatePathAliases(normalizedRoot)) {
      const rootPrefix = `${trimTrailingSlash(rootAlias)}/`
      if (normalizedPath.startsWith(rootPrefix)) return normalizedPath.slice(rootPrefix.length)
    }
  }
  return normalizedPath.replace(/^\/+/u, '')
}

export type VaultFileEntry = {
  path: string
  relativePath: string
  name: string
  updatedAt: string
}

export type VaultFileTreeNode = {
  name: string
  path: string
  directories: VaultFileTreeNode[]
  files: VaultFileEntry[]
}

export async function listVaultFiles(root: string): Promise<VaultFileEntry[]> {
  const api = platformApi()
  if (!api?.listFiles) throw new Error('Vault file listing is unavailable on this platform.')
  const files = await api.listFiles(root)
  return files
    .map((file) => {
      const relativePath = relativeVaultPath(root, file.path)
      return {
        path: file.path,
        relativePath,
        name: pathBaseName(relativePath),
        updatedAt: file.updatedAt,
      }
    })
    .filter((file) => file.relativePath.length > 0)
    // The vault's path order (code point); desktop's listing is already in it, so this pass is linear there (PF15).
    .sort((left, right) => compareCodePoints(left.relativePath, right.relativePath))
}

export function buildVaultFileTree(files: readonly VaultFileEntry[]): VaultFileTreeNode {
  const root: VaultFileTreeNode = { name: '', path: '', directories: [], files: [] }
  const directoryByPath = new Map<string, VaultFileTreeNode>([['', root]])

  function directoryFor(parts: string[]) {
    let current = root
    let currentPath = ''
    for (const part of parts) {
      currentPath = currentPath ? joinVaultPath(currentPath, part) : part
      let next = directoryByPath.get(currentPath)
      if (!next) {
        next = { name: part, path: currentPath, directories: [], files: [] }
        directoryByPath.set(currentPath, next)
        current.directories.push(next)
      }
      current = next
    }
    return current
  }

  for (const file of files) {
    const parts = file.relativePath.split('/').filter(Boolean)
    const name = parts.pop()
    if (!name) continue
    directoryFor(parts).files.push({ ...file, name })
  }

  for (const directory of directoryByPath.values()) {
    directory.directories.sort((left, right) => compareText(left.name, right.name))
    directory.files.sort((left, right) => compareText(left.name, right.name))
  }
  return root
}
