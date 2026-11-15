import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp, waitForMotionToSettle } from './mobileHarness'
import { formatLayoutIssues, lintMobileLayout } from '../support/mobileLayoutLint'

// Deterministic regressions for bugs the mobile random UI walk found (agent-walk.mobile.spec.ts).

test('walk iPad seed 11: tabs scrolled along the first group\'s tab strip stay clear of the sidebar button', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'iPad sidebar button')
  page.setDefaultTimeout(15_000)
  await page.setViewportSize({ width: 1024, height: 1366 })
  await installMobileNativeHarness(page, { deviceKind: 'ipad', seedDemoVault: true })
  await openMobileApp(page)
  // Seed 11's steps 1-5: a note, two teams, Escape, Settings.
  for (const label of ['Create note from sidebar', 'Create team from sidebar', 'Create team from sidebar']) {
    await page.locator(`.sidebar button[aria-label="${label}"]`).filter({ visible: true }).first().tap()
    await waitForMotionToSettle(page)
  }
  await page.keyboard.press('Escape')
  await page.locator('.sidebar button').filter({ hasText: /^Settings$/u }).filter({ visible: true }).first().tap()
  await waitForMotionToSettle(page)
  const issues = await lintMobileLayout(page, { safeArea: { top: 0, bottom: 0 }, skipRules: ['axe', 'scroll-end-obscured'] })
  expect(formatLayoutIssues(issues)).toEqual([])
})

test('walk iPhone seed 11: the nav bar Menu does not open the slide-out menu under an open quick-capture sheet', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone native nav bar')
  page.setDefaultTimeout(15_000)
  await page.setViewportSize({ width: 393, height: 852 })
  await installMobileNativeHarness(page, { deviceKind: 'iphone', seedDemoVault: true })
  await openMobileApp(page)
  // Seed 11's steps 1 and 21: Quick capture, then the nav bar's Menu.
  await page.getByRole('button', { name: 'Quick capture' }).tap()
  const sheet = page.getByRole('dialog', { name: 'Quick capture' })
  await sheet.waitFor()
  await waitForMotionToSettle(page)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.waitForTimeout(500)
  await expect(page.locator('.phone-slide-menu.phone-slide-menu-open')).toHaveCount(0)
  await expect(sheet).toBeVisible()
})

// A team with only a name: its Teams-list row has no meta line under the title.
const titleOnlyTeam = [
  '+++', 'format = "poutine.team.v1"', 'id = "team_walk_garden_crew"', 'name = "Garden crew"',
  'createdAt = 2026-09-06T09:00:00.000Z', 'updatedAt = 2026-09-06T09:00:00.000Z', 'pinned = false', 'archived = false', '+++', '',
].join('\n')

test('walk iPhone seed 15: a list row with only a title is still a 44 pt tap target', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone tap targets')
  page.setDefaultTimeout(15_000)
  await page.setViewportSize({ width: 393, height: 852 })
  // Seed 15 created a team and went back to the Teams list, whose row was 36 pt tall.
  await installMobileNativeHarness(page, { deviceKind: 'iphone', seedDemoVault: true, files: { 'team/team_walk_garden_crew.md': titleOnlyTeam } })
  await openMobileApp(page)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
  await page.locator('.phone-slide-menu button[aria-label^="Teams"]').first().tap()
  await waitForMotionToSettle(page)
  const row = page.locator('.workspace-tab-panel:not([hidden]) .dock-row').filter({ hasText: 'Garden crew' }).first()
  await expect(row).toBeVisible()
  expect(Math.round((await row.boundingBox())!.height)).toBeGreaterThanOrEqual(44)
})

test('walk iPad seed 17: an expanded list keeps its toolbar clear of the sidebar button', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'iPad sidebar button')
  page.setDefaultTimeout(15_000)
  await page.setViewportSize({ width: 1024, height: 1366 })
  await installMobileNativeHarness(page, { deviceKind: 'ipad', seedDemoVault: true })
  await openMobileApp(page)
  // Seed 17's steps 22-24: Papers, its More actions, Expand panel.
  await page.locator('.sidebar button').filter({ hasText: /^Papers$/u }).filter({ visible: true }).first().tap()
  await waitForMotionToSettle(page)
  await page.locator('.workspace-tab-panel:not([hidden])').last().getByRole('button', { name: 'More actions' }).tap()
  await page.getByRole('menuitem', { name: 'Expand panel' }).tap()
  await waitForMotionToSettle(page)
  await expect(page.locator('.workspace-tabs.is-panel-expanded')).toHaveCount(1)
  const issues = await lintMobileLayout(page, { safeArea: { top: 0, bottom: 0 }, skipRules: ['axe', 'scroll-end-obscured'] })
  expect(formatLayoutIssues(issues)).toEqual([])
})
