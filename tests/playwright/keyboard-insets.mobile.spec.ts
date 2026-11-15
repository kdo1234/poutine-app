import type { Locator, Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp, openMobileUtility, showNativeKeyboard } from './mobileHarness'

// U5: with `Keyboard.resize = 'none'` the iOS keyboard covers the bottom of the web view;
// a text field focused low on the screen must end up above the keyboard.
const keyboardHeight = 336

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone keyboard (the same inset service drives iPad)')
  await installMobileNativeHarness(page, { deviceKind: 'iphone' })
  await openMobileApp(page)
})

async function gapAboveKeyboard(page: Page, field: Locator) {
  const box = await field.boundingBox()
  const viewportHeight = await page.evaluate(() => window.innerHeight)
  return box ? Math.round(viewportHeight - keyboardHeight - (box.y + box.height)) : Number.NaN
}

test('a text field focused at the bottom of the screen scrolls above the keyboard', async ({ page }) => {
  const panelId = await openMobileUtility(page, 'Settings')
  const panel = page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"]`)
  const field = panel.locator('input[type="text"]:visible, input[type="url"]:visible, input:not([type]):visible').last()
  // Park the field at the bottom edge of the screen, where the keyboard will cover it.
  await field.evaluate((element) => element.scrollIntoView({ block: 'end' }))
  expect(await gapAboveKeyboard(page, field), 'precondition: the keyboard would cover the field').toBeLessThan(0)

  await field.focus()
  await showNativeKeyboard(page, keyboardHeight)
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--keyboard-height').trim())).toBe(`${keyboardHeight}px`)
  await expect.poll(() => gapAboveKeyboard(page, field), { message: 'space between the focused field and the keyboard' }).toBeGreaterThanOrEqual(0)
})
