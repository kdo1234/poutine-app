import { claimGitBackupCase, gitBackupOutsideGit, normalizedGitBackupEntryPath, type GitBackupCaseFold } from './gitBackupPaths'

/**
 * The JS host entry of the backup-tar path rules (RULE-1): scripts/generate-git-backup-reserved-names.mjs
 * bundles this file into PoutineGitBackupPathsBundle.generated.swift, and GitBackupTar calls
 * `globalThis.PoutineGitBackupPaths`. One runtime holds every extract's case fold, keyed by the
 * session the caller passes, so a check does not build a context. No Node or DOM API is reachable.
 */
const sessions = new Map<string, GitBackupCaseFold>()

function foldFor(session: string): GitBackupCaseFold {
  const existing = sessions.get(session)
  if (existing) return existing
  const created: GitBackupCaseFold = new Map()
  sessions.set(session, created)
  return created
}

const poutineGitBackupPaths = {
  version: 1,
  /** JSON `{ path }` when `raw` stays inside `.git`, or `{ outside }` with the normalized path. */
  entryPath(raw: string): string {
    const outside = gitBackupOutsideGit(raw)
    if (outside) return JSON.stringify({ outside: outside.path })
    return JSON.stringify({ path: normalizedGitBackupEntryPath(raw) })
  },
  /** `""` when `path` does not collide in this session, or JSON `{ seen, other }`. */
  claimCase(session: string, path: string): string {
    const collision = claimGitBackupCase(path, foldFor(session))
    return collision ? JSON.stringify({ seen: collision.seen, other: collision.other }) : ''
  },
  /** Drops the session's case fold. */
  forget(session: string): string {
    sessions.delete(session)
    return ''
  },
}

;(globalThis as { PoutineGitBackupPaths?: typeof poutineGitBackupPaths }).PoutineGitBackupPaths = poutineGitBackupPaths
