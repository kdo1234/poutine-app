import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp, openMobileUtility } from './mobileHarness'

// Settings → API Keys (Test key) and Settings → Paired Mac Ollama on iPhone and iPad (item 92).
// The native PoutineProvider and the paired-device list are faked by the harness; no key is real.

function pairedDevice(deviceId: string, deviceName: string) {
  return { deviceId, deviceName, publicKey: 'p', keyAgreementPublicKey: 'k', keyId: 'id', isRevoked: false }
}

async function openSettings(page: import('@playwright/test').Page, testInfo: import('@playwright/test').TestInfo, overrides: Record<string, Record<string, unknown>>) {
  await installMobileNativeHarness(page, { deviceKind: testInfo.project.name === 'ipad' ? 'ipad' : 'iphone', overrides })
  await openMobileApp(page)
  await openMobileUtility(page, 'Settings')
}

test('API Keys shows the editor and Test key reports each typed result', async ({ page }, testInfo) => {
  await openSettings(page, testInfo, {
    PoutineProvider: { providerKeyStatus: { saved: { openai: true }, unreadable: [] }, send: { status: 200, body: '{}' } },
  })
  const section = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'API Keys' }) })
  await section.scrollIntoViewIfNeeded()
  await expect(section.getByLabel('Anthropic API key')).toBeVisible()
  await expect(section.getByLabel('Azure OpenAI endpoint')).toBeVisible()
  await expect(section.getByRole('button', { name: 'Test key' })).toHaveCount(1)
  await section.getByRole('button', { name: 'Test key' }).tap()
  await expect(section.getByText('Key works.')).toBeVisible()
  const last = await page.evaluate(() => (window as unknown as { __poutineMobileHarnessLastCalls: Record<string, { options: unknown }> }).__poutineMobileHarnessLastCalls['PoutineProvider.send']?.options)
  expect(last).toMatchObject({ provider: 'openai', path: '/v1/models', method: 'GET' })
  expect(JSON.stringify(last)).not.toMatch(/sk-/)
})

test('Test key says the provider refused a bad key', async ({ page }, testInfo) => {
  await openSettings(page, testInfo, {
    PoutineProvider: { providerKeyStatus: { saved: { anthropic: true }, unreadable: [] }, send: { status: 401, body: '' } },
  })
  const section = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'API Keys' }) })
  await section.getByRole('button', { name: 'Test key' }).tap()
  await expect(section.getByText(/refused this key/)).toBeVisible()
})

test('the Paired Mac Ollama switch turns the status off and lists paired devices', async ({ page }, testInfo) => {
  await openSettings(page, testInfo, {
    PoutineLanSync: { ollamaRequest: { status: 200, pieces: 0 } },
    PoutineSecurity: { listPairedDevices: { devices: [pairedDevice('mac_1', 'Studio Mac'), pairedDevice('mac_2', 'Desk Mac')] } },
  })
  await page.evaluate(() => (window as unknown as { __poutineMobileHarnessEmit: (p: string, e: string, d: unknown) => void })
    .__poutineMobileHarnessEmit('PoutineLanSync', 'lanSyncEvent', { kind: 'peer_ollama', message: 'shares', device: { id: 'mac_1', name: 'Studio Mac', ollamaShared: true } }))
  const section = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Paired Mac Ollama' }) })
  await expect(section.getByText('Studio Mac')).toBeVisible()
  await expect(section.getByText('Sharing Ollama')).toBeVisible()
  await expect(section.getByText('Not sharing')).toBeVisible()
  await expect(section.getByTestId('lan-ollama-summary')).toContainText('Running')
  await section.getByRole('checkbox', { name: /Use a paired Mac's Ollama/ }).setChecked(false)
  await expect(section.getByTestId('lan-ollama-summary')).toContainText('Off on this device')
})
