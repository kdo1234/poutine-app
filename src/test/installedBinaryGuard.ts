import { readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeCodeExecutablePath, codexCliExecutablePath, copilotRuntimePath } from '../../electron/codingAgentBinaries'

/**
 * A test never writes the installed packages it runs on (TEST-WAITS): a stand-in left in
 * node_modules by a test that timed out breaks every later run. The guard stamps
 * node_modules/.bin, every file a .bin link reaches, each pinned coding-agent binary and
 * its folder (a rename or a new file there moves the folder's mtime) before a test file,
 * and names what changed after it.
 */
export type InstalledStamp = ReadonlyMap<string, string>

const repoBin = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules', '.bin')
const pinnedBinaries = [codexCliExecutablePath, claudeCodeExecutablePath, copilotRuntimePath]

function stampOf(path: string): string {
  try {
    const stat = statSync(path)
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.mode}`
  } catch {
    return 'missing'
  }
}

function filesIn(dir: string): string[] {
  try {
    return readdirSync(dir).map((name) => `${dir}/${name}`)
  } catch {
    return []
  }
}

/** node_modules/.bin and its entries, and each pinned binary that resolves, with its folder. */
export function installedPaths(bin = repoBin, pinned: ReadonlyArray<() => string> = pinnedBinaries): string[] {
  const binaries = pinned.flatMap((find) => {
    try {
      return [find()]
    } catch {
      return []
    }
  })
  return [bin, ...filesIn(bin), ...binaries, ...binaries.map((path) => dirname(path))]
}

export function stampInstalled(paths: readonly string[]): InstalledStamp {
  return new Map(paths.map((path) => [path, stampOf(path)]))
}

/** The stamped paths whose inode, size, mtime or mode moved since the stamp. */
export function changedInstalled(before: InstalledStamp): string[] {
  return [...before].filter(([path, stamp]) => stampOf(path) !== stamp).map(([path]) => path)
}

export function installedChangeMessage(changed: readonly string[]): string {
  return `A test wrote the installed packages: ${changed.join(', ')}. Point the code at a stand-in in a temp dir through an injected path instead, and reinstall with npm ci.`
}
