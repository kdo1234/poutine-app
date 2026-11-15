import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { compareCodePoints } from '../src/domain/compareCodePoints'
import { osTime, osTimeIso } from '../src/domain/gitAndOsTime'
import { mapConcurrent } from '../src/domain/concurrentMap'
import { assertPathInsideVaultHasNoSymlink, pathHasGitDirectorySegment, UntrustedPathError } from './vaultPathTrust'

/** At most this many stat or readdir calls in flight (PF15). */
const vaultWalkConcurrency = 64

export type VaultFileWalkEntry = { path: string; updatedAt: string }

/**
 * Every file under `root` (`vault:listFiles`), skipping `.git`, with its mtime: directories are
 * read level by level and files stat'ed with at most 64 calls in flight, and the result is
 * sorted once, by code point (the vault's path order), not per level (PF15).
 */
export async function walkVaultFileEntries(root: string): Promise<VaultFileWalkEntry[]> {
  if (!existsSync(root)) return []
  const files: string[] = []
  let directories = [root]
  while (directories.length > 0) {
    const listed = await mapConcurrent(directories, vaultWalkConcurrency, async (directory) => ({ directory, entries: await readdir(directory, { withFileTypes: true }) }))
    directories = []
    for (const { directory, entries } of listed) {
      for (const entry of entries) {
        if (entry.name === '.git') continue
        const path = join(directory, entry.name)
        if (entry.isDirectory()) directories.push(path)
        else if (entry.isFile()) files.push(path)
      }
    }
  }
  const entries = await mapConcurrent(files, vaultWalkConcurrency, async (path) => ({ path, updatedAt: osTimeIso(osTime((await stat(path)).mtime)) }))
  return entries.sort((left, right) => compareCodePoints(left.path, right.path))
}

export type VaultDirectoryEntry = { name: string; directory: boolean }

/**
 * The entries of one vault directory (`vault:listDirectory`), no recursion: `relativePath` is
 * vault-relative ('' is the root). A path that leaves the vault, names `.git` or is or passes
 * through a symbolic link is refused (SEC-1); a missing directory lists nothing. Files and folders
 * only (a link inside is not listed), without `.git`, sorted by code point.
 */
export async function listVaultDirectory(root: string, relativePath: unknown): Promise<VaultDirectoryEntry[]> {
  if (typeof relativePath !== 'string' || /^([\\/]|[A-Za-z]:)/u.test(relativePath)) throw new UntrustedPathError('Refusing a directory path that is not vault-relative.')
  if (pathHasGitDirectorySegment(relativePath)) throw new UntrustedPathError('Files inside a .git directory are not accessible.')
  await assertPathInsideVaultHasNoSymlink(root, relativePath)
  const directory = join(root, relativePath)
  if (!existsSync(directory)) return []
  const entries = await readdir(directory, { withFileTypes: true })
  return entries
    .filter((entry) => entry.name !== '.git' && (entry.isDirectory() || entry.isFile()))
    .map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
    .sort((left, right) => compareCodePoints(left.name, right.name))
}
