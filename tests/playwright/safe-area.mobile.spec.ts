import type { Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { createMobileObject, installMobileNativeHarness, openMobileApp, openMobileUtility } from './mobileHarness'

// U5: panel content must scroll clear of the home indicator. WebKit in Playwright has no
// safe-area insets, so the test sets the bottom inset token the way env(safe-area-inset-bottom)
// does on an iPhone with a home indicator (34 pt) and scrolls each panel to its end.
const homeIndicator = 34

test.beforeEach(async ({ page }, testInfo) => {
  await installMobileNativeHarness(page, { deviceKind: testInfo.project.name === 'ipad' ? 'ipad' : 'iphone', seedDemoVault: true })
  await openMobileApp(page)
  await page.addStyleTag({ content: `.app-shell[data-device-class] { --mobile-safe-area-bottom: ${homeIndicator}px !important; }` })
})

async function lastContentClearance(page: Page, panelId: string) {
  return page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"]`).evaluate((host) => {
    const scroller = host.querySelector<HTMLElement>('.screen-scroll')
    if (!scroller) throw new Error('panel has no screen-scroll body')
    scroller.scrollTop = scroller.scrollHeight
    const visible = [...scroller.querySelectorAll<HTMLElement>('button, input, textarea, select, [contenteditable="true"], p, li, h2, h3')]
      .filter((element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden')
    const lastBottom = Math.max(...visible.map((element) => element.getBoundingClientRect().bottom))
    const viewportBottom = Math.min(window.innerHeight, host.getBoundingClientRect().bottom)
    return { clearance: Math.round(viewportBottom - lastBottom), endPadding: parseFloat(getComputedStyle(scroller).paddingBottom) }
  })
}

for (const [label, open] of [
  ['Settings', (page: Page) => openMobileUtility(page, 'Settings')],
  ['Guides', (page: Page) => openMobileUtility(page, 'Guides')],
  ['a new task', (page: Page) => createMobileObject(page, 'New task', 'Create task from sidebar')],
] as const) {
  test(`${label}: the last content scrolls clear of the home indicator`, async ({ page }) => {
    const panelId = await open(page)
    const { clearance, endPadding } = await lastContentClearance(page, panelId)
    expect(endPadding, 'panel scroll end padding').toBeGreaterThanOrEqual(homeIndicator)
    expect(clearance, 'px between the last content and the bottom edge').toBeGreaterThanOrEqual(homeIndicator)
  })
}
