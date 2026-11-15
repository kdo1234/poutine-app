import { expect, test } from '@playwright/test'
import { installPoutineAppHarness } from './appHarness'

test.beforeEach(async ({ page }) => {
  await installPoutineAppHarness(page)
  await page.goto('/')
})

test('seeded Mac app shell renders without horizontal overflow across themes', async ({ page }) => {
  await expect(page.locator('body')).toContainText('playwright-vault')

  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    const screenshot = await page.screenshot({ fullPage: true })
    expect(overflow).toBeLessThanOrEqual(1)
    expect(screenshot.byteLength).toBeGreaterThan(10_000)
  }
})

test('top-level panels keep controls inside the viewport at narrow widths', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 720 })
  await expect(page.locator('body')).toContainText('Poutine')

  const outOfViewport = await page.locator('button, input, textarea, [role="button"], [role="tab"]').evaluateAll((elements) => {
    return elements
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0)
      .some(({ element, box }) => {
        if (box.left < -1 || box.right > window.innerWidth + 1) return true
        // Below or above the window is fine for a control inside a vertical scroll container (the sidebar list scrolls at a short height).
        const scrolls = (() => {
          for (let node = element.parentElement; node; node = node.parentElement) {
            const overflowY = getComputedStyle(node).overflowY
            if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return true
          }
          return false
        })()
        return !scrolls && (box.top < -1 || box.bottom > window.innerHeight + 1)
      })
  })

  expect(outOfViewport).toBe(false)
})

test('seeded object list panels stay within viewport across common widths', async ({ page }) => {
  for (const width of [760, 1024, 1360]) {
    await page.setViewportSize({ width, height: 760 })
    for (const name of ['Tasks', 'People', 'Projects'] as const) {
      await page.getByRole('button', { name: new RegExp(`^${name}$`, 'i') }).click()
      const panel = page.getByRole('region', { name }).last()
      await expect(panel).toBeVisible()
      const box = await panel.boundingBox()
      expect(box).toBeTruthy()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1)
      await expect(panel.locator('button, input, textarea, [role="button"]').first()).toBeVisible()
    }
  }
})

/**
 * Modals portal into `.app-shell` and rely on the shared `.popup-backdrop { position: fixed; inset: 0 }`
 * to cover the window, plus `.popup-frame` for the surface. Both `CenteredPopup` and `BottomSheet` use
 * those classes, and two regressions here are easy to introduce yet hard to spot in review:
 *  - a `transform`/`filter`/`contain` on any ancestor makes `position: fixed` resolve against that
 *    ancestor instead of the viewport, confining the modal to one panel group;
 *  - dropping `popup-frame` (keeping only `popup-frame-<size>`, which sets width alone) leaves the
 *    content floating with no background, which also reads as "stuck inside one panel".
 * The Learn quick-check sheet is the trigger simply because it is the modal this browser harness can
 * open in a couple of clicks; the assertions are about the shared popup chrome, not about Learn.
 */
test('modals cover the whole window and keep their surface with several panel groups open', async ({ page }) => {
  await page.getByRole('button', { name: /^Tasks$/i }).click()
  await page.getByRole('button', { name: /^Learn(?: \(\d+\))?$/i }).click()
  expect(await page.locator('.workspace-tab-group').count()).toBeGreaterThan(1)
  // A fresh vault has no Learn pack installed (docs/learn/pack-contract.md §6): install the bundled one.
  await page.locator('.learn-pack-library').getByRole('button', { name: 'Install' }).click()

  await page.locator('.learn-path-concept-row', { hasText: 'The whole GPT in one picture' }).getByRole('button').click()
  await page.locator('.learn-concept-view').getByRole('button', { name: 'Quiz me' }).click()
  await expect(page.getByRole('dialog', { name: 'Quick check' })).toBeVisible()

  const geometry = await page.evaluate(() => {
    const backdrop = document.querySelector('.popup-backdrop') as HTMLElement | null
    const frame = document.querySelector('.popup-frame') as HTMLElement | null
    if (!backdrop || !frame) return null
    const trapping: string[] = []
    for (let node = backdrop.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      const traps = [style.transform, style.filter, style.perspective].some((value) => value !== 'none')
        || /paint|layout|strict/.test(style.contain)
        || style.containerType !== 'normal'
      if (traps) trapping.push(`${node.tagName.toLowerCase()}.${node.className}`.slice(0, 80))
    }
    const backdropBox = backdrop.getBoundingClientRect()
    const frameBox = frame.getBoundingClientRect()
    const { backgroundColor } = getComputedStyle(frame)
    return {
      trapping,
      transparent: backgroundColor === 'transparent' || /rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(backgroundColor),
      backdrop: { x: backdropBox.x, y: backdropBox.y, width: backdropBox.width, height: backdropBox.height },
      frameCenterX: frameBox.x + frameBox.width / 2,
      windowCenterX: window.innerWidth / 2,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    }
  })

  expect(geometry).toBeTruthy()
  expect(geometry!.trapping).toEqual([])
  expect(geometry!.transparent).toBe(false)
  expect(geometry!.backdrop.x).toBeCloseTo(0, 0)
  expect(geometry!.backdrop.y).toBeCloseTo(0, 0)
  expect(geometry!.backdrop.width).toBeCloseTo(geometry!.viewport.width, 0)
  expect(geometry!.backdrop.height).toBeCloseTo(geometry!.viewport.height, 0)
  expect(Math.abs(geometry!.frameCenterX - geometry!.windowCenterX)).toBeLessThanOrEqual(2)

  const screenshot = await page.screenshot()
  expect(screenshot.byteLength).toBeGreaterThan(10_000)
})
