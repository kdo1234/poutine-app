import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp, showNativeKeyboard } from './mobileHarness'

// Q1 + N1: the quick-capture sheet opens with its field focused, so it must rest on the
// software keyboard — the field, Record and Save visible between the top of the screen and
// the keyboard. BottomSheet is keyboard-aware (N1); lifting the sheet again from its own
// CSS (Q1) pushed it a keyboard height above the screen (XCUITest
// testInAppCaptureButtonSavesATypedCapture: the field at y = -111, not hittable).
const keyboardHeight = 336

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone keyboard (the same inset service drives iPad)')
  await installMobileNativeHarness(page, { deviceKind: 'iphone' })
  await openMobileApp(page)
})

test('the quick-capture sheet sits on the keyboard with its field on screen', async ({ page }) => {
  await page.getByRole('button', { name: 'Quick capture' }).tap()
  const sheet = page.getByRole('dialog', { name: 'Quick capture' })
  const field = sheet.getByRole('textbox', { name: 'Capture' })
  await expect(field).toBeVisible()
  await showNativeKeyboard(page, keyboardHeight)
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--keyboard-height').trim())).toBe(`${keyboardHeight}px`)

  const keyboardTop = await page.evaluate((height) => window.innerHeight - height, keyboardHeight)
  await expect.poll(async () => {
    const box = await sheet.boundingBox()
    return box ? Math.round(box.y + box.height) : Number.NaN
  }, { message: 'sheet bottom vs keyboard top' }).toBeLessThanOrEqual(keyboardTop + 1)
  await expect.poll(async () => {
    const box = await sheet.boundingBox()
    return box ? Math.round(keyboardTop - (box.y + box.height)) : Number.NaN
  }, { message: 'gap between the sheet and the keyboard (it rests on it, not a keyboard height above)' }).toBeLessThanOrEqual(40)
  for (const target of [field, sheet.getByRole('button', { name: 'Record' }), sheet.getByRole('button', { name: 'Save' })]) {
    const box = await target.boundingBox()
    expect(box, 'on screen').not.toBeNull()
    expect(box!.y).toBeGreaterThanOrEqual(0)
    expect(box!.y + box!.height).toBeLessThanOrEqual(keyboardTop + 1)
  }
})
