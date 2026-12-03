import { onlyOnOs } from '../support/onOs'
import { expect, test } from './electronTest'
import { builtSpeechHelper, launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'

// Hermetic: the harness points Ollama at a dead loopback port, so nothing is downloaded.
test('Settings shows the On-device models screen with sizes, RAM, licences and a recommended pick', async () => {
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    await app.page.getByRole('button', { name: 'Settings', exact: true }).click()
    const heading = app.page.getByRole('heading', { name: 'On-device models' })
    await heading.scrollIntoViewIfNeeded()
    await expect(heading).toBeVisible()
    const section = app.page.locator('section.on-device-models')
    await expect(section.getByRole('heading', { name: 'Chat models', exact: true })).toBeVisible()
    await expect(section.getByRole('heading', { name: 'Speech to text' })).toBeVisible()
    const granite = section.locator('.on-device-model-row').filter({ hasText: 'Granite 4.1 3B' })
    await expect(granite.getByText(/≈2\.1 GB download · ≈\d+\.\d GB RAM · Apache-2\.0/)).toBeVisible()
    await expect(granite.getByRole('button', { name: 'Download', exact: true })).toBeVisible()
    // The host bridge reports installed RAM, so a model is recommended for this Mac.
    await expect(section.locator('.on-device-model-pill.is-recommended').first()).toBeVisible()
    // Semantic search no longer promises "Everything stays on this device" unconditionally.
    await expect(app.page.getByText('Everything stays on this device.', { exact: false })).toHaveCount(0)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// E3: on macOS the apple-fm engine is registered over the long-running speech
// helper; its (echo) system model reports ready, so the row is usable.
test('Apple Foundation Models shows as ready on the Mac when the helper reports the system model available', async () => {
  const helperBinary = builtSpeechHelper()
  onlyOnOs(test, ['darwin'], 'PoutineSpeechHelper is a macOS program')
  test.skip(!helperBinary, 'PoutineSpeechHelper is not built (macOS only; built by the e2e globalSetup)')
  const app = await launchPoutine({ vault: 'seeded', env: { POUTINE_SPEECH_HELPER: helperBinary ?? '', POUTINE_SPEECH_HELPER_ENGINE: 'echo' } })
  try {
    await app.page.getByRole('button', { name: 'Settings', exact: true }).click()
    const section = app.page.locator('section.on-device-models')
    const row = section.locator('.on-device-model-row').filter({ hasText: 'Apple Foundation Models' })
    await row.scrollIntoViewIfNeeded()
    await expect(row.getByText('Ready · managed by the system')).toBeVisible()
  } finally {
    await app.close()
  }
  removeTempRoot(app)
})
