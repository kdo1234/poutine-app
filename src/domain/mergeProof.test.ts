import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { engineHashes, engineHashesPath, moduleEngineText, policySnapshotPath, snapshotTrailerProblem } from '../../scripts/lib/mergeProof.mjs'
import { compareCodePoints } from './compareCodePoints'
import { fallbackMergePolicy, fileMergePolicies } from './mergePolicy.generated'
import { kindMergePolicy } from './objectThreeWayMerge'
import { objectSchemas } from './objectSchemas'

// Replaces "the merge bundle is byte-identical": the bundle holds objectSchemas.ts as text, so any
// moved kind fact changed it. This pins the merge engine and the merge results instead.
// Update: engine hashes `node scripts/merge-proof.mjs --update`; policy `MERGE_PROOF_UPDATE=1 npx vitest run src/domain/mergeProof.test.ts`.
// A changed snapshot needs a `Snapshot-Change:` trailer (node scripts/merge-proof.mjs --check-commit).
const root = join(import.meta.dirname, '../..')

const policySnapshot = {
  fallback: fallbackMergePolicy,
  files: fileMergePolicies,
  kinds: Object.fromEntries(
    Object.entries(objectSchemas)
      .sort(([left], [right]) => compareCodePoints(left, right))
      .map(([kind, schema]) => [kind, { policy: kindMergePolicy(kind), fields: schema.fields.map((field) => ({ key: field.key, type: field.type })) }]),
  ),
}
const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

describe('merge proof', () => {
  it('the merge policy of every kind and file matches the snapshot', () => {
    if (process.env.MERGE_PROOF_UPDATE) writeFileSync(join(root, policySnapshotPath), pretty(policySnapshot))
    expect(pretty(policySnapshot)).toBe(readFileSync(join(root, policySnapshotPath), 'utf8'))
  })

  it('the merge engine modules match their hashes', () => {
    expect(pretty(engineHashes(root))).toBe(readFileSync(join(root, engineHashesPath), 'utf8'))
  })

  it('modules reached only through a skipped module are still hashed', () => {
    // objectSchemas normalizes through recordHooks.generated.ts (skipped); the record modules behind it decide merge results
    const hashed = Object.keys(engineHashes(root))
    for (const file of ['src/domain/personRecord.ts', 'src/domain/taskRecord.ts', 'src/domain/personEmail.ts']) expect(hashed).toContain(file)
  })

  it('comments and layout do not change a module hash, code does', () => {
    const base = 'export function f(a: number) {\n  return a + 1\n}\n'
    expect(moduleEngineText('x.ts', `// note\nexport function f(a:number){ /* c */ return a+1 }`)).toBe(moduleEngineText('x.ts', base))
    expect(moduleEngineText('x.ts', base.replace('+ 1', '+ 2'))).not.toBe(moduleEngineText('x.ts', base))
  })

  it('kind facts in objectSchemas.ts are not engine text, its functions are', () => {
    const text = readFileSync(join(root, 'src/domain/objectSchemas.ts'), 'utf8')
    const engine = moduleEngineText('src/domain/objectSchemas.ts', text)
    expect(engine).not.toContain('fsrsStability')
    expect(engine).toContain('function normalizeWorkspaceObject')
  })

  it('a snapshot change needs a Snapshot-Change trailer', () => {
    expect(snapshotTrailerProblem(['a.ts'], '', '')).toBeNull()
    expect(snapshotTrailerProblem([policySnapshotPath], '', 'Plan-Item: X')).toContain('Snapshot-Change')
    expect(snapshotTrailerProblem([policySnapshotPath], '', 'Snapshot-Change: card review clock added')).toBeNull()
  })

  it('--check-commit reads the real commit', () => {
    const repo = mkdtempSync(join(tmpdir(), 'merge-proof-'))
    try {
      const gitBin = process.platform === 'win32' ? 'git' : '/usr/bin/git'
      const git = (...args: string[]) => execFileSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' })
      git('init', '-q')
      git('commit', '-q', '--allow-empty', '-m', 'base')
      writeFileSync(join(repo, 'x'), '1')
      git('add', 'x'); git('commit', '-q', '-m', 'plain')
      expect(snapshotTrailerProblem(git('diff', '--name-only', 'HEAD^', 'HEAD').split('\n').filter(Boolean), '', git('log', '-1', '--format=%(trailers:only,unfold)'))).toBeNull()
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('the policy snapshot records every kind with the key and type of each field', () => {
    expect(Object.keys(policySnapshot.kinds)).toEqual(Object.keys(objectSchemas).sort(compareCodePoints))
    expect(policySnapshot.kinds.person?.fields).toContainEqual({ key: 'primaryEmail', type: 'string' })
    expect(policySnapshot.kinds.card?.fields.length).toBe(objectSchemas.card.fields.length)
  })
})
