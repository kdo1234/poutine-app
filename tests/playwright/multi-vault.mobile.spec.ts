import type { Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp, openMobileUtility, waitForPanelContent } from './mobileHarness'

// M2: full mounting + merged lists on iPad and iPhone. The phone-sized mount manager
// lives in Settings; a vault picked there mounts beside the open one (the primary is
// not switched), the Tasks list shows both vaults' tasks badged with their vault, and
// unmounting drops them again.

const workRoot = '/mock/Work'
const workFiles = {
  'settings/settings.yaml': 'format: poutine.settings.v1\nvaultId: vault_mobilework01\ncreatedAt: "2026-09-01T00:00:00.000Z"\nname: Work\nsystemPrompt: ""\n',
  'task/task_mobile_work_audit.toml': [
    'format = "poutine.task.v1"',
    'id = "task_mobile_work_audit"',
    'createdAt = 2026-09-20T09:00:00.000Z',
    'updatedAt = 2026-09-20T09:00:00.000Z',
    'pinned = false',
    'archived = false',
    'name = "Audit the work vault"',
    'sequence = 0',
    'status = "open"',
    'assignees = []',
    'urgent = false',
    'sourceQuoteText = ""',
    'recurrence = ""',
    '',
  ].join('\n'),
}

test.beforeEach(async ({ page }, testInfo) => {
  await installMobileNativeHarness(page, {
    deviceKind: testInfo.project.name === 'ipad' ? 'ipad' : 'iphone',
    seedDemoVault: true,
    extraVaults: { [workRoot]: workFiles },
  })
  await openMobileApp(page)
})

async function openTasks(page: Page) {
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
  return page.locator('.workspace-tab-panel[data-panel-id="list:tasks"]')
}

test('mounts a picked vault from Settings and merges its tasks with vault badges, then unmounts it', async ({ page }) => {
  const settingsId = await openMobileUtility(page, 'Settings')
  const settings = page.locator(`.workspace-tab-panel[data-panel-id="${settingsId}"]`)
  const section = settings.locator('.mounted-vaults-section')
  await section.scrollIntoViewIfNeeded()
  await expect(section.getByRole('list', { name: 'Mounted vaults' }).getByRole('listitem')).toHaveCount(1)

  await section.getByRole('button', { name: 'Mount another vault…' }).tap()
  const mountedRows = section.getByRole('list', { name: 'Mounted vaults' }).getByRole('listitem')
  await expect(mountedRows).toHaveCount(2)
  await expect(mountedRows.nth(1)).toContainText('Work')
  await expect(mountedRows.nth(0)).toContainText('Primary')

  // Phone-sized: the manager's rows and actions fit the panel width (no horizontal overflow).
  const overflow = await section.evaluate((element) => element.scrollWidth - element.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  const unmount = section.getByRole('button', { name: 'Unmount Work' })
  const box = await unmount.boundingBox()
  expect(box?.height ?? 0, 'touch target height').toBeGreaterThanOrEqual(28)

  const tasks = await openTasks(page)
  const workRow = tasks.locator('.dock-row').filter({ hasText: 'Audit the work vault' })
  await expect(workRow).toBeVisible()
  await expect(workRow.locator('.preview-vault-badge')).toContainText('Work')
  const ownRow = tasks.locator('.dock-row').filter({ hasText: 'Order tomato seeds' })
  await expect(ownRow.locator('.preview-vault-badge')).toHaveCount(1)

  // iPhone navigated away from Settings (one stack); iPad keeps it open in its group.
  const settingsOpen = await page.locator(`.workspace-tab-panel[data-panel-id="${settingsId}"]`).count() > 0
  if (settingsOpen) await page.locator('.sidebar button').filter({ hasText: /^Settings$/ }).filter({ visible: true }).first().tap()
  const settingsAgain = settingsOpen ? settingsId : await openMobileUtility(page, 'Settings')
  const sectionAgain = page.locator(`.workspace-tab-panel[data-panel-id="${settingsAgain}"] .mounted-vaults-section`)
  await sectionAgain.scrollIntoViewIfNeeded()
  await sectionAgain.getByRole('button', { name: 'Unmount Work' }).tap()
  await expect(sectionAgain.getByRole('list', { name: 'Mounted vaults' }).getByRole('listitem')).toHaveCount(1)
  const tasksAgain = await openTasks(page)
  await expect(tasksAgain.locator('.dock-row').filter({ hasText: 'Audit the work vault' })).toHaveCount(0)
  await expect(tasksAgain.locator('.preview-vault-badge')).toHaveCount(0)
})

test('opening a row of the mounted vault brings that vault forward and opens the task there', async ({ page }) => {
  const settingsId = await openMobileUtility(page, 'Settings')
  const section = page.locator(`.workspace-tab-panel[data-panel-id="${settingsId}"] .mounted-vaults-section`)
  await section.scrollIntoViewIfNeeded()
  await section.getByRole('button', { name: 'Mount another vault…' }).tap()
  await expect(section.getByRole('list', { name: 'Mounted vaults' }).getByRole('listitem')).toHaveCount(2)

  const tasks = await openTasks(page)
  await tasks.locator('.dock-row').filter({ hasText: 'Audit the work vault' }).tap()
  const taskPanel = page.locator('.workspace-tab-panel[data-panel-id="task:task_mobile_work_audit"]')
  await taskPanel.waitFor()
  await expect(taskPanel.getByRole('textbox', { name: 'Name' })).toHaveValue('Audit the work vault')
  // The previous primary stays mounted beside the vault brought forward.
  await expect.poll(() => page.title()).toBe('Work +1 — Poutine')
})
