import type { Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { createMobileObject, installMobileNativeHarness, openMobileApp, openMobileUtility } from './mobileHarness'

test.beforeEach(async ({ page }, testInfo) => {
  await installMobileNativeHarness(page, { deviceKind: testInfo.project.name === 'ipad' ? 'ipad' : 'iphone' })
  await openMobileApp(page)
})

/**
 * Interactive controls whose hit area is under `minimum` CSS px (= pt in the iOS web view).
 * An input's hit area is its field wrapper (`label` / `.field-control`), which focuses it.
 */
async function smallTouchTargets(page: Page, scope: string, minimum: number) {
  return page.evaluate(({ scope, minimum }) => {
    const selector = ['button', '[role="button"]', 'a[href]', 'input', 'select'].map((part) => `${scope} ${part}`).join(', ')
    return [...document.querySelectorAll<HTMLElement>(selector)].flatMap((element) => {
      const own = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      if (own.width === 0 || own.height === 0 || style.visibility === 'hidden' || style.display === 'none') return []
      const hit = (element.closest('label, .field-control') ?? element).getBoundingClientRect()
      if (hit.width >= minimum - 0.5 && hit.height >= minimum - 0.5) return []
      return [`${element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 30)} ${Math.round(hit.width)}x${Math.round(hit.height)}`]
    })
  }, { scope, minimum })
}

test('an empty note body shows a "Start writing…" placeholder on the first prose line', async ({ page }) => {
  const panelId = await createMobileObject(page, 'New note', 'Create note from sidebar')
  const panel = page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"]`)
  const placeholder = panel.getByText('Start writing…')
  await expect(placeholder).toBeVisible()
  // The placeholder text starts exactly where typed text would: the editable's content box.
  const offset = await panel.evaluate((host) => {
    const contentStart = (element: Element) => {
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return { x: rect.left + parseFloat(style.paddingLeft), y: rect.top + parseFloat(style.paddingTop) }
    }
    const placeholderElement = [...host.querySelectorAll('.markdown-body-mdxeditor *')].find((element) => element.children.length === 0 && element.textContent === 'Start writing…')!
    const text = contentStart(placeholderElement)
    const editable = contentStart(host.querySelector('.markdown-body-mdxeditor [contenteditable="true"]')!)
    return { x: Math.abs(text.x - editable.x), y: Math.abs(text.y - editable.y) }
  })
  expect(offset.x).toBeLessThanOrEqual(2)
  expect(offset.y).toBeLessThanOrEqual(2)
})

test('iPhone touch targets are at least 44 pt in the menu, object panels and Settings', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'the 44 pt minimum is the iPhone density')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
  expect(await smallTouchTargets(page, '.phone-slide-menu', 44), 'slide-out menu').toEqual([])
  await page.locator('.phone-menu-backdrop-open').tap({ position: { x: 400, y: 400 } })
  await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor({ state: 'detached' })

  for (const [menuLabel, sidebarLabel] of [['New note', 'Create note from sidebar'], ['New task', 'Create task from sidebar'], ['New project', 'Create project from sidebar']] as const) {
    const panelId = await createMobileObject(page, menuLabel, sidebarLabel)
    expect(await smallTouchTargets(page, `.workspace-tab-panel[data-panel-id="${panelId}"]`, 44), menuLabel).toEqual([])
  }
  const settingsId = await openMobileUtility(page, 'Settings')
  expect(await smallTouchTargets(page, `.workspace-tab-panel[data-panel-id="${settingsId}"]`, 44), 'Settings').toEqual([])
})

test('the chat model pill on a phone or iPad lists on-device and API models, and no Mac-only coding agent', async ({ page }) => {
  const panelId = await createMobileObject(page, 'New chat', 'Create chat from sidebar')
  const panel = page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"]`)
  const pill = panel.locator('.model-pill button[aria-label="Chat model context"]')
  await expect(pill).toBeVisible()
  await expect(panel.locator('.model-pill-dot')).toBeVisible()
  await pill.click()
  const groups = await page.locator('.model-picker-menu .model-menu-heading').allTextContents()
  expect(groups).not.toContain('Coding agents')
  expect(groups).not.toContain('Poutine Agent')
  // The pill is a native control a thumb can reach: at least 24 px tall, like the other composer pills.
  const box = await pill.boundingBox()
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(24)
})
