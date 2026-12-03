import { createDecipheriv, pbkdf2Sync } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { type Page } from '@playwright/test'
import { expect, test } from './electronTest'
import { vaultFilePaths } from './vaultFiles'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'

// A throwaway value: the app runs with Chromium's mock keychain in these specs.
const testKey = 'sk-ant-e2e-placeholder-not-a-real-key-0001'

/**
 * Chromium's macOS OSCrypt "v10" format (the app stores it base64-encoded), keyed by the
 * mock keychain's fixed password.
 */
function decryptWithMockKeychain(stored: string): string | null {
  const ciphertext = Buffer.from(stored.trim(), 'base64')
  if (ciphertext.subarray(0, 3).toString('latin1') !== 'v10') return null
  try {
    const key = pbkdf2Sync('mock_password', 'saltysalt', 1003, 16, 'sha1')
    const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
    return Buffer.concat([decipher.update(ciphertext.subarray(3)), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

// Since R31 clip-server auth every profile also holds the clipper's pairing code,
// made once per profile in the same secret store (when Settings or the sidebar first asks for
// the clipper's status). The API key is the only other secret.
const pairingCodeSecret = 'browser-clip-pairing-code.secret'
const anthropicKeySecret = 'apiKey_anthropic.secret'

function secretFiles(profileDir: string) {
  return readdirSync(join(profileDir, 'userData')).filter((name) => name.endsWith('.secret') && name !== pairingCodeSecret)
}

function pairingCodeFile(profileDir: string) {
  return readdirSync(join(profileDir, 'userData')).includes(pairingCodeSecret) ? readFileSync(join(profileDir, 'userData', pairingCodeSecret), 'utf8') : null
}

async function openAnthropicKeyField(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const field = page.getByRole('textbox', { name: 'Anthropic API key' })
  await field.scrollIntoViewIfNeeded()
  return field
}

test('saving an API key in Settings encrypts it into the profile and survives a relaunch', async () => {
  let app = await launchPoutine({ vault: 'seeded' })
  try {
    expect(secretFiles(app.profileDir)).toEqual([])
    const field = await openAnthropicKeyField(app.page)
    await field.fill(testKey)
    const section = app.page.locator('section').filter({ has: field }).first()
    // The Save button that belongs to this field is the next "Save" after it.
    await field.locator('xpath=following::button[normalize-space()="Save"][1]').click()
    await expect(section.getByText('Key saved.')).toBeVisible()
    await expect(field).toHaveValue('')

    await expect.poll(() => secretFiles(app.profileDir)).toEqual([anthropicKeySecret])
    const stored = readFileSync(join(app.profileDir, 'userData', anthropicKeySecret), 'utf8')
    if (process.platform === 'linux' && stored.startsWith('POUTINE-MODE-0600')) {
      // No keyring on this Linux session (docs/desktop-linux-windows.md): the documented fallback is a file only its owner can read.
      expect(statSync(join(app.profileDir, 'userData', anthropicKeySecret)).mode & 0o777).toBe(0o600)
    } else {
      expect(stored).not.toContain(testKey)
      expect(Buffer.from(stored.trim(), 'base64').toString('latin1')).not.toContain(testKey)
      // Decrypts with the mock keychain's password: the real login Keychain was never used. Windows
      // encrypts with DPAPI instead, which only the app can reverse: the relaunch below reads it back.
      if (process.platform !== 'win32') expect(decryptWithMockKeychain(stored)).toBe(testKey)
    }
    // Settings showed the clipper's pairing code, so it exists, through the same mock keychain.
    await expect.poll(() => pairingCodeFile(app.profileDir) !== null).toBe(true)
    const pairing = pairingCodeFile(app.profileDir)!
    // The same two forms as the API key: the keychain's, or without a Linux keyring the owner-only file.
    if (process.platform === 'linux' && pairing.startsWith('POUTINE-MODE-0600')) expect(pairing.trim().split('\n').at(-1)).toBeTruthy()
    // DPAPI on Windows is not the mock keychain (above): there the code is only checked to be stored encrypted.
    else if (process.platform === 'win32') expect(pairing).not.toMatch(/^[\w-]{16}$/u)
    else expect(decryptWithMockKeychain(pairing)).toMatch(/^[\w-]{16}$/u)
    // Never written into the vault.
    expect(JSON.stringify(vaultFilePaths(app.vaultPath!))).not.toContain('.secret')
  } finally {
    await app.close()
  }

  app = await launchPoutine({ vault: 'seeded', root: app.root })
  try {
    const field = await openAnthropicKeyField(app.page)
    await expect(field).toHaveAttribute('placeholder', 'Replace saved key')
    await expect(field).toHaveValue('')
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
