import type { Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp, waitForPanelContent } from './mobileHarness'

// U5: task Board/Calendar modes either work on the device or are not offered (they used to
// be offered everywhere and silently render the plain list on iPad and iPhone).

test.beforeEach(async ({ page }, testInfo) => {
  await installMobileNativeHarness(page, { deviceKind: testInfo.project.name === 'ipad' ? 'ipad' : 'iphone', seedDemoVault: true })
  await openMobileApp(page)
})

async function openTasksFilter(page: Page) {
  const deviceClass = await page.locator('.app-shell').getAttribute('data-device-class')
  if (deviceClass === 'iphone') {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
    await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
    await page.locator('.phone-slide-menu button[aria-label="Tasks"]').first().tap()
  } else {
    await page.locator('.sidebar button').filter({ hasText: /^Tasks$/ }).filter({ visible: true }).first().tap()
  }
  await page.locator('.workspace-tab-panel[data-panel-id="list:tasks"]').waitFor()
  await waitForPanelContent(page, 'list:tasks')
  await page.locator('.workspace-tab-panel[data-panel-id="list:tasks"]').getByRole('button', { name: /filter options$/ }).first().tap()
  return page.getByLabel('Task mode')
}

test('task view modes offered match what the device renders', async ({ page }, testInfo) => {
  const mode = await openTasksFilter(page)
  const options = await mode.locator('option').allTextContents()
  expect(options).not.toContain('Board')
  if (testInfo.project.name === 'ipad') expect(options).toContain('Calendar')
  else expect(options).not.toContain('Calendar')
})

test('iPad Calendar mode renders a month grid that fits the panel with touch-size day targets', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'Calendar mode is offered on iPad (and Mac) only')
  const mode = await openTasksFilter(page)
  await mode.selectOption('calendar')
  await page.keyboard.press('Escape')
  const panel = page.locator('.workspace-tab-panel[data-panel-id="list:tasks"]')
  const calendar = panel.getByLabel('Task calendar')
  await expect(calendar).toBeVisible()
  const layout = await panel.evaluate((host) => {
    const grid = host.querySelector('.task-calendar-grid')!.getBoundingClientRect()
    const scroller = host.querySelector('.screen-scroll, .panel-body')!.getBoundingClientRect()
    const days = [...host.querySelectorAll<HTMLElement>('.task-calendar-day-number')].map((button) => button.getBoundingClientRect())
    return { gridRight: grid.right, scrollerRight: scroller.right, dayCount: days.length, smallest: Math.min(...days.map((day) => Math.min(day.width, day.height))) }
  })
  expect(layout.dayCount).toBeGreaterThanOrEqual(28)
  expect(layout.gridRight).toBeLessThanOrEqual(layout.scrollerRight + 1)
  expect(layout.smallest, 'day number hit area (iPad touch target 40 pt)').toBeGreaterThanOrEqual(40)
})
