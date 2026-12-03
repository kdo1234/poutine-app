import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Linux remote git locates `PoutineGitRemote`, the executable that links
 * PoutineGitCore (PORT-1, SYNC-9). The round spawns that executable. It runs
 * `RemoteRelaySyncService` (fetch, passive import, push, erase). HTTPS is
 * OpenSSL, not SecureTransport. This file does not spawn the Mac helper and
 * it is not a second git program.
 */
export const linuxGitCoreEntries = {
  fetch: 'RemoteGitRelayTransport.fetchMain',
  push: 'RemoteGitRelayTransport.pushMain',
  index: 'BundledLibGit2RepositoryDriver.resetIndexPaths',
} as const

const executableLayouts = [
  // Swift 6 writes the product under .build/out/Products/<config>-linux-<arch>/.
  ['swift', 'PoutineGitCore', '.build', 'out', 'Products', 'Release-linux-aarch64', 'PoutineGitRemote'],
  ['swift', 'PoutineGitCore', '.build', 'out', 'Products', 'Debug-linux-aarch64', 'PoutineGitRemote'],
  ['swift', 'PoutineGitCore', '.build', 'out', 'Products', 'Release-linux-x86_64', 'PoutineGitRemote'],
  ['swift', 'PoutineGitCore', '.build', 'out', 'Products', 'Debug-linux-x86_64', 'PoutineGitRemote'],
  ['swift', 'PoutineGitCore', '.build', 'aarch64-unknown-linux-gnu', 'release', 'PoutineGitRemote'],
  ['swift', 'PoutineGitCore', '.build', 'aarch64-unknown-linux-gnu', 'debug', 'PoutineGitRemote'],
  ['swift', 'PoutineGitCore', '.build', 'x86_64-unknown-linux-gnu', 'release', 'PoutineGitRemote'],
  ['swift', 'PoutineGitCore', '.build', 'x86_64-unknown-linux-gnu', 'debug', 'PoutineGitRemote'],
  ['swift', 'PoutineGitCore', '.build', 'release', 'PoutineGitRemote'],
  ['swift', 'PoutineGitCore', '.build', 'debug', 'PoutineGitRemote'],
] as const

export function linuxGitRemotePaths(roots: readonly string[]): string[] {
  return roots.flatMap((root) => executableLayouts.map((parts) => join(root, ...parts)))
}

function defaultRoots(): string[] {
  return [process.cwd()]
}

export const linuxRemoteGit = {
  id: 'PoutineGitCore' as const,
  entries: linuxGitCoreEntries,

  /** True only when `PoutineGitRemote` is on disk. */
  syncReady(exists: (path: string) => boolean = existsSync, roots: readonly string[] = defaultRoots()): boolean {
    return linuxGitRemotePaths(roots).some((path) => exists(path))
  },

  executablePath(exists: (path: string) => boolean = existsSync, roots: readonly string[] = defaultRoots()): string | null {
    return linuxGitRemotePaths(roots).find((path) => exists(path)) ?? null
  },
}
