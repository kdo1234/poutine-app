import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { slashPath } from '../../domain/vaultPathIdentity'
import { openNodeSqliteConnection } from '../readModel/nodeSqliteConnection'
import type { DeviceIndexPlatform, VaultFileRead, VaultFileSource } from './platform'
import { errorMessageOr } from '../../domain/errors.ts'
import { trimTrailingSlashes } from '../../domain/trailingTrim'

/**
 * The device index platform on Node (`platform.ts`): `node:sqlite` connections and `node:fs`
 * reads, synchronous on the owner's thread (the desktop index service's writer and reader
 * threads, the in-process test service). Node only.
 */

/** Filesystem paths use `/` once they leave this walk (PORT-1). `join` is only the directory step. */
function walk(folder: string, files: string[]) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.')) walk(path, files)
    } else if (entry.isFile()) {
      files.push(slashPath(path))
    }
  }
  return files
}

function missingCode(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export const nodeVaultFileSource: VaultFileSource = {
  read(path, root): VaultFileRead {
    try {
      // SEC-1: only a file whose real path (every symlink resolved) is inside the real vault root.
      const real = slashPath(realpathSync(path))
      const realRoot = trimTrailingSlashes(slashPath(realpathSync(root)))
      if (!real.startsWith(`${realRoot}/`)) return { error: 'The file resolves outside the vault.' }
      return { text: readFileSync(real, 'utf8') }
    } catch (error) {
      if (missingCode(error)) return { missing: true }
      return { error: errorMessageOr(error, 'Unable to read vault file.') }
    }
  },
  list(root) {
    return walk(root, [])
  },
  isDirectory(path) {
    try {
      return existsSync(path) && statSync(path).isDirectory()
    } catch {
      // best-effort: a path that cannot be stated is not a directory
      return false
    }
  },
}

export const nodeDeviceIndexPlatform: DeviceIndexPlatform = {
  openConnection: (path, options) => openNodeSqliteConnection(path, options),
  fileExists: (path) => existsSync(path),
  files: nodeVaultFileSource,
}
