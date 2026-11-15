import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from './electronTest'
import { launchWithControlSocket, learnSidebarButton, realProfileWrites, removeTempRoot, repoRoot, serveLocalHttp, testControl } from './electronHarness'
import { seedDemoVault } from '../../scripts/lib/demoVault.mjs'
import { installedLearnPackFile } from '../support/learnPackFixture'

// DS4-19: the in-app browser is a native WebContentsView, which paints above every DOM
// overlay. A Learn quick-check sheet must hide that view, then show it again on close.
// The renderer screenshot does not include the view. Main reports getVisible() and bounds.

type ViewSnap = {
  visible: boolean
  bounds: { x: number; y: number; width: number; height: number }
  url: string
  screenshot: string
}

const evidenceRoot = join(repoRoot, 'test-results', 'electron', 'ds4-live')

function viewReport(views: ViewSnap[], surface: { width: number; height: number } | null) {
  const rows = views.map((item) => `${item.visible ? 'visible' : 'hidden'} ${item.bounds.width}x${item.bounds.height} ${item.url || 'blank'}`)
  const face = surface ? `${Math.round(surface.width)}x${Math.round(surface.height)}` : 'none'
  return `${rows.join('; ') || 'no views'}; surface ${face}`
}

async function servePage(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = await serveLocalHttp((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><title>ds4-19</title><body style="background:#0b3"><h1>POUTINE-DS4-19-PAGE</h1></body>')
  })
  return { url: `${server.origin}/`, close: server.close }
}

test('DS4-19 the browser view hides behind a bottom sheet and comes back', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(180_000)
  const pageServer = await servePage()
  const root = mkdtempSync(join(tmpdir(), 'poutine-ds419-'))
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  seedDemoVault(vault)
  const pack = installedLearnPackFile()
  mkdirSync(join(vault, dirname(pack.path)), { recursive: true })
  writeFileSync(join(vault, pack.path), pack.text)
  const { app, socket } = await launchWithControlSocket({ root })
  const shot = (name: string) => join(evidenceRoot, name)
  try {
    mkdirSync(evidenceRoot, { recursive: true })
    const { page } = app
    await page.getByRole('button', { name: 'Create task from sidebar' }).waitFor()
    await testControl(socket, 'window.resize', { width: 1440, height: 900 })
    await testControl(socket, 'renderer.command', { id: 'commandPalette.open' })
    await page.getByRole('combobox', { name: 'Search commands' }).fill('Open browser')
    await page.getByRole('option', { name: /^Open browser/ }).click()
    const address = page.getByRole('textbox', { name: 'Address or search' })
    const surfaceBox = () => page.getByLabel('Embedded web page').boundingBox()
    await expect.poll(async () => (await testControl<ViewSnap[]>(socket, 'browser.views')).length, { timeout: 15_000 }).toBeGreaterThan(0)
    await address.fill(pageServer.url)
    await address.press('Enter')
    await expect.poll(async () => {
      const views = await testControl<ViewSnap[]>(socket, 'browser.views', { dir: shot('loaded') })
      const view = views.find((item) => item.url.startsWith(pageServer.url))
      const painted = view?.screenshot ? statSync(view.screenshot).size > 500 : false
      const shown = Boolean(view && view.visible && view.bounds.width > 50 && view.bounds.height > 50 && painted)
      if (shown) return 'shown'
      const chain = await page.evaluate(() => {
        const surface = document.querySelector('.browser-view-surface')
        if (!surface) return 'no-surface'
        const parts: string[] = []
        let node: Element | null = surface
        while (node && parts.length < 8) {
          const box = node.getBoundingClientRect()
          const label = (node.className && String(node.className).split(' ')[0]) || node.tagName
          parts.push(`${label}:${Math.round(box.height)}`)
          node = node.parentElement
        }
        return parts.join('>')
      })
      return `${viewReport(views, await surfaceBox())} ${chain}`
    }, { timeout: 30_000, intervals: [400, 800, 1200] }).toBe('shown')

    await learnSidebarButton(page).click()
    await expect(page.locator('.browser-toolbar')).toHaveCount(1)
    await expect(page.locator('.learn-path-concept-button').first()).toBeVisible({ timeout: 30_000 })
    await page.locator('.learn-path-concept-button').first().click()
    await page.getByRole('button', { name: 'Quiz me' }).click()
    const sheet = page.getByRole('dialog', { name: 'Quick check' })
    await expect(sheet).toBeVisible()
    await expect(page.locator('.browser-toolbar')).toHaveCount(1)
    await expect.poll(async () => {
      const views = await testControl<ViewSnap[]>(socket, 'browser.views', { dir: shot('sheet-open') })
      const view = views.find((item) => item.url.startsWith(pageServer.url))
      return view && !view.visible ? 'hidden' : viewReport(views, await surfaceBox())
    }, { timeout: 15_000, intervals: [200, 400, 800] }).toBe('hidden')
    await page.screenshot({ path: shot('ds4-19-sheet-open.png') })

    await sheet.getByRole('button', { name: 'Not now' }).click()
    await expect(sheet).toBeHidden()
    await expect.poll(async () => {
      const views = await testControl<ViewSnap[]>(socket, 'browser.views', { dir: shot('sheet-closed') })
      const view = views.find((item) => item.url.startsWith(pageServer.url))
      const shown = Boolean(view && view.visible && view.bounds.width > 50 && view.bounds.height > 50)
      return shown ? 'shown' : viewReport(views, await surfaceBox())
    }, { timeout: 15_000, intervals: [200, 400, 800] }).toBe('shown')
    await page.screenshot({ path: shot('ds4-19-sheet-closed.png') })
    await expect(page.locator('.browser-toolbar')).toHaveCount(1)
  } finally {
    await app.close()
    await pageServer.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
  testInfo.annotations.push({ type: 'evidence', description: evidenceRoot })
})
