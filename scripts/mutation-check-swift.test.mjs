import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Real `swift test` on the fixture package scripts/lib/fixtures/mutation-swift, through scripts/heavy-run.sh and
// the mutation-check CLI. Slow (a Swift build per case): listed in scripts/lib/slowTests.mjs, whose project has the long test timeout.
const repoRoot = resolve(import.meta.dirname, '..')
const script = resolve(import.meta.dirname, 'mutation-check.mjs')
const pkg = 'scripts/lib/fixtures/mutation-swift'
const limitFile = `${pkg}/Sources/MutationFixture/Limit.swift`
const original = readFileSync(join(repoRoot, limitFile), 'utf8')
const run = (replace, filter) =>
  spawnSync(process.execPath, [script, limitFile, '--search', 'limit = 10', '--replace', replace, '--swift', pkg, '--filter', filter], { cwd: repoRoot, encoding: 'utf8', timeout: 280_000 })

describe('mutation-check --swift', () => {
  it.each([['LimitXCTests'], ['LimitSpec']])('counts a failing %s test as caught', (filter) => {
    const result = run('limit = 99', filter)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('guard caught it')
  })

  it('reports a build error as invalid, not caught', () => {
    const result = run('limit = ', 'LimitXCTests')
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('mutation run invalid')
  })

  it('reports a filter that runs no test as invalid, not caught', () => {
    const result = run('limit = 99', 'NoSuchTestAnywhere')
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('mutation run invalid')
  })

  it('restores the fixture source', () => {
    expect(readFileSync(join(repoRoot, limitFile), 'utf8')).toBe(original)
  })
})
