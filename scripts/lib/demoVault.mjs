// Seeds a vault with the demo fixture (tests/fixtures/demo-vault): people, projects,
// tasks, checklist notes, a transcript, grid + freeform pages and a disabled schedule.
// Used by `npm run dev:temp -- --seed` and the Electron e2e specs.
import { cpSync, existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const demoVaultFixtureRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures', 'demo-vault')

function listFiles(root) {
  const files = []
  const visit = (directory) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name)
      if (statSync(path).isDirectory()) visit(path)
      else files.push(relative(root, path).split('\\').join('/'))
    }
  }
  visit(root)
  return files.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/**
 * Copies the demo fixture into `vaultPath` and returns the vault-relative paths it wrote.
 * Refuses (throws) when the vault already holds visible content, so it can never
 * overwrite someone's notes; hidden app folders such as `.poutine` or `.git` are fine.
 */
export function seedDemoVault(vaultPath, { fixtureRoot = demoVaultFixtureRoot } = {}) {
  if (existsSync(vaultPath)) {
    const visible = readdirSync(vaultPath).filter((name) => !name.startsWith('.'))
    if (visible.length > 0) {
      throw new Error(`Refusing to seed ${vaultPath}: the vault is not empty (${visible.slice(0, 3).join(', ')}).`)
    }
  }
  cpSync(fixtureRoot, vaultPath, { recursive: true, errorOnExist: true })
  return listFiles(fixtureRoot)
}
