import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { startComponentFixtureServer } from '../../electron/testFixtures/componentFixtures'
import { expect, test } from './electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'
import { at } from '../../src/test/at';
import { hostPlatform } from '../../electron/platform/host'

// Hermetic: the Hugging Face source is a loopback mirror in this test; nothing reaches a real
// registry. The mirror answers with a redirect to another origin (as an Artifactory remote hands
// out a signed storage URL) that serves the wrong bytes: the install must fail closed, and the
// token must reach the mirror only, never the redirect target. This is also the real-Electron
// check of the components session's manual redirects (session.fetch with redirect: 'manual').
test('Install selected from a failing mirror: a token only on the mirror, the checksum fails closed, nothing kept', async () => {
  const weightsLock = JSON.parse(readFileSync('components/locks/huggingface-weights.lock.json', 'utf8')) as { sets: Array<{ id: string; label: string; repo: string; revision: string }> }
  const set = weightsLock.sets.find((candidate) => candidate.id === 'ggml-base-en')!
  const storage = await startComponentFixtureServer({ '/blob/ggml-base.en.bin': { body: Buffer.alloc(1024, 7) } })
  const mirror = await startComponentFixtureServer({
    [`/hf/${set.repo}/resolve/${set.revision}/ggml-base.en.bin`]: { redirect: `${storage.otherOrigin}/blob/ggml-base.en.bin` },
  })
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const page = app.page
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const heading = page.getByRole('heading', { name: 'Components', exact: true })
    await heading.scrollIntoViewIfNeeded()
    await expect(page.getByRole('table', { name: 'Components' })).toBeVisible()

    const source = page.getByRole('group', { name: 'Hugging Face download source' })
    await source.scrollIntoViewIfNeeded()
    await source.getByRole('radio', { name: 'Custom URL' }).check()
    await source.getByRole('textbox', { name: 'Hugging Face source URL' }).fill(`${mirror.origin}/hf`)
    await source.getByLabel('Hugging Face token').fill('e2e-placeholder-token')
    await source.getByRole('button', { name: 'Save' }).click()
    const tokenWhere = hostPlatform() === 'win32' ? 'for this device (DPAPI)' : hostPlatform() === 'linux' ? 'for this device' : 'in the Keychain'
    await expect(source.getByText(`A token is saved ${tokenWhere} for ${mirror.origin}; it is sent only there.`)).toBeVisible()

    const row = page.locator('#component-row-ggml-base-en')
    await row.scrollIntoViewIfNeeded()
    await expect(row.getByText(new URL(mirror.origin).host)).toBeVisible()
    await row.getByRole('checkbox', { name: `Select ${set.label}` }).check()
    await page.getByRole('button', { name: /^Install selected \(\d+ MB\)$/ }).click()
    await expect(row.getByRole('alert')).toContainText("doesn't match the pinned checksum", { timeout: 30_000 })
    await expect(row.getByText('Failed')).toBeVisible()
    await expect(row.getByRole('button', { name: 'Install', exact: true })).toBeVisible()

    expect(mirror.requests.map((request) => request.headers.authorization)).toEqual(['Bearer e2e-placeholder-token'])
    expect(storage.requests).toHaveLength(1)
    expect(at(storage.requests, 0).headers.authorization).toBeUndefined()
    // Test source asks the same mirror for its one small pinned file, which it does not have.
    await source.getByRole('button', { name: 'Test source' }).click()
    await expect(source.getByRole('alert')).toContainText('HTTP 404')
    expect(mirror.requests.at(-1)?.headers.authorization).toBe('Bearer e2e-placeholder-token')
    const components = join(app.profileDir, 'userData', 'components')
    expect(readdirSync(components).filter((entry) => entry.startsWith('.staging-') || entry === 'ggml-base-en')).toEqual([])
    expect(existsSync(join(components, 'installed.json')) ? readFileSync(join(components, 'installed.json'), 'utf8') : '{}').not.toContain('ggml-base-en')
  } finally {
    await app.close()
    await mirror.close()
    await storage.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
