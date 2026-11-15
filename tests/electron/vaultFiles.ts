import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { at } from '../../src/test/at';

/** Contents of every file in `<vault>/<folder>` keyed by file name. */
export function vaultFolderFiles(vaultPath: string, folder: string): Record<string, string> {
  const dir = join(vaultPath, folder)
  if (!existsSync(dir)) return {}
  return Object.fromEntries(
    readdirSync(dir)
      .filter((name) => !name.startsWith('.'))
      .map((name) => [name, readFileSync(join(dir, name), 'utf8')]),
  )
}

/** The single file in `<vault>/<folder>` whose text matches, or null. */
export function findVaultFile(vaultPath: string, folder: string, pattern: RegExp): { name: string; text: string } | null {
  const matches = Object.entries(vaultFolderFiles(vaultPath, folder)).filter(([, text]) => pattern.test(text))
  return matches.length === 1 ? { name: at(matches, 0)[0], text: at(matches, 0)[1] } : null
}

/**
 * Every path under the vault, relative to it. The app creates and removes transient entries while it runs
 * (the sync writer lock and its directory), so an entry that vanishes between listing and descending is
 * skipped: `readdirSync(..., { recursive: true })` throws ENOENT on it instead.
 */
export function vaultFilePaths(vaultPath: string, relative = ''): string[] {
  let entries
  try {
    entries = readdirSync(join(vaultPath, relative), { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return entries.flatMap((entry) => {
    const path = join(relative, entry.name)
    return entry.isDirectory() ? [path, ...vaultFilePaths(vaultPath, path)] : [path]
  })
}
