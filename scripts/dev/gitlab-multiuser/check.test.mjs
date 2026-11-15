import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkRound, issueMarkers } from './check.mjs'

const roots = []
function vaultCopy(files) {
  const root = mkdtempSync(join(tmpdir(), 'multiuser-check-'))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const mainOnly = [{ name: 'main', protected: true }]

describe('gitlab-multiuser checker', () => {
  it('passes copies that match, one protected main, and one issue per task in the right project', () => {
    const team = [vaultCopy({ 'task/task_a.toml': 'name = "A"\n' }), vaultCopy({ 'task/task_a.toml': 'name = "A"\n' })]
    const problems = checkRound({
      copies: { team },
      trees: { [team[0]]: 'tree1', [team[1]]: 'tree1' },
      branches: { team: mainOnly },
      issues: { team: [{ iid: 1, description: 'x\n<!-- poutine:task_a -->' }] },
    })
    expect(problems).toEqual([])
  })

  it('reports copies that differ, extra branches, an unprotected main, a duplicate issue and a leak', () => {
    const team = [vaultCopy({ 'task/task_a.toml': 'a' }), vaultCopy({ 'task/task_a.toml': 'a' })]
    const solo = [vaultCopy({ 'task/task_secret.toml': 's', 'project/inbox.toml': 'system = true\n' })]
    const problems = checkRound({
      copies: { team, 'ana-solo': solo },
      trees: { [team[0]]: 'one', [team[1]]: 'two', [solo[0]]: 's' },
      branches: { team: [{ name: 'main', protected: false }, { name: 'device/a', protected: false }], 'ana-solo': mainOnly },
      issues: { team: [{ iid: 1, description: '<!-- poutine:task_a -->' }, { iid: 2, description: '<!-- poutine:task_a -->' }, { iid: 3, description: '<!-- poutine:task_secret -->' }], 'ana-solo': [] },
    })
    expect(problems.map((problem) => problem.check).sort()).toEqual(['copies-match', 'history', 'history', 'nothing-leaks', 'tasks-issues'])
  })

  it('reads every marker of an issue list', () => {
    expect([...issueMarkers([{ iid: 4, description: 'a <!-- poutine:task_x --> b' }, { iid: 5, description: null }])]).toEqual([['task_x', [4]]])
  })
})
