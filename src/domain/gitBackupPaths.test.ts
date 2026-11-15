import { describe, expect, it } from 'vitest'
import corpus from '../../shared/contracts/hostile-backups/cases.json' with { type: 'json' }
import { claimGitBackupCase, gitBackupOutsideGit, gitBackupPathsRefusal, normalizedGitBackupEntryPath, type GitBackupCaseFold } from './gitBackupPaths'

describe('git backup path rules (shared/contracts/hostile-backups/cases.json)', () => {
  it.each(corpus.cases)('$name', ({ entries, expect: outcome }) => {
    const refusal = gitBackupPathsRefusal(entries.map((entry) => entry.path))
    if (outcome === 'outside') expect(refusal?.kind).toBe('outside')
    else if (outcome === 'case') expect(refusal?.kind).toBe('case')
    else expect(refusal).toBeNull()
  })

  it('strips a leading ./ and slashes, and refuses a NUL and a .. component', () => {
    expect(normalizedGitBackupEntryPath('./.git/HEAD/')).toBe('.git/HEAD')
    expect(gitBackupOutsideGit('./.git/HEAD/')).toBeNull()
    expect(gitBackupOutsideGit('.git/foo/../bar')).toEqual({ kind: 'outside', path: '.git/foo/../bar' })
    expect(gitBackupOutsideGit(`.git/a${String.fromCharCode(0)}b`)?.kind).toBe('outside')
  })

  it('keeps an empty path component in the case fold', () => {
    const folded: GitBackupCaseFold = new Map()
    expect(claimGitBackupCase('.git/a//B', folded)).toBeNull()
    expect(claimGitBackupCase('.git/a//b', folded)).toEqual({ kind: 'case', seen: '.git/a//B', other: '.git/a//b' })
  })
})
