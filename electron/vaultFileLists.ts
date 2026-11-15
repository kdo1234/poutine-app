import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { osTime, osTimeIso } from '../src/domain/gitAndOsTime'

// Directory listings the vault IPC handlers take as deps. Main and the test vault call this copy.

export async function listJsonFiles(directory: string) {
  if (!existsSync(directory)) return []
  const entries = await readdir(directory, { withFileTypes: true })
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => join(directory, entry.name))
  return Promise.all(
    files.map(async (path) => {
      const info = await stat(path)
      return { path, updatedAt: osTimeIso(osTime(info.mtime)) }
    }),
  )
}

export async function walkSessionFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true })
  const files = await Promise.all(
    entries.map(async (entry) => {
      const path = join(root, entry.name)
      if (entry.isDirectory() && !entry.name.startsWith('.')) return walkSessionFiles(path)
      if (entry.isFile() && ['.toml', '.yaml', '.yml', '.md'].includes(extname(entry.name))) return [path]
      return []
    }),
  )
  return files.flat()
}
