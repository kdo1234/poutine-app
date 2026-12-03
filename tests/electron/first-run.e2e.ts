import { existsSync, readFileSync, statSync } from 'node:fs'
import { slashPath } from '../../src/domain/vaultPathIdentity'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'

test('first run: Create Vault makes a vault in Documents and opens it', async () => {
  const app = await launchPoutine({ vault: 'none' })
  const { page } = app
  const expectedVault = join(app.profileDir, 'Documents', 'Poutine')
  try {
    const welcome = page.getByRole('region', { name: 'No vault open' })
    await expect(welcome.getByRole('heading', { name: 'Welcome to Poutine' })).toBeVisible()
    await expect(welcome).toContainText(expectedVault)

    await welcome.getByRole('button', { name: 'Create Vault', exact: true }).click()

    await expect(page.getByRole('region', { name: 'No vault open' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Add Yourself' })).toBeVisible()
    expect(statSync(expectedVault).isDirectory()).toBe(true)
    // The app bootstraps the vault on open (the Inbox project is its first object).
    await expect.poll(() => existsSync(join(expectedVault, 'project', 'project_inbox.toml'))).toBe(true)
    const settings = JSON.parse(readFileSync(join(app.profileDir, 'userData', 'settings.json'), 'utf8')) as {
      vaults?: Record<string, { path?: string }>
      lastActiveVaultId?: string
    }
    const active = settings.lastActiveVaultId ? settings.vaults?.[settings.lastActiveVaultId] : undefined
    // Settings keep the forward-slash spelling of a Windows path.
    expect(slashPath(active?.path ?? '')).toBe(slashPath(expectedVault))
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
