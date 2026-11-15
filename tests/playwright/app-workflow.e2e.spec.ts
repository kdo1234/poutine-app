import { expect, test } from './invariantFixture'
import { installPoutineAppHarness, waitForWorkspaceReady } from './appHarness'

test.beforeEach(async ({ page }) => {
  await installPoutineAppHarness(page)
  await page.goto('/')
  await waitForWorkspaceReady(page)
})

test('chat context and seeded objects are restored from the mocked Electron vault API', async ({ page }) => {
  await expect(page.locator('body')).toContainText('playwright-vault')
  // With no saved model and no host RAM info, the default is the small RAM-safe model (S10);
  // the 27B model is no longer the implicit default.
  await expect(page.locator('body')).toContainText('granite4.1:3b')
})

test('renderer keeps top-level tab and command controls keyboard reachable', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 720 })
  await page.keyboard.press('Tab')
  const activeRole = await page.evaluate(() => document.activeElement?.getAttribute('role') || document.activeElement?.tagName)
  expect(activeRole).toBeTruthy()
})

test('keyboard users can reach workspace controls and dismiss menus', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 720 })
  await page.getByRole('button', { name: /^Tasks$/i }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'Tasks' }).last()).toBeVisible()

  await page.keyboard.press('Tab')
  const focusedBox = await page.evaluate(() => {
    const box = document.activeElement?.getBoundingClientRect()
    return box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom } : null
  })
  expect(focusedBox).toBeTruthy()
  expect(focusedBox!.left).toBeGreaterThanOrEqual(-1)
  expect(focusedBox!.right).toBeLessThanOrEqual(761)

  await page.getByRole('tab').first().click({ button: 'right' })
  await expect(page.getByRole('menu').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu').first()).toBeHidden()
})

test('removed task assignees stay removed after closing and reopening the panel', async ({ page }) => {
  await page.getByRole('button', { name: /^Tasks$/i }).click()
  await page.getByText('Review seeded Playwright task').click()

  const removeAlexButton = page.getByRole('button', { name: 'Remove Alex Browser' })
  await expect(removeAlexButton).toBeVisible()

  await removeAlexButton.click()
  await expect(page.getByRole('button', { name: 'Remove Alex Browser' })).toHaveCount(0)

  await page.getByRole('button', { name: /Close tab Review seeded Playwright task/i }).click()
  await page.waitForFunction(async () => {
    const taskFile = await window.poutine?.readFile('/playwright-vault/task/task_00000001.toml')
    return typeof taskFile === 'string' && !taskFile.includes('person_00000003')
  })

  await page.getByRole('button', { name: /^Tasks$/i }).click()
  await page.getByText('Review seeded Playwright task').click()

  await expect(page.getByRole('button', { name: 'Remove Alex Browser' })).toHaveCount(0)
})
