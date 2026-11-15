import { expect, test, type Page } from '@playwright/test'
import { installMobileNativeHarness, openMobileApp, showNativeKeyboard, waitForMotionToSettle } from './mobileHarness'

// Quick add on iPhone (docs/quick-add-design.md, units 3 and 6 gaps): the trigger key row under a
// focused field, and the popups as a tray above the keyboard rather than a popover over the field.

const iphone16 = { width: 393, height: 852 }
const keyboardHeight = 336

test.use({ viewport: iphone16 })

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone quick add')
  await installMobileNativeHarness(page, { deviceKind: 'iphone', seedDemoVault: true })
  await openMobileApp(page)
})

async function openTasks(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
  await page.locator('.phone-slide-menu button[aria-label="Tasks"]').tap()
  const list = page.locator('.workspace-tab-panel[data-panel-id="list:tasks"]')
  await list.locator('.dock-row').first().waitFor()
  await waitForMotionToSettle(page)
  return list
}

test('the add row shows the trigger keys, and ^ opens the projects tray above the keyboard', async ({ page }) => {
  const list = await openTasks(page)
  const field = list.getByLabel('Add task', { exact: true })
  await field.tap()
  await showNativeKeyboard(page, keyboardHeight)
  const keys = list.getByRole('toolbar', { name: 'Quick add keys' })
  await expect(keys).toBeVisible()
  await expect(keys.getByRole('button')).toHaveText(['@', '^', '#', '*', '!'])

  await field.pressSequentially('Weed the beds ')
  await keys.getByRole('button', { name: 'Type ^ (project)' }).tap()
  await expect(field).toHaveValue('Weed the beds ^')
  await expect(field).toBeFocused()
  await field.pressSequentially('comm')
  const tray = page.getByRole('dialog', { name: 'Projects' })
  await expect(tray).toBeVisible()
  // The tray sits on the keyboard: its bottom edge is the keyboard's top, across the screen.
  const box = await tray.boundingBox()
  expect(box).not.toBeNull()
  expect(Math.abs((box!.y + box!.height) - (iphone16.height - keyboardHeight))).toBeLessThanOrEqual(2)
  expect(box!.width).toBeGreaterThanOrEqual(iphone16.width - 1)

  await tray.getByRole('option', { name: /Community garden/u }).tap()
  await expect(field).toHaveValue('Weed the beds')
  await expect(list.getByRole('listitem', { name: 'Project Community garden' })).toBeVisible()
})
