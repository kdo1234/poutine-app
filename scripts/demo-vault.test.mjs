import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { demoVaultFixtureRoot, seedDemoVault } from './lib/demoVault.mjs'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const scratch = []
function tempDir() {
  const dir = temp.make('poutine-demo-vault-test-')
  scratch.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('seedDemoVault', () => {
  it('copies every fixture file into an empty vault', () => {
    const vault = join(tempDir(), 'Vault')
    const copied = seedDemoVault(vault)
    expect(copied.length).toBeGreaterThan(10)
    expect(copied).toContain('note/note_demo_launch_checklist.md')
    for (const relativePath of copied) {
      expect(readFileSync(join(vault, relativePath), 'utf8')).toBe(readFileSync(join(demoVaultFixtureRoot, relativePath), 'utf8'))
    }
    expect(readdirSync(vault).sort()).toEqual(expect.arrayContaining(['note', 'paper', 'person', 'project', 'routine', 'task', 'transcript']))
  })

  it('seeds a vault that only holds hidden app folders', () => {
    const vault = tempDir()
    mkdirSync(join(vault, '.poutine'))
    expect(seedDemoVault(vault).length).toBeGreaterThan(10)
  })

  it('refuses to overwrite a vault that already has content', () => {
    const vault = tempDir()
    mkdirSync(join(vault, 'note'))
    writeFileSync(join(vault, 'note', 'note_mine.md'), 'mine')
    expect(() => seedDemoVault(vault)).toThrow(/not empty/u)
    expect(readFileSync(join(vault, 'note', 'note_mine.md'), 'utf8')).toBe('mine')
    expect(existsSync(join(vault, 'task'))).toBe(false)
  })
})
