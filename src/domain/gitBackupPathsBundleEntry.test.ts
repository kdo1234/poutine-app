// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it } from 'vitest'
import corpus from '../../shared/contracts/hostile-backups/cases.json' with { type: 'json' }
import { claimGitBackupCase, gitBackupOutsideGit, normalizedGitBackupEntryPath, type GitBackupCaseFold } from './gitBackupPaths'

// The JavaScriptCore bundle (scripts/generate-git-backup-reserved-names.mjs) is the path rules
// themselves: a bare context and the same answers as src/domain/gitBackupPaths.ts (RULE-1).

type Bridge = {
  entryPath: (raw: string) => string
  claimCase: (session: string, path: string) => string
  forget: (session: string) => string
}

describe('git backup path bundle for the JS host', () => {
  const context: { PoutineGitBackupPaths?: Bridge } = {}
  let bridge: Bridge

  beforeAll(() => {
    const built = spawnSync(process.execPath, ['scripts/generate-git-backup-reserved-names.mjs', '--print'], { encoding: 'utf8' })
    if (built.status !== 0) throw new Error(built.stderr)
    runInNewContext(built.stdout, context)
    bridge = context.PoutineGitBackupPaths as Bridge
  })

  it('matches the TypeScript rules on the hostile-backup corpus', () => {
    expect(bridge).toBeDefined()
    for (const [index, entry] of corpus.cases.entries()) {
      const session = `case-${index}`
      const folded: GitBackupCaseFold = new Map()
      for (const item of entry.entries) {
        const outside = gitBackupOutsideGit(item.path)
        const fromBundle = JSON.parse(bridge.entryPath(item.path)) as { path?: string; outside?: string }
        if (outside) {
          expect(fromBundle.outside, entry.name).toBe(outside.path)
          break
        }
        expect(fromBundle.path, entry.name).toBe(normalizedGitBackupEntryPath(item.path))
        const path = fromBundle.path ?? ''
        const collision = claimGitBackupCase(path, folded)
        const claimed = bridge.claimCase(session, path)
        if (collision) {
          expect(JSON.parse(claimed), entry.name).toEqual({ seen: collision.seen, other: collision.other })
          break
        }
        expect(claimed, entry.name).toBe('')
      }
      expect(bridge.forget(session)).toBe('')
    }
  })

  it('refuses a NUL the same way as the TypeScript rule', () => {
    const raw = `.git/a${String.fromCharCode(0)}b`
    expect(JSON.parse(bridge.entryPath(raw))).toEqual({ outside: gitBackupOutsideGit(raw)?.path })
  })
})
