// The backup-tar path rules (RULE-1): an entry stays inside `.git` (no `..`, no NUL) and no two
// paths differ only by case. electron/gitRepoTar.ts applies them while it lists an archive.
// Swift's GitBackupTar calls the same functions through the JS host bundle
// (gitBackupPathsBundleEntry.ts). The ustar bytes and the symlink walk stay in Swift.

import { trimTrailingAny, trimLeadingAny } from './trailingTrim.ts'

/** `raw.replace(/^(?:\.\/+)+/u, '')` without the nested repeat: each `./` and the slashes after it go. */
function withoutLeadingDotSlash(raw: string): string {
  let start = 0
  while (raw.startsWith('./', start)) {
    start += 2
    while (raw.charAt(start) === '/') start += 1
  }
  return raw.slice(start)
}

/** The entry path without a leading `./` or a leading or trailing `/`. */
export function normalizedGitBackupEntryPath(raw: string): string {
  return trimTrailingAny(trimLeadingAny(withoutLeadingDotSlash(raw), '/'), '/')
}

export type GitBackupOutside = { kind: 'outside'; path: string }
export type GitBackupCaseCollision = { kind: 'case'; seen: string; other: string }
export type GitBackupPathRefusal = GitBackupOutside | GitBackupCaseCollision

/** Lower-cased prefixes already accepted, in the spelling first seen. */
export type GitBackupCaseFold = Map<string, string>

/** Why `raw` is not inside `.git`, or null. `path` is the normalized entry path. */
export function gitBackupOutsideGit(raw: string): GitBackupOutside | null {
  const path = normalizedGitBackupEntryPath(raw)
  const parts = path.split('/')
  if ((path !== '.git' && !path.startsWith('.git/')) || parts.includes('..') || path.includes('\0')) {
    return { kind: 'outside', path }
  }
  return null
}

/**
 * Records `path` (already normalized, already inside `.git`) and each ancestor.
 * A prefix that differs only by case from one already recorded is a collision.
 */
export function claimGitBackupCase(path: string, folded: GitBackupCaseFold): GitBackupCaseCollision | null {
  const parts = path.split('/')
  for (let end = 1; end <= parts.length; end += 1) {
    const prefix = parts.slice(0, end).join('/')
    const key = prefix.toLowerCase()
    const seen = folded.get(key)
    if (seen === undefined) folded.set(key, prefix)
    else if (seen !== prefix) return { kind: 'case', seen, other: prefix }
  }
  return null
}

/** The first outside-`.git` or case-collision refusal, in order. Other archive rules are not this function's. */
export function gitBackupPathsRefusal(rawPaths: readonly string[]): GitBackupPathRefusal | null {
  const folded: GitBackupCaseFold = new Map()
  for (const raw of rawPaths) {
    const outside = gitBackupOutsideGit(raw)
    if (outside) return outside
    const collision = claimGitBackupCase(normalizedGitBackupEntryPath(raw), folded)
    if (collision) return collision
  }
  return null
}
