// Opt-in usability audit of the integration settings in a working state — never a real
// service: the tracker mirror linked to the in-repo mock tracker (npm run mock-tracker's
// server), and the People directory against a local mock HTTP server with this device's
// consent pre-seeded in the temp profile (as tests/electron/people-directory.e2e.ts).
// Screenshots (light + dark, 1024×700) and the layout lint of the section, plus the person
// panel filled from the directory. Writes <out>/<phase>/integrations/*.png and
// integrations.md.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../electronTest'
import { hermeticSettings, launchPoutine, realProfileWrites, removeTempRoot } from '../electronHarness'
import { startMockTrackerServer } from '../../../src/test/mockTracker/mockTrackerServer'
import { seedDemoVault } from '../../../scripts/lib/demoVault.mjs'
import { peopleDirectoryConsentSettings } from '../../../src/domain/consents'
import { formatLayoutFindings, lintLayout } from '../../support/layoutLint'
import { auditPhase, auditPhaseDir, auditStepTimeoutMs } from './auditRun'
import { clickSidebar } from './surfaces'

const dir = join(auditPhaseDir, 'integrations')
const report: string[] = []

test.afterAll(() => {
  writeFileSync(join(auditPhaseDir, 'integrations.md'), `# Integration settings — ${auditPhase}\n\n${report.join('\n')}\n`)
})

async function capture(page: Page, name: string, scope: Locator) {
  mkdirSync(dir, { recursive: true })
  await scope.evaluate((element) => element.setAttribute('data-ux-audit-scope', '1'))
  await scope.scrollIntoViewIfNeeded()
  await page.mouse.move(1, 1)
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(dir, `${name}-${colorScheme}.png`) })
    const findings = await lintLayout(page, { scope: '[data-ux-audit-scope="1"]' })
    report.push(`## ${name} (${colorScheme}) — ${findings.length} finding(s)`, formatLayoutFindings(findings), '')
  }
  await scope.evaluate((element) => element.removeAttribute('data-ux-audit-scope'))
  await page.emulateMedia({ colorScheme: null })
}

test('tracker mirror linked to the mock tracker', async () => {
  test.setTimeout(3 * 60_000)
  const tracker = await startMockTrackerServer({ token: 'ux-audit-mock-token' })
  tracker.seedItem({ title: 'Buy compost from the tracker' })
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const { page } = app
    page.setDefaultTimeout(auditStepTimeoutMs)
    await page.setViewportSize({ width: 1024, height: 700 })
    await page.evaluate(() => { localStorage.setItem('poutine.trackerMirror.mockTracker', '1') })
    await clickSidebar(page, 'Settings')
    const section = page.getByRole('region', { name: 'Tracker mirror' })
    await section.scrollIntoViewIfNeeded()
    await capture(page, 'tracker-mirror-empty', section)
    await section.getByRole('button', { name: 'Add link' }).click()
    await section.getByLabel('Tracker', { exact: true }).selectOption('mock')
    await capture(page, 'tracker-mirror-form', section)
    await section.getByLabel('Tracker address').fill(tracker.url)
    await section.getByLabel('Tracker project').fill('MOCK')
    await section.getByLabel('Poutine project').selectOption('project_demo_garden')
    await section.getByLabel('Access token').fill('ux-audit-mock-token')
    await section.getByRole('button', { name: 'Save link' }).click()
    await expect(section.getByText('Up to date')).toBeVisible({ timeout: 30_000 })
    await capture(page, 'tracker-mirror-linked', section)
  } finally {
    await app.close()
    await tracker.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

test('people directory against a local mock directory', async () => {
  test.setTimeout(3 * 60_000)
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
  const vaultId = 'vault_uxauditpeopledir'
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vaultPath = join(root, 'vault')
  mkdirSync(vaultPath, { recursive: true })
  seedDemoVault(vaultPath)
  mkdirSync(join(vaultPath, 'settings'), { recursive: true })
  writeFileSync(join(vaultPath, 'settings', 'settings.yaml'), `format: poutine.settings.v1\nvaultId: ${vaultId}\ncreatedAt: "2026-09-01T09:00:00.000Z"\nname: People audit\nsystemPrompt: ""\n`)
  mkdirSync(join(root, 'profile', 'userData'), { recursive: true })
  writeFileSync(join(root, 'profile', 'userData', 'settings.json'), `${JSON.stringify({ ...hermeticSettings, ...peopleDirectoryConsentSettings(vaultId, [origin]) }, null, 2)}\n`)
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    page.setDefaultTimeout(auditStepTimeoutMs)
    await page.setViewportSize({ width: 1024, height: 700 })
    await clickSidebar(page, 'Settings')
    const section = page.locator('section.people-directory-settings')
    await section.scrollIntoViewIfNeeded()
    await capture(page, 'people-directory-off', section)
    await section.getByLabel('Look people up when an email is entered').check()
    await capture(page, 'people-directory-on-empty', section)
    await section.getByLabel('Directory URL').fill(`${origin}/people?email={email}`)
    await section.getByLabel('Response root').fill('results[0]')
    await section.getByLabel('Full name').fill('displayName')
    await section.getByLabel('Title').fill('title')
    await section.getByLabel('Organization').fill('org')
    await section.getByLabel('Phone').fill('phones[*].number')
    await section.getByLabel('External ID').fill('id')
    await section.getByRole('button', { name: 'Save directory settings' }).click()
    await section.getByLabel('Test email').fill('riley@example.com')
    await section.getByRole('button', { name: 'Test lookup' }).click()
    await expect(section.locator('.people-directory-result')).toContainText('Example Co')
    await capture(page, 'people-directory-tested', section)
    await clickSidebar(page, 'People')
    await page.getByText('Riley Example', { exact: true }).first().click()
    const email = page.getByLabel('Email', { exact: true })
    await email.fill('riley@example.com')
    await email.blur()
    await expect(page.locator('.object-form').getByLabel('Organization', { exact: true })).toHaveValue('Example Co')
    await capture(page, 'person-from-directory', page.locator('.object-form').last())
  } finally {
    await app.close()
    await new Promise<void>((resolveClose) => { server.closeAllConnections(); server.close(() => resolveClose()) })
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
