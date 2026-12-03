import { basename } from 'node:path'
import { expect, test } from './electronTest'
import { launchPoutine } from './electronHarness'

// U2: "which vault am I in" — the window title names the open vault and the
// sidebar vault row is a switcher menu (known vaults, Open another vault…,
// Reveal in Finder). The Reveal item is only asserted, never clicked (it would
// open a real Finder window).
test('window title names the open vault and the sidebar vault row switches vaults', async () => {
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const vaultName = basename(app.vaultPath!)
    await expect.poll(() => app.page.title()).toBe(`${vaultName} — Poutine`)

    const switcher = app.page.getByRole('button', { name: `Switch vault (current: ${vaultName})` })
    await expect(switcher).toBeVisible()
    await switcher.click()
    const menu = app.page.getByRole('menu', { name: 'Vaults' })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: vaultName, exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Open another vault…' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: process.platform === 'win32' ? 'Reveal in Explorer' : 'Reveal in Finder' })).toBeVisible()
    await app.page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
  } finally {
    await app.close()
  }
})
