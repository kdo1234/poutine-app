import { hasAnyDepthExcludedName, isUnderExcludedDirectoryRoot, matchesExcludedFilenameGlob, vaultGitExclusionList } from './vaultGitExclusions'

// What a backup copy (`app:backupVault`) leaves out, from the shared vault git-exclusion list
// (shared/vault-git-exclusions.json, RULE-1): its top-level directory roots — the `.poutine`
// working area, caches, logs, diagnostics, usage and temp folders — the names it excludes
// at any depth (`**/.gitattributes`, SEC-6; `**/.DS_Store`), and filename globs
// (`*.local-backup`). The list's exact device-local files (`settings/app-settings.json`, …)
// are still copied.
export const vaultBackupExcludedRoots: ReadonlySet<string> = new Set(vaultGitExclusionList.directoryRoots)

/** Whether a backup copies a vault-relative path ('' is the vault root itself). */
export function isVaultBackupCopiedPath(relativePath: string): boolean {
  if (!relativePath) return true
  return !isUnderExcludedDirectoryRoot(relativePath) && !hasAnyDepthExcludedName(relativePath) && !matchesExcludedFilenameGlob(relativePath)
}
