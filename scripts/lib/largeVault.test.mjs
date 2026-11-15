import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { largeVaultCounts, seedLargeVault } from './largeVault.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const roots = []
function tempVault() {
  const root = temp.make('poutine-large-vault-')
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('seedLargeVault', () => {
  it('writes the requested number of cross-linked objects', () => {
    const vault = tempVault()
    const counts = seedLargeVault(vault, { objects: 200 })
    expect(counts).toEqual(largeVaultCounts(200))
    expect(Object.values(counts).reduce((sum, count) => sum + count, 0)).toBe(200)
    expect(readdirSync(join(vault, 'task'))).toHaveLength(counts.tasks)
    expect(readdirSync(join(vault, 'note'))).toHaveLength(counts.notes)
    const task = readFileSync(join(vault, 'task', 'task_perf_00000.toml'), 'utf8')
    expect(task).toContain('projectId = "project_perf_00000"')
    expect(task).toContain('assignees = ["person_perf_00000"]')
  })

  it('refuses a vault that already has content', () => {
    const vault = tempVault()
    writeFileSync(join(vault, 'notes.md'), 'mine')
    expect(() => seedLargeVault(vault, { objects: 10 })).toThrow(/not empty/)
  })
})
