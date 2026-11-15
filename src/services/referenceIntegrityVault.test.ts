import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { createTask } from '../domain/markdown'
import { referenceIntegrityViolations } from '../domain/referenceIntegrity'
import { createTestVault } from '../test/testVaultFactory'
import { loadFullVaultForReindex } from './vault'
import { saveObjectThroughBoundary } from './vaultSaveBoundary'

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
})

const demoVaultRoot = join(__dirname, '..', '..', 'tests', 'fixtures', 'demo-vault')

function demoVaultFiles(): Record<string, string> {
  const files: Record<string, string> = {}
  const visit = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name)
      if (statSync(path).isDirectory()) visit(path)
      else files[relative(demoVaultRoot, path)] = readFileSync(path, 'utf8')
    }
  }
  visit(demoVaultRoot)
  return files
}

describe('KIND-3 at the vault', () => {
  it('every reference in the demo vault fixture is an id', async () => {
    const vault = createTestVault({ files: demoVaultFiles() })
    vault.installElectronApi()
    const loaded = await loadFullVaultForReindex(vault.root)
    expect(loaded.errors).toEqual([])
    expect(loaded.objects.length).toBeGreaterThan(5)
    for (const object of loaded.objects) {
      const kind = objectKinds.find((candidate) => object.id.startsWith(`${candidate}_`))
      if (kind) expect(referenceIntegrityViolations(kind, object)).toEqual([])
    }
  })

  it('the save boundary refuses a reference that holds a name, before anything is written', async () => {
    const vault = createTestVault()
    vault.installElectronApi()
    const task = createTask('Tomatoes', { id: 'task_tomatoes', projectId: 'Garden' })
    await expect(saveObjectThroughBoundary(vault.root, 'task', task)).rejects.toThrow('reference must be an id (KIND-3)')
    expect(existsSync(join(vault.root, 'task', 'task_tomatoes.toml'))).toBe(false)
    await saveObjectThroughBoundary(vault.root, 'task', { ...task, projectId: 'project_garden' })
    expect(vault.readFile('task/task_tomatoes.toml')).toContain('projectId = "project_garden"')
  })
})
