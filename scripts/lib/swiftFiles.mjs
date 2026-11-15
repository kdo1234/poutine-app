import { existsSync } from 'node:fs'
import { trackedOrUntrackedFiles } from './scanExcludes.mjs'

/** The tracked and untracked Swift files that exist on disk, without generated ones: what SwiftLint and SwiftFormat check. */
export function listCheckedSwiftFiles(repoRoot) {
  const listed = trackedOrUntrackedFiles(repoRoot)
  if (!listed) {
    console.error('Not a git repository: cannot list the Swift files.')
    process.exit(1)
  }
  return [...listed]
    .filter((file) => file.endsWith('.swift') && !file.endsWith('.generated.swift'))
    // A move leaves the old path in the index until it is committed. Check the tree that is on disk.
    .filter((file) => existsSync(file))
    .sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}
