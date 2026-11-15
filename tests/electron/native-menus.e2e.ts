import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { launchPoutine, removeTempRoot, serveLocalHttp, testControl } from './electronHarness'
import { seedDemoVault } from '../../scripts/lib/demoVault.mjs'

// SM8: the menu bar Electron actually built. SM2/KF14: app shortcuts typed into a browser
// panel's page reach the app (the page's WebContentsView never feeds the renderer's keydown path).

type MenuRow = { label: string; role: string; accelerator: string; items?: MenuRow[] }

test('the menu bar is in the Mac places, and app keys work while a browser panel has focus', async () => {
  test.setTimeout(180_000)
  const server = await serveLocalHttp((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><title>sm2</title><body><input aria-label="page field" autofocus><p>POUTINE-SM2-PAGE</p></body>')
  })
  const root = mkdtempSync(join(tmpdir(), 'poutine-sm2-'))
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  seedDemoVault(vault)
  const socket = join(root, 'control.sock')
  const app = await launchPoutine({ vault: 'seeded', root, env: { POUTINE_TEST_CONTROL_SOCKET: socket } })
  try {
    const { page } = app
    await page.getByRole('button', { name: 'Create task from sidebar' }).waitFor()

    const menu = await testControl<MenuRow[]>(socket, 'menu.snapshot')
    const top = (label: string) => menu.find((row) => row.label === label)
    expect(top('Poutine')?.items?.map((row) => row.label)).toContain('Settings…')
    expect(top('File')?.items?.find((row) => row.label === 'Close Window')?.accelerator).toBe('CommandOrControl+Shift+W')
    expect(top('Edit')?.items?.find((row) => row.label === 'Find')?.items?.map((row) => row.label)).toEqual(['Find…', 'Find Next', 'Find Previous', 'Use Selection for Find'])
    expect(top('Window')?.role.toLowerCase()).toBe('windowmenu')
    expect(top('Help')?.role.toLowerCase()).toBe('help')
    expect(top('Help')?.items?.[0]?.label).toBe('Poutine Help')

    await testControl(socket, 'renderer.command', { id: 'commandPalette.open' })
    await page.getByRole('combobox', { name: 'Search commands' }).fill('Open browser')
    await page.getByRole('option', { name: /^Open browser/ }).click()
    const address = page.getByRole('textbox', { name: 'Address or search' })
    await address.fill(`${server.origin}/`)
    await address.press('Enter')
    await expect.poll(async () => (await testControl<Array<{ url: string }>>(socket, 'browser.views')).some((view) => view.url.startsWith(server.origin)), { timeout: 30_000 }).toBe(true)

    // ⌘L: focus leaves the page for the panel's address field.
    await testControl(socket, 'browser.key', { keyCode: 'L', modifiers: ['meta'] })
    await expect(address).toBeFocused()

    // ⌘K typed in the page opens the palette.
    await testControl(socket, 'browser.key', { keyCode: 'K', modifiers: ['meta'] })
    await expect(page.getByRole('combobox', { name: 'Search commands' })).toBeVisible()
  } finally {
    await app.close()
    removeTempRoot(app)
    await server.close()
  }
})
