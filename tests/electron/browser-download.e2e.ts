import { onlyOnOs } from '../support/onOs'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { launchPoutine, removeTempRoot, serveLocalHttp, type PoutineApp } from './electronHarness'

// SC8: a download from the in-app browser lands in Downloads (here the fake home's, which the
// harness's CFFIXED_USER_HOME makes the app's) carrying macOS's quarantine attribute, so
// Gatekeeper checks it before it is ever opened. Electron sets none itself; Poutine does
// (electron/downloadQuarantine.ts).


test.describe('in-app browser downloads', () => {
  let app: PoutineApp | null = null

  test.afterEach(async () => {
    if (app) {
      await app.close()
      removeTempRoot(app)
      app = null
    }
  })

  test('a download is saved to Downloads with the quarantine attribute (SC8)', async () => {
    onlyOnOs(test, ['darwin'], 'The quarantine attribute is macOS only.')
    test.setTimeout(120_000)
    const server = await serveLocalHttp((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="sc8-download.bin"' })
      response.end('sc8 download body\n')
    })
    try {
      app = await launchPoutine()
      const { page } = app
      await page.getByRole('button', { name: 'Create task from sidebar' }).waitFor()
      await page.keyboard.press('ControlOrMeta+K')
      await page.getByRole('combobox', { name: 'Search commands' }).fill('Open browser')
      await page.getByRole('option', { name: /^Open browser/ }).click()
      const address = page.getByRole('textbox', { name: 'Address or search' })
      await address.fill(`${server.origin}/file`)
      await address.press('Enter')
      const saved = join(app.fakeHome, 'Downloads', 'sc8-download.bin')
      await expect.poll(() => existsSync(saved), { timeout: 30_000 }).toBe(true)
      await expect.poll(() => {
        try {
          return execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', saved], { encoding: 'utf8' }).trim()
        } catch {
          return ''
        }
      }, { timeout: 15_000 }).not.toBe('')
      expect(existsSync(saved)).toBe(true)
      expect(execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', saved], { encoding: 'utf8' }).trim()).not.toBe('')
    } finally {
      await server.close()
    }
  })
})
