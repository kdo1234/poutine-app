import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { hermeticSettings, launchPoutine, openListRow, realProfileWrites, removeTempRoot } from './electronHarness'
import { seedDemoVault } from '../../scripts/lib/demoVault.mjs'
import { peopleDirectoryConsentSettings } from '../../src/domain/consents'

// H2: the People directory against a LOCAL mock HTTP server — never a real
// service. The consent step (a native confirm dialog naming the host) is
// covered by unit tests; here this device's consent is pre-seeded in the temp
// profile so the flow runs end to end without a native dialog.
const vaultId = 'vault_e2epeopledir'

async function mockDirectory() {
  const hits: string[] = []
  const server: Server = createServer((request, response) => {
    hits.push(request.url ?? '')
    const email = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams.get('email')
    if (email !== 'riley@example.com') {
      response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}')
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      results: [{ displayName: 'Riley Example', title: 'Engineer', org: 'Example Co', phones: [{ number: '+1 555 0100' }], id: 'u-riley' }],
    }))
  })
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { hits, origin, close: () => new Promise<void>((resolveClose) => { server.closeAllConnections(); server.close(() => resolveClose()) }) }
}

test('People directory: configure in Settings, test the mapping, then an entered email fills the person', async () => {
  const directory = await mockDirectory()
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vaultPath = join(root, 'vault')
  mkdirSync(vaultPath, { recursive: true })
  seedDemoVault(vaultPath)
  mkdirSync(join(vaultPath, 'settings'), { recursive: true })
  writeFileSync(join(vaultPath, 'settings', 'settings.yaml'), `format: poutine.settings.v1\nvaultId: ${vaultId}\ncreatedAt: "2026-09-01T09:00:00.000Z"\nname: People E2E\nsystemPrompt: ""\n`)
  mkdirSync(join(root, 'profile', 'userData'), { recursive: true })
  writeFileSync(join(root, 'profile', 'userData', 'settings.json'), `${JSON.stringify({ ...hermeticSettings, ...peopleDirectoryConsentSettings(vaultId, [directory.origin]) }, null, 2)}\n`)

  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const section = page.locator('section.people-directory-settings')
    await section.scrollIntoViewIfNeeded()
    await section.getByLabel('Look people up when an email is entered').check()
    await section.getByLabel('Directory URL').fill(`${directory.origin}/people?email={email}`)
    await section.getByLabel('Response root').fill('results[0]')
    await section.getByLabel('Full name').fill('displayName')
    await section.getByLabel('Title').fill('title')
    await section.getByLabel('Organization').fill('org')
    await section.getByLabel('Phone').fill('phones[*].number')
    await section.getByLabel('External ID').fill('id')
    await section.getByRole('button', { name: 'Save directory settings' }).click()
    await expect(section.getByText('Saved to this vault (syncs to your other devices).')).toBeVisible()
    expect(readFileSync(join(vaultPath, 'settings', 'people-directory.yaml'), 'utf8')).toContain(`${directory.origin}/people?email={email}`)
    expect(directory.hits).toEqual([])

    await section.getByLabel('Test email').fill('riley@example.com')
    await section.getByRole('button', { name: 'Test lookup' }).click()
    await expect(section.locator('.people-directory-result')).toContainText('Example Co')
    await expect(section.locator('.people-directory-result')).toContainText('+1 555 0100')
    expect(directory.hits).toEqual(['/people?email=riley%40example.com'])
    const personFile = join(vaultPath, 'person', 'person_demo_riley.toml')
    expect(readFileSync(personFile, 'utf8')).not.toContain('[external]')

    // Typing the email into the person's Email field is the lookup trigger.
    await page.getByRole('button', { name: 'People', exact: true }).first().click()
    await openListRow(page, 'Riley Example')
    const email = page.getByLabel('Email', { exact: true })
    await email.fill('riley@example.com')
    await email.blur()
    const organization = page.locator('.object-form').getByLabel('Organization', { exact: true })
    await expect(organization).toHaveValue('Example Co')
    await expect(organization).toBeDisabled()
    await expect(page.getByText(`From ${new URL(directory.origin).host}`, { exact: true })).toBeVisible()
    await expect.poll(() => readFileSync(personFile, 'utf8')).toContain('source = "rest"')
    const saved = readFileSync(personFile, 'utf8')
    expect(saved).toContain('format = "poutine.person.v1"')
    expect(saved).toContain('primaryEmail = "riley@example.com"')
    expect(saved).toContain('organization = "Example Co"')
    expect(saved).toContain('favorite = false')
    expect(directory.hits).toEqual(['/people?email=riley%40example.com', '/people?email=riley%40example.com'])
  } finally {
    await app.close()
    await directory.close()
  }
  expect(existsSync(join(root, 'profile', 'userData', 'peopleDirectoryToken_vault_e2epeopledir.secret'))).toBe(false)
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
