import type { Locator, Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { installPoutineAppHarness } from './appHarness'

test.beforeEach(async ({ page }) => {
  await installPoutineAppHarness(page)
  await page.goto('/')
})

async function clearSelection(page: Page) {
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
}

async function selectedText(page: Page) {
  return page.evaluate(() => window.getSelection()?.toString().trim() ?? '')
}

async function dragAcross(locator: Locator, page: Page, direction: 'horizontal' | 'diagonal' = 'horizontal') {
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  expect(box).toBeTruthy()
  const y = box!.y + box!.height / 2
  const start = {
    x: box!.x + Math.max(4, Math.min(14, box!.width * 0.2)),
    y: direction === 'diagonal' ? box!.y + Math.max(4, Math.min(12, box!.height * 0.25)) : y,
  }
  const end = {
    x: box!.x + box!.width - Math.max(4, Math.min(14, box!.width * 0.15)),
    y: direction === 'diagonal' ? box!.y + box!.height - Math.max(4, Math.min(12, box!.height * 0.2)) : y,
  }
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 8 })
  await page.mouse.up()
}

test('dragging across app chrome does not select labels or tab text', async ({ page }) => {
  await expect(page.locator('body')).toContainText('playwright-vault')

  const brandChrome = page.locator('.brand').first()
  await expect(brandChrome).toBeVisible()
  await dragAcross(brandChrome, page, 'diagonal')
  expect(await selectedText(page)).toBe('')

  await clearSelection(page)
  await page.getByRole('button', { name: /^Tasks$/i }).click()
  const tasksTab = page.getByRole('tab', { name: /^Tasks$/i }).first()
  await expect(tasksTab).toBeVisible()
  await dragAcross(tasksTab, page)
  expect(await selectedText(page)).toBe('')
})

test('dragging across real markdown content still selects note text', async ({ page }) => {
  await page.getByRole('button', { name: /^Notes$/i }).click()
  await page.getByText('Seeded note with a long title-like first line').click()

  const noteText = page.locator('.markdown-body-content').getByText('Seeded note with a long title-like first line', { exact: false }).first()
  await expect(noteText).toBeVisible()
  // The seeded first line wraps onto two lines, so a horizontal drag at the box's middle would select one line only; drag corner to corner.
  await dragAcross(noteText, page, 'diagonal')

  expect(await selectedText(page)).toContain('note with a long title-like first line')
})

test('mobile viewport keeps inputs focusable while chrome remains unselectable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: /^Tasks$/i }).click()
  await page.getByText('Review seeded Playwright task').click()

  const taskName = page.getByRole('textbox', { name: 'Name' }).first()
  await expect(taskName).toBeVisible()
  await taskName.click()
  await expect(taskName).toBeFocused()

  await clearSelection(page)
  const activeTab = page.getByRole('tab', { name: /Review seeded Playwright task/i }).first()
  await expect(activeTab).toBeVisible()
  await dragAcross(activeTab, page)
  expect(await selectedText(page)).toBe('')
})
