import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Windows remote git locates `PoutineGitRemote`, the executable that links
 * PoutineGitCore (PORT-1, SYNC-9). The round spawns that executable. It runs
 * `RemoteRelaySyncService` (fetch, passive import, push, erase). This file does
 * not spawn the Mac helper and it is not a second git program.
 */
export const windowsGitCoreEntries = {
  fetch: 'RemoteGitRelayTransport.fetchMain',
  push: 'RemoteGitRelayTransport.pushMain',
  index: 'BundledLibGit2RepositoryDriver.resetIndexPaths',
} as const

const executableLayouts = [
  ['swift', 'PoutineGitCore', '.build', 'x86_64-unknown-windows-msvc', 'release', 'PoutineGitRemote.exe'],
  ['swift', 'PoutineGitCore', '.build', 'x86_64-unknown-windows-msvc', 'debug', 'PoutineGitRemote.exe'],
  ['swift', 'PoutineGitCore', '.build', 'release', 'PoutineGitRemote.exe'],
  ['swift', 'PoutineGitCore', '.build', 'debug', 'PoutineGitRemote.exe'],
  // Swift 6.4 builds here. Its `.build/debug` link to it needs the right to make links, which
  // Windows gives only some accounts.
  ['swift', 'PoutineGitCore', '.build', 'out', 'Products', 'Release-windows-x86_64', 'PoutineGitRemote.exe'],
  ['swift', 'PoutineGitCore', '.build', 'out', 'Products', 'Debug-windows-x86_64', 'PoutineGitRemote.exe'],
] as const

export class WindowsRemoteGitError extends Error {
  readonly code = 'not-built' as const

  constructor() {
    super('PoutineGitRemote is not built, so Windows remote git cannot fetch, push, or update the index.')
    this.name = 'WindowsRemoteGitError'
  }
}

export function windowsGitRemotePaths(roots: readonly string[]): string[] {
  return roots.flatMap((root) => executableLayouts.map((parts) => join(root, ...parts)))
}

function defaultRoots(): string[] {
  return [process.cwd()]
}

export const windowsRemoteGit = {
  id: 'PoutineGitCore' as const,
  entries: windowsGitCoreEntries,

  /** True only when `PoutineGitRemote.exe` is on disk. */
  syncReady(exists: (path: string) => boolean = existsSync, roots: readonly string[] = defaultRoots()): boolean {
    return windowsGitRemotePaths(roots).some((path) => exists(path))
  },

  executablePath(exists: (path: string) => boolean = existsSync, roots: readonly string[] = defaultRoots()): string | null {
    return windowsGitRemotePaths(roots).find((path) => exists(path)) ?? null
  },
}
