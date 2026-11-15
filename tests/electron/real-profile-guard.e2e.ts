import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { launchPoutine, listFilesUnder, realProfileWrites, removeTempRoot } from './electronHarness'

// Deferred from Phase 0: prove a temp-profile run never writes to the real profile.
// The harness points HOME/CFFIXED_USER_HOME at a fake home, so the "real" profile path
// (~/Library/Application Support/Poutine) resolves inside it and any write shows up.

test('the guard detects a write into the unguarded profile path', () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-guard-'))
  const fakeHome = join(root, 'home')
  const app = { root, fakeHome, unguardedProfileDir: join(fakeHome, 'Library', 'Application Support', 'Poutine') }
  expect(realProfileWrites(app)).toEqual([])
  mkdirSync(join(fakeHome, 'Library', 'Application Support', 'poutine', 'Crashpad'), { recursive: true })
  writeFileSync(join(fakeHome, 'Library', 'Application Support', 'poutine', 'Crashpad', 'settings.dat'), 'x')
  expect(realProfileWrites(app)).toEqual(['Library/Application Support/poutine/Crashpad/settings.dat'])
  rmSync(root, { recursive: true, force: true })
})

test('a temp-profile session never writes to the real profile or real Documents', async () => {
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    // Exercise startup, list loading, indexing and a settings write.
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await expect(app.page.getByText('Write the release notes').first()).toBeVisible()
    await app.page.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(app.page.getByRole('heading', { name: 'API keys', exact: true })).toBeVisible()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  expect(listFilesUnder(join(app.fakeHome, 'Documents'))).toEqual([])
  removeTempRoot(app)
})
